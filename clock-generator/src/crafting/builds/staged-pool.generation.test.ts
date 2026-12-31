import { describe, expect, it, vi } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { planningPeriodOf } from "../../config/planning-period";
import type { Config } from "../../config";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { isWakeLessSwingsCandidate, splitLowerSwingDefinitions } from "../alternatives/alternatives-definitions";
import { planClockAlternatives } from "../alternatives/alternatives-plan";
import * as generation from "../generate/generate-clock";
import * as roundRobinPolling from "../candidates/round-robin-polling";
import * as phaseShiftedBatch from "../candidates/phase-shifted-batch";
import { quiet } from "../generate-blueprint-test-helpers";
import * as study from "../candidates/time-study-windows";
import { CodedError, reasonOf } from "../run-log/maker-log";
import { otherSwingCountsOffered } from "../plan/allocation";
import { withStagedCapture, type StagedCapture, type StagedSlotRow } from "../alternatives/staged-capture";
import { valueKeyOf, type StagedResult } from "../alternatives/staged";
import type { BlueprintGenerationResult } from "../plan/unclocked-run-types";
import { gearsOfThree } from "../../../tests/configs/gears-of-three";
import { blockedOutputClockCases, blockedOutputClockConfig } from "../../../tests/game/builds/blocked-output-clock-fixtures";
import { inOwnSession, deeperRun, stagedRun, expectStagedParts, expectAliasesUnassessed } from "../../../tests/crafting/staged-runs";
import { leaveOutBackwardScheduling } from "../../../tests/crafting/backward-scheduling-test-helpers";

// these tests are of the strategies that run before it
leaveOutBackwardScheduling();

/**
 * `work` on a build whose Phase-Shifted Batches clock is marked as Round-Robin Polling with guarded takers, which only large builds have:
 * the child run of its per-hand enable windows then runs, and gets the clock `variant` gives for the clock the maker made
 */
async function withPerHandVariant<T>(variant: (clock: BlueprintGenerationResult) => BlueprintGenerationResult, work: (config: Config) => T): Promise<T> {
    // the build of the smaller Time Study at a rate where that one is not made
    const three = await gearsOfThree();
    const config: Config = { ...three, setpoint: { ...three.setpoint, items_per_second: 2 } };
    const make = phaseShiftedBatch.phaseShiftedBatchClock;
    let made: BlueprintGenerationResult;
    vi.spyOn(phaseShiftedBatch, "phaseShiftedBatchClock").mockImplementation((...args) =>
        made = { ...make(...args), round_robin_polling: { shared_windows: false, guarded_takers: [] } });
    const child = vi.spyOn(roundRobinPolling, "perHandWindowsClock").mockImplementation(() => variant(made));
    try {
        const result = work(config);
        expect(child).toHaveBeenCalled();
        return result;
    } finally {
        vi.restoreAllMocks();
    }
}

