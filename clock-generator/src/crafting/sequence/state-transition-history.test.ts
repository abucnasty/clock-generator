import { planningPeriodOf } from "../../config/planning-period";
import { describe, expect, it, vi } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { withUnstatedLaneEnds } from "../../entities/traits/lane-ends";
import { generateClockAlternatives } from "../alternatives";
import * as generation from "../generate-clock";
import { quiet, SEARCH_LABELS } from "../generate-blueprint-test-helpers";
import * as makers from "../maker-log";
import { TIGHTEN_SELECTED_MAKER } from "../tighten-selected-task";
import { runBuild } from "../plan/unclocked-run-build";
import * as searchRank from "../search/rank";
import * as searchEligibility from "../search/verification/eligibility";
import * as regionLayer from "../region-layer";
import { expandStateTransitionHistory, toPortable } from "./compact-history";
import { askingMembers } from "../../../tests/core/core-backend";
import * as backend from "../plan/run-backend";
import { createEntityRegistryFromConfig } from "./config-registry";
import { decodeCorpus } from "../plan/run-corpus";
import type { Config } from "../../config";
import { isDeepStrictEqual } from "node:util";
import { readCommittedJson } from "../../../tests/committed-data.cjs";
import path, { basename } from "node:path";
import type { CompactStateTransitionHistory, SerializableFactorioState, SerializableStateTransitionHistory } from "./compact-history";
import * as coreResultStock from "../plan/core-result-stock";

const reference = readCommittedJson(path.join(__dirname, "../fixtures/historical-transition-values.json.zst")) as {
    source: string; schedule_source: string; inputs: Record<string, unknown>; rows: Record<string, number[]>; nodes: [string, ...any[]][];
};
// The drill-fed histories include crafting before refill. Grenade gains Coordinated Sources runs and
// drops some Time Study runs with its split windows, taking its history count from 994 to 1,008.
// The Takt allowance changes which ordinary runs generation reaches. Its schedule reuses the archived history values.
const read_back = {unknown: false, drill: false};
// Nodes refer to earlier nodes. The original arrays retain their order, while object members are addressed by name.
const values: unknown[] = [];
for (const [kind, ...fields] of reference.nodes) {
    if (kind === "array") values.push(fields.map(i => values[i]));
    else if (kind === "object") {
        const value: Record<string, unknown> = {};
        for (let i = 0; i < fields.length; i += 2) value[fields[i]] = values[fields[i + 1]];
        values.push(value);
    } else if (kind === "scalar") values.push(decodeCorpus(JSON.stringify(fields[0])));
    else throw new Error(`Unknown transition fixture node ${kind}`);
}
function historicalStates(history: SerializableStateTransitionHistory): SerializableStateTransitionHistory {
    const isWorkingOrWaiting = (state: string | undefined) => state === "working" || state === "waiting_for_space_in_destination";
    return {
        ...history,
        entities: history.entities.map(entity => {
            if (entity.entity_type !== "drill") return entity;
            // Working and waiting count as one enabled state, so each disabled span keeps its start and its end.
            const enabled = (state: string) => isWorkingOrWaiting(state) ? "working" : state;
            const initial = enabled(entity.initial_factorio_state);
            const factorio_states: SerializableFactorioState[] = [];
            for (const entry of entity.factorio_states) {
                const state = enabled(entry.state);
                const last = factorio_states.at(-1);
                if (state === (last?.state ?? initial)) {
                    if (last) last.duration_ticks += entry.duration_ticks;
                } else factorio_states.push({...entry, state});
            }
            return {...entity, initial_factorio_state: initial, factorio_states};
        }),
    };
}

function readHistory(sealed: CompactStateTransitionHistory, expected: unknown, name: string, index: number) {
    const expanded = expandStateTransitionHistory(sealed);
    const portable = expandStateTransitionHistory(structuredClone(toPortable(sealed)));
    if (!isDeepStrictEqual(expanded, portable)) expect(portable, `${name} portable run ${index}`).toEqual(expanded);
    // The drill-status replay checks working and waiting ticks against game recordings. The historical
    // fixture still checks drill control timing, internal transitions and the other entities' full histories.
    const historical = historicalStates(expected as SerializableStateTransitionHistory);
    const actual = historicalStates(expanded);
    // The legacy reader treated a missing optional property and undefined alike, as toEqual does.
    if (!isDeepStrictEqual(historical, actual)) expect(actual, `${name} run ${index}`).toEqual(historical);
    read_back.unknown ||= expanded.entities.some(it => it.initial_status === "UNKNOWN" && it.transitions.length === 0 && it.factorio_states.length > 0);
    read_back.drill ||= expanded.entities.some(it => it.entity_type === "drill" && it.transitions.length > 0);
}