describe("the pool", () => {
    const resultsListed = (staged: StagedResult) => new Set(staged.legacy.alternatives.map(clock => valueKeyOf(clock.result)));

    it("holds a verified window merge as a replacement: the exact clock and the merged clock both", async () => {
        const variant = blockedOutputClockCases().find(it => it.name === "blocked-output-turbo-stack-2")!;
        const { staged } = stagedRun(blockedOutputClockConfig(variant));
        expectStagedParts(staged);
        const merges = staged.pool.filter(entry => entry.provenance.some(it => it.kind === "window_merge"));
        expect(merges.length).toBeGreaterThan(0);
        for (const merge of merges) {
            const replaced = merge.provenance.find(it => it.kind === "window_merge")!.replaces!;
            expect(staged.pool.some(entry => entry.result_key === replaced && entry.key !== merge.key && entry.provenance.some(it => it.kind === "made"))).toBe(true);
        }
    }, 600_000);

    it("holds a child run's clock that the stable-only listing drops", async () => {
        const { staged } = await withPerHandVariant(clock => ({
            ...clock,
            clock_windows: { ...clock.clock_windows, "inserter:1": clock.clock_windows["inserter:1"].slice(1) },
            stability_check: { ...clock.stability_check, holds: false, as_built: { ...clock.stability_check.as_built!, holds: false } },
        }), stagedRun);
        expectStagedParts(staged);
        // the listing of a child run keeps its stable clocks only (alternatives-plan.ts, the per-hand and the shared runs)
        const listed = resultsListed(staged);
        const dropped = staged.pool.filter(entry => entry.assessed && entry.provenance[0].maker === "shifted-swings-per-hand");
        expect(dropped.map(entry => entry.verdict)).toEqual(["unstable"]);
        expect(listed.has(dropped[0].result_key)).toBe(false);
        // the clock it varies is stable, and listed
        expect(staged.legacy.alternatives.find(clock => clock.maker === "shifted-swings")?.verdict).toBe("stable");
    }, 600_000);

    it("holds the tightened clock's original", async () => {
        const { staged } = stagedRun(await loadConfigFromFile(config_paths.ELECTRONIC_CIRCUIT_2_FRONT_STRAIGHT_END));
        expectStagedParts(staged);
        const tightened = staged.pool.filter(entry => entry.provenance.some(it => it.kind === "tightened"));
        expect(tightened.length).toBeGreaterThan(0);
        expect(staged.manifest).toContainEqual(expect.objectContaining({ slot: "tighten-selected", status: "attempted", made: true }));
        for (const entry of tightened) {
            const original = entry.provenance.find(it => it.kind === "tightened")!.replaces!;
            expect(staged.pool.some(it => it.result_key === original && it.provenance.some(made => made.kind !== "tightened"))).toBe(true);
        }
        // the selection is the tightened clock, as today's
        expect(tightened.some(entry => entry.result_key === valueKeyOf(staged.legacy.alternatives[staged.legacy.selected_index].result))).toBe(true);
    }, 600_000);

    it("holds an early alias as an unassessed record, which adds no tick and is never selectable", async () => {
        // the variant is the clock it varies
        const { today, staged } = await withPerHandVariant(clock => clock, config => ({ today: deeperRun(config), staged: stagedRun(config).staged }));
        expectStagedParts(staged);
        const aliases = staged.pool.filter(entry => !entry.assessed);
        expect(aliases.flatMap(entry => entry.provenance.map(it => it.maker))).toEqual(["shifted-swings-per-hand"]);
        expectAliasesUnassessed(staged);
        // nothing was verified for it: the run's ticks are today's
        expect(staged.ledger.total - staged.stage_ticks.find).toBe(today.ticks);
    }, 600_000);
});

describe("the manifest, where the smaller Time Study runs", () => {
    it("gives the smaller Time Study a row of its own, and every step after it its own slot", async () => {
        const { staged } = stagedRun(await gearsOfThree());
        expectStagedParts(staged);
        expect(staged.manifest).toContainEqual(expect.objectContaining({ pass: "unrestricted", slot: "time_study_smaller", status: "attempted", made: true }));
        for (const row of staged.manifest) expect(typeof row.slot, `the slot of a ${row.status} row`).toBe("string");
        // every clock of the pool was made in a slot with a row in its pass, Coordinated Sources' included
        for (const entry of staged.pool) {
            const first = entry.provenance[0];
            expect(staged.manifest.some(row => row.pass === first.pass && row.slot === first.slot), `a row for ${first.slot} in ${first.pass}`).toBe(true);
        }
    }, 600_000);

    it("lists a refused smaller Time Study as attempted, with nothing made", async () => {
        const make = study.timeStudyWindowsClock;
        // the trial's run (a repeat of 2 output cycles) fails; every other Time Study is made as it is
        vi.spyOn(study, "timeStudyWindowsClock").mockImplementation((...args) => {
            if (args[2] === "always" && planningPeriodOf(args[0]) === 2) throw new Error("an injected refusal");
            return make(...args);
        });
        try {
            const { staged } = stagedRun(await gearsOfThree());
            expectStagedParts(staged);
            expect(staged.legacy.not_made.filter(row => row.id === "time_study_smaller")).toHaveLength(1);
            expect(staged.manifest.filter(row => row.slot === "time_study_smaller"))
                .toEqual([expect.objectContaining({ pass: "unrestricted", status: "attempted", made: false })]);
            expect(staged.pool.some(entry => entry.provenance.some(it => it.slot === "time_study_smaller"))).toBe(false);
        } finally {
            vi.restoreAllMocks();
        }
    }, 600_000);
});

describe("the manifest, where long lower output swing lists defer counts", () => {
    // The copper cable sample with an output hand of 1: 16 output swings each output cycle, so 13 lower counts get a clock of their own and
    // the 4 with the longest window cycles are deferred. The list of 98 lower counts, with the ones whose wake-ups cannot be
    // counted, is split in shortest-swing-counts-first.test.ts
    const cableOfSixteenSwings = async (): Promise<Config> => {
        const config = structuredClone(await loadConfigFromFile(config_paths.COPPER_CABLE_FAST));
        config.inserters.find(it => it.id === 2)!.stack_size = 1;
        return config;
    };
    const lowerCounts = (config: Config) => {
        const { lower } = otherSwingCountsOffered(16, 16, false, 240);
        const eligible = lower
            .filter(count => !isWakeLessSwingsCandidate(config, count))
            .map(count => ({ id: `swings-${count}`, lower_swing_count: count }));
        const { first_run, deferred_lower } = splitLowerSwingDefinitions(config, eligible);
        return { initial_ids: first_run.map(def => def.id), deferred_ids: deferred_lower.map(def => def.id) };
    };

    it("notes each deferred lower count that never runs as attempted with nothing made, without shifting later slots", async () => {
        const config = await cableOfSixteenSwings();
        const { initial_ids, deferred_ids } = lowerCounts(config);
        expect(initial_ids).toHaveLength(9);
        expect(deferred_ids).toEqual(["swings-15", "swings-13", "swings-11", "swings-9"]);

        const captures: StagedCapture[] = [];
        const manifest: StagedSlotRow[] = [];
        inOwnSession(() => withStagedCapture(
            { onCapture: capture => { captures.push(capture); }, onSlot: row => { manifest.push(row); } },
            1,
            () => generateClockAlternatives(config, { logger: quiet }),
        ));

        for (const id of initial_ids) {
            expect(manifest.filter(row => row.pass === "unrestricted" && row.slot === id)).toHaveLength(1);
        }
        for (const id of deferred_ids) {
            expect(manifest.filter(row => row.pass === "unrestricted" && row.slot === id))
                .toEqual([expect.objectContaining({ layer: 1, pass: "unrestricted", slot: id, status: "attempted", reason: null, made: false })]);
        }
        for (const step of ["per-branch", "region-layer", "takt-witness", "tighten-selected"]) {
            expect(manifest.filter(row => row.pass === "unrestricted" && row.slot === step)).toHaveLength(1);
        }
        for (const capture of captures) {
            expect(manifest.some(row => row.pass === capture.pass && row.slot === capture.slot), `a row for ${capture.slot} in ${capture.pass}`).toBe(true);
        }
    }, 600_000);

    it("gives each deferred lower count that runs a normal manifest row in its own slot, without shifting later slots", async () => {
        const config = await cableOfSixteenSwings();
        const { initial_ids, deferred_ids } = lowerCounts(config);
        const plan = inOwnSession(() => planClockAlternatives(config, { logger: quiet }));
        const primary_result = plan.primary!.alternatives[0].result;
        const unstable_primary = {
            ...primary_result,
            stability_check: {
                ...primary_result.stability_check,
                as_built: primary_result.stability_check.as_built === undefined
                    ? undefined
                    : { ...primary_result.stability_check.as_built, holds: false },
            },
        };
        const refusal = () => new CodedError("stub refused", reasonOf("no_search_pick", { search: "stub" }));
        const originalForConfig = generation.generateClockForConfig;
        const ran_lower: number[] = [];

        vi.spyOn(phaseShiftedBatch, "phaseShiftedBatchClock").mockImplementation(() => { throw refusal(); });
        vi.spyOn(generation, "generateClockWithSwingBackoff").mockImplementation((_given, _opts, make) => {
            if (make !== undefined) throw refusal();
            return unstable_primary;
        });
        vi.spyOn(generation, "generateClockForConfig").mockImplementation((given, opts) => {
            if (opts?.takt_window_room?.call === "lower_swings") {
                if (opts.takt_window_room.swings !== undefined) ran_lower.push(opts.takt_window_room.swings);
                if (opts.takt_window_room.swings === 9) return originalForConfig(given, opts);
                throw refusal();
            }
            return originalForConfig(given, opts);
        });

        try {
            const captures: StagedCapture[] = [];
            const manifest: StagedSlotRow[] = [];
            inOwnSession(() => withStagedCapture(
                { onCapture: capture => { captures.push(capture); }, onSlot: row => { manifest.push(row); } },
                1,
                () => generateClockAlternatives(config, { logger: quiet }),
            ));

            expect(ran_lower.filter(count => !isWakeLessSwingsCandidate(config, count)).map(count => `swings-${count}`)).toEqual([...initial_ids, ...deferred_ids]);
            for (const id of [...initial_ids, ...deferred_ids]) {
                expect(manifest.filter(row => row.pass === "unrestricted" && row.slot === id))
                    .toEqual([expect.objectContaining({ layer: 1, pass: "unrestricted", slot: id, status: "attempted", reason: null, made: id === "swings-9" })]);
            }
            for (const step of ["per-branch", "region-layer", "takt-witness", "tighten-selected"]) {
                expect(manifest.filter(row => row.pass === "unrestricted" && row.slot === step)).toHaveLength(1);
            }
            for (const capture of captures) {
                expect(manifest.some(row => row.pass === capture.pass && row.slot === capture.slot), `a row for ${capture.slot} in ${capture.pass}`).toBe(true);
            }
        } finally {
            vi.restoreAllMocks();
        }
    }, 600_000);
});