/** Identify simulator calls from stages added after the archive was recorded. */
function trackUnarchivedRequests() {
    let unarchived = false;
    function outsideArchive<T>(work: () => T): T {
        const previous = unarchived;
        unarchived = true;
        try { return work(); } finally { unarchived = previous; }
    }

    const timedMaker = makers.timedMaker;
    const task = vi.spyOn(makers, "timedMaker").mockImplementation(<T>(id: string, work: () => T) =>
        (/^lcm-\d+$/.test(id) || id === TIGHTEN_SELECTED_MAKER) ? outsideArchive(() => timedMaker(id, work)) : timedMaker(id, work));

    const generate = generation.generateClockForConfig;
    const precheck = vi.spyOn(generation, "generateClockForConfig").mockImplementation((config, options) => {
        // The primary's tiling precheck runs before the repeat tasks, with its own pinned plan.
        const overrides = config.overrides;
        const tiling = planningPeriodOf(config) !== undefined && overrides?.terminal_swing_count !== undefined
            && overrides?.derive_clock_windows === false && options?.verify_as_built === false
            && options.lane_hand_room === "always" && options.fuel_consumption_view === false && options.modulo_blueprint === false;
        return tiling ? outsideArchive(() => generate(config, options)) : generate(config, options);
    });

    const liftedClockOf = regionLayer.liftedClockOf;
    const lift = vi.spyOn(regionLayer, "liftedClockOf").mockImplementation((...args) =>
        /_lcm_\d+$/.test(args[3].id) ? outsideArchive(() => liftedClockOf(...args)) : liftedClockOf(...args));
    return {
        active: () => unarchived,
        restore() {
            lift.mockRestore();
            precheck.mockRestore();
            task.mockRestore();
        },
    };
}

describe("a run's sealed state transition history, read back", () => {
    it.each([
        ["a belt-fed build", config_paths.AUTOMATION_SCIENCE_240, false],
        ["a machine chain", config_paths.LOGISTIC_SCIENCE_240, false],
        ["drills", config_paths.GRENADE_240_FILLS_BELT_EXACTLY, false],
        ["drills into a furnace", config_paths.STONE_BRICK_120_DRILL_DIRECT_INSERT, false],
        ["an inserter that does not move in some runs", config_paths.UTILITY_SCIENCE_120, true],
    ])("equals what was serialized before, for every archived run in the generation of %s", async (_, path, backed) => {
        const config = await loadConfigFromFile(path);
        expect(reference.source).toBe("35a53566ed59862627622ba24fae5f9d9e3e568c");
        expect(reference.schedule_source).toBe("e220eafbec752211f035c7dae5a3f827ab8ad0a2");
        const name = basename(path as string);
        const built = backed ? withUnstatedLaneEnds(config, "dead_end") : config;
        expect({config: built, options:{logger:"quiet"}}).toEqual(decodeCorpus(JSON.stringify(reference.inputs[name])));
        const expected = reference.rows[name];
        let index = 0;
        let pending: CompactStateTransitionHistory | undefined;
        let failure: unknown;
        const compare = (history: CompactStateTransitionHistory) => {
            const at = index++;
            if (!failure) {
                // Assertions are reported after generation has returned, so its normal trial-failure handling cannot catch them.
                try { readHistory(history, values[expected[at]], name, at); } catch (error) { failure = error; }
            }
        };
        const registries = new Map<string, ReturnType<typeof createEntityRegistryFromConfig>>();
        const archive = trackUnarchivedRequests();
        // Grenade's archive includes the region stage with the ordinary search schedule.
        const archivedRegion = path === config_paths.GRENADE_240_FILLS_BELT_EXACTLY
            ? vi.spyOn(searchRank, "regionSearchIsNeededWithModel").mockReturnValue(true) : undefined;
        // Replay the archive's search schedule. The archive predates lane and recovery qualification.
        const archivedGate = vi.spyOn(searchEligibility, "findQualification").mockImplementation(clock => ({
            qualifies: searchEligibility.selectableAsStable(clock.ranking), labels: [],
        }));
        const runLadder = backend.ladderLaneRun;
        const ladder = vi.spyOn(backend, "ladderLaneRun").mockImplementation((parts, judge) => {
            try {
                const result = runLadder(parts, judge);
                if (!archive.active() && pending) compare(pending);
                return result;
            } finally {
                pending = undefined;
            }
        });
        try {
            askingMembers({transitions: true}, (answer, request) => {
                if (!answer.transitions || answer.transitions.refused) return;
                // a run that asks its final history without its transitions (the Takt window room step's recordings) has no history to read
                if (request.members?.final_history && !request.members.transitions) return;
                const options = JSON.parse(request.options);
                // The Takt allowance probes record the opening hand and per-tick stock. They add no historical run to compare.
                if (request.members?.timeline_recording && options.timeline_recording?.max_ticks === 0) return;
                let registry = registries.get(request.config);
                if (!registry) {
                    registry = createEntityRegistryFromConfig(decodeCorpus(request.config) as Config);
                    registries.set(request.config, registry);
                }
                const sealed = coreResultStock.transitionsOf(registry, answer.transitions);
                // The native copies ladder may try several ends before the judge settles. The original run sealed its
                // history at the judged end. Other requests seal their history immediately.
                if (request.copies && options.go_on_at) pending = sealed;
                else compare(sealed);
            // Replay the archived schedule with full hand room outside observed windows and every start confirmed.
            }, () => {
                const generated = generateClockAlternatives(built, {logger: quiet, confirmation_cut: false, time_study_hand_room_outside: true});
                if (archivedRegion) expect(archivedRegion).toHaveBeenCalled();
                if (path === config_paths.UTILITY_SCIENCE_120) expect(generated.skipped_searches).toEqual(SEARCH_LABELS);
                return generated;
            }, request => {
                if (archive.active()) return false;
                const { detect_repeat, observation_ticks, disturbance_trial, prove_repeat_cycles } = JSON.parse(request.options);
                // Priced proof replays run after generation and were added after the history archive was recorded.
                if (disturbance_trial?.recover_to_certificate !== undefined || prove_repeat_cycles !== undefined) return false;
                // The rate-only replay goes to a fixed tick with repeat detection off.
                return detect_repeat !== false || observation_ticks === undefined;
            });
        } finally {
            ladder.mockRestore();
            archivedGate.mockRestore();
            archivedRegion?.mockRestore();
            archive.restore();
        }
        if (failure) throw failure;
        expect(pending).toBeUndefined();
        expect(index).toBe(expected.length);
        // a whole generation with its loss trials: 30 s for the belt-fed build on a desktop, twice that on the GitHub runner
    }, 240_000);

    it("equals what was serialized before over two periods, and without the game's states", async () => {
        const config = await loadConfigFromFile(config_paths.ELECTROMAGNETIC_SCIENCE_330);
        const recorded = [runBuild(config, {logger: quiet, simulate_window_cycles: 2}),
            runBuild(config, {logger: quiet, factorio_states: false})].map(run => run.state_transition_history);
        expect({config, options:[{logger:"quiet",simulate_window_cycles:2},{logger:"quiet",factorio_states:false}]})
            .toEqual(decodeCorpus(JSON.stringify(reference.inputs.electromagnetic)));
        recorded.forEach((history, i) => readHistory(history, values[reference.rows.electromagnetic[i]], "electromagnetic", i));
        expect(expandStateTransitionHistory(recorded[1]).entities.every(it => it.factorio_states.length === 0)).toBe(true);
    });

    // (an entity changes its status once a tick at most: two in one tick are read in compact-history.test.ts)
    it("has read back an entity with the game's states only, its status unknown, and drills", () => {
        expect(read_back.unknown).toBe(true);
        expect(read_back.drill).toBe(true);
    });
});
