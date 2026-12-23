import { createHash } from "node:crypto";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../config";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { planningPeriodOf } from "../config/planning-period";
import { isolatedPair } from "../../tests/configs/isolated-output-swing-pair";
import { generateClockAlternatives } from "./alternatives";
import { planClockAlternatives, runClockAlternativeTaskWithParts } from "./alternatives-plan";
import { runCoordinatedSourcesTask, runTightenSelectedTask, tightenSelectedInputOf } from "./alternatives-tasks";
import { type ClockAlternativeRun } from "./alternatives-types";
import * as coordinatedSourcesParts from "./candidates/coordinated-sources-parts";
import { coordinatedSourcesInputOf, type CheckedGroupedPart } from "./candidates/coordinated-sources-parts";
import { currentRegionScope } from "./candidates/region-lift";
import * as study from "./candidates/time-study-windows";
import { EntityRouteError } from "./enable-control-router";
import { quiet, withSearches } from "./generate-blueprint-test-helpers";
import { MAKER_REASON_CODES, type MakerLogEvent } from "./maker-log";
import * as passes from "./output-swing-pass";
import * as outputSwingLimit from "./plan/output-swing-limit";
import type { BlueprintGenerationResult } from "./plan/unclocked-run-types";
import * as rank from "./search";
import * as searchRank from "./search/rank";
import { replaceAlternativeInRuns } from "./tighten-selected-task";
import * as trial from "./trial";

const maker = "time_study_smaller";
const expected_id = "time_study_windows_lcm_5_subtick";
const expected_windows = "1f6eb7fdd31fa2de853a44b87aca728ab413a00718a13525c1cc7aaf2b127373";
const options = { logger: quiet };

const makeStudy = study.timeStudyWindowsClock;
const makeSignature = trial.clockVerificationSignature;

type Call = {
    requested: [number | undefined, number | undefined];
    used?: [number, number];
    region: boolean;
    pass: number | undefined;
    wider: boolean;
    holds?: boolean;
};
let observed: Call[];
let extra: Call[];
let incumbent_result: BlueprintGenerationResult | undefined;

type MakeStudy = typeof makeStudy;
let observe: (made: BlueprintGenerationResult, call: Call) => BlueprintGenerationResult;
let makeObserved: (args: Parameters<MakeStudy>, call: Call) => BlueprintGenerationResult;
let makeExtra: (args: Parameters<MakeStudy>, call: Call) => BlueprintGenerationResult;

function installSpies() {
    observed = [];
    extra = [];
    incumbent_result = undefined;
    observe = made => made;
    makeObserved = (args, call) => observe(makeStudy(...args), call);
    makeExtra = args => makeStudy(...args);
    vi.spyOn(study, "timeStudyWindowsClock").mockImplementation((...args) => {
        const [config, given, mode] = args;
        if (mode !== "always") return makeStudy(...args);
        const call: Call = {
            requested: [config.overrides?.terminal_swing_count, planningPeriodOf(config)],
            region: currentRegionScope() !== undefined, pass: passes.activeOutputSwingPass(config)?.wait,
            wider: given?.time_study_hand_room_outside === true,
        };
        const is_extra = call.requested[1] !== undefined;
        (is_extra ? extra : observed).push(call);
        const made = is_extra ? makeExtra(args, call) : makeObserved(args, call);
        if (!is_extra && !call.wider) incumbent_result = made;
        call.used = [made.used_terminal_swing_count, made.used_lcm];
        call.holds = made.stability_check.holds;
        return made;
    });
    vi.spyOn(trial, "clockVerificationSignature").mockImplementation(makeSignature);
}

beforeEach(installSpies);
afterEach(() => vi.restoreAllMocks());

function windowsHash(windows: unknown) {
    return createHash("sha256").update(JSON.stringify(windows)).digest("hex");
}

function listing(made: Pick<ReturnType<typeof generateClockAlternatives>, "alternatives" | "order" | "selected_index">) {
    return {
        listed: made.alternatives.map(clock => [clock.id, windowsHash(clock.result.clock_windows)]),
        selected: made.alternatives[made.selected_index]?.id,
        order: made.order.map(index => made.alternatives[index].id),
    };
}

function assertReasonCodesValid(events: readonly MakerLogEvent[]) {
    const reasons = events.flatMap(it => (it.reasons as unknown[] | undefined) ?? (it.reason ? [it.reason] : [])).filter(Boolean) as { code: string }[];
    const codes = MAKER_REASON_CODES as Record<string, readonly string[]>;
    for (const reason of reasons) {
        expect(Object.keys(codes), JSON.stringify(reason)).toContain(reason.code);
        expect(reason.code, "a reason no site gave a code").not.toBe("other");
        expect(Object.keys(reason).filter(field => field !== "code").sort()).toEqual([...codes[reason.code]].sort());
    }
}

function assertMetallurgic(made: Pick<ReturnType<typeof generateClockAlternatives>, "alternatives" | "selected_index">) {
    expect(made.selected_index).toBe(7);
    const clock = made.alternatives[made.selected_index];
    expect(clock).toMatchObject({ id: expected_id, maker, verdict: "stable", assessment: { holds: true, wake_ups_per_minute: 484.875 },
        ranking: { meets_target_rate: true } });
    expect(windowsHash(clock.result.clock_windows)).toBe(expected_windows);
    expect(clock.result.subtick?.clock.window_cycle_ticks).toBe(640);
}

describe("Metallurgic Science 45", () => {
    let config: Config;
    let quiet_run: ReturnType<typeof generateClockAlternatives>;
    let quiet_extra: Call[];

    beforeAll(async () => {
        config = await loadConfigFromFile(config_paths.METALLURGIC_SCIENCE_45);
        installSpies();
        try {
            quiet_run = generateClockAlternatives(config, options);
            quiet_extra = [...extra];
        } finally {
            vi.restoreAllMocks();
        }
    });

    it("allows one 2 × 5 trial in each Metallurgic generation, with and without a maker log", () => {
        const events: MakerLogEvent[] = [];
        const logged = generateClockAlternatives(config, { ...options, makerLog: event => { events.push(event); } });

        expect([...quiet_extra, ...extra].map(call => [call.requested, call.used])).toEqual([[[2, 5], [2, 5]], [[2, 5], [2, 5]]]);
        assertMetallurgic(quiet_run);
        assertMetallurgic(logged);
        expect(listing(logged)).toEqual(listing(quiet_run));
        const ticks = events.find(event => event.event === "ticks")?.rows as { maker: string; ticks: number }[];
        expect(ticks.some(row => row.maker === maker && row.ticks > 0)).toBe(true);
        expect(events.filter(event => event.event === "not_made" && event.id === maker)).toEqual([]);
        assertReasonCodesValid(events);
    });

    it("assembles the same Metallurgic listing through the site's independent tasks", () => {
        const plan = planClockAlternatives(config, options);
        const tasks = plan.tasks.filter(task => !task.coordinated_sources && !task.region_layer);
        let runs: (ClockAlternativeRun | null)[] = [plan.primary, ...tasks.map(() => null)];
        const parts: (CheckedGroupedPart[] | undefined)[] = [plan.composition_parts];
        let smaller: ClockAlternativeRun | null = null;
        let smaller_parts: CheckedGroupedPart[] | undefined;
        const ranking = (clock: NonNullable<typeof plan.primary>["alternatives"][number]) => clock.ranking;
        const listsOnlyStable = (value: ClockAlternativeRun): boolean =>
            value.alternatives.every(it => it.verdict === "stable") && (value.also ?? []).every(listsOnlyStable);
        const run = (task: typeof tasks[number], incumbent?: ReturnType<typeof rank.stableClockOnOffer>) => {
            const index = 1 + tasks.indexOf(task);
            const before = runs.slice(0, index);
            const known = before.flatMap(item => item?.alternatives.length ? [item.signature] : []);
            const stable_signatures = [...new Set(before.flatMap(item => item !== null && item.alternatives.length > 0 && listsOnlyStable(item) ? [item.signature] : []))];
            const result = runClockAlternativeTaskWithParts(config, plan.context, task.id, options, known,
                incumbent === undefined ? undefined : { incumbent, stable_signatures });
            runs[index] = result.run;
            parts[index] = result.composition_parts;
            if (result.smaller_time_study) {
                smaller = result.smaller_time_study.run;
                smaller_parts = result.smaller_time_study.composition_parts;
            }
        };
        tasks.filter(task => !task.only_when_needed).forEach(task => run(task));
        const stage = tasks.filter(task => task.only_when_needed && !task.fallback);
        const incumbent = rank.stableClockOnOffer(runs, ranking);
        rank.searchesToRun(runs, ranking, stage, plan.context.window_cycle_ticks).forEach(task => run(task, incumbent));
        if (smaller !== null) {
            runs.push(smaller);
            parts.push(smaller_parts);
        }
        const ordinary = rank.combineClockAlternativeRuns(runs, ranking);
        const signatures = (value: ClockAlternativeRun | null): string[] => value === null ? [] : [value.signature, ...(value.also ?? []).flatMap(signatures)];
        runs.push(runCoordinatedSourcesTask(config, coordinatedSourcesInputOf(runs, ordinary.order.map(index => ordinary.alternatives[index].id), parts),
            options, runs.flatMap(signatures), plan.context.regions));
        const combined = rank.combineClockAlternativeRuns(runs, ranking);
        const selected = combined.alternatives[combined.selected_index];
        const to_tighten = tightenSelectedInputOf(selected);
        if (to_tighten !== undefined) {
            const tightened = runTightenSelectedTask(config, to_tighten, options);
            if (tightened !== null) runs = replaceAlternativeInRuns(runs, tightened, selected);
        }
        const site = rank.combineClockAlternativeRuns(runs, ranking, true);
        expect([site.alternatives[site.selected_index]?.id, site.alternatives[site.selected_index]?.assessment.wake_ups_per_minute])
            .toEqual([expected_id, 484.875]);
        assertMetallurgic(site);
        expect(extra.map(call => [call.requested, call.used])).toEqual([[[2, 5], [2, 5]]]);
        expect(listing(site)).toEqual(listing(quiet_run));
    });
});

it("uses one trial across Military's repeated ordinary holds and keeps its selected clock", async () => {
    const config = await loadConfigFromFile(config_paths.MILITARY_SCIENCE_240);
    const made = generateClockAlternatives(config, options);
    expect(observed.filter(call => !call.wider && !call.region && call.holds && call.used?.[0] === 3).length).toBeGreaterThanOrEqual(2);
    expect(extra.map(call => [call.requested, call.used])).toEqual([[[1, 2], [1, 2]]]);
    expect(made.alternatives[made.selected_index]).toMatchObject({ id: "coordinated_sources", assessment: { wake_ups_per_minute: 360 } });
});

function force(made: BlueprintGenerationResult, swings: number, lcm: number, holds = true): BlueprintGenerationResult {
    return { ...made, used_terminal_swing_count: swings, used_lcm: lcm, stability_check: { ...made.stability_check, holds } };
}

function copyIncumbent(swings: number, lcm: number): BlueprintGenerationResult {
    if (incumbent_result === undefined) throw new Error("expected an incumbent Time Study result before the extra call");
    return force(incumbent_result, swings, lcm);
}

describe("the smaller Time Study allowance", () => {
    let furnace_config: Config;
    let eligible_extra: Call[];

    beforeAll(async () => {
        furnace_config = withSearches(await loadConfigFromFile(config_paths.ELECTRIC_FURNACE_20));
        installSpies();
        try {
            observe = made => force(made, 4, 25);
            makeExtra = (_args, call) => copyIncumbent(call.requested[0]!, call.requested[1]!);
            generateClockAlternatives(furnace_config, options);
            eligible_extra = [...extra];
        } finally {
            vi.restoreAllMocks();
        }
    });

    it("respects the input's forced swing count", () => {
        expect(eligible_extra.map(call => call.requested)).toEqual([[2, 5]]);
        observe = made => force(made, 4, 25);
        makeExtra = (_args, call) => copyIncumbent(call.requested[0]!, call.requested[1]!);
        generateClockAlternatives({ ...furnace_config, overrides: { ...furnace_config.overrides, terminal_swing_count: 1 } }, options);
        expect(observed.some(call => !call.wider && !call.region && call.holds)).toBe(true);
        expect(extra).toEqual([]);
    });

    it.each([[1, 25], [4, 23]])("skips an ordinary hold at %i × %i", (swings, lcm) => {
        expect(eligible_extra.map(call => call.requested)).toEqual([[2, 5]]);
        observe = made => force(made, swings, lcm);
        makeExtra = (_args, call) => copyIncumbent(call.requested[0]!, call.requested[1]!);
        generateClockAlternatives(furnace_config, options);
        expect(extra).toEqual([]);
    });

    it("skips the smaller pair when the wider run already tried it", () => {
        expect(eligible_extra.map(call => call.requested)).toEqual([[2, 5]]);
        observe = (made, call) => call.wider ? force(made, 2, 5) :
            { ...force(made, 4, 25), derived_clock_windows: { ...made.derived_clock_windows!, hand_room_inside: true } };
        makeExtra = (_args, call) => copyIncumbent(call.requested[0]!, call.requested[1]!);
        generateClockAlternatives(furnace_config, options);
        expect(observed.some(call => call.wider && call.used?.[0] === 2 && call.used?.[1] === 5)).toBe(true);
        expect(extra).toEqual([]);
    });

    it("skips at decision time when a wider run tried the pair before the ordinary hold", async () => {
        const config = withSearches(await isolatedPair());
        const allowed = vi.spyOn(passes, "swingCountAllowed");
        const unpruned = (args: Parameters<MakeStudy>) => passes.withOutputSwingPass(args[0], undefined, () => makeStudy(...args));
        makeObserved = (args, call) => {
            const made = unpruned(args);
            if (call.pass === 0) {
                return call.wider ? force(made, 13, 5, false)
                    : { ...force(made, 26, 25, false), derived_clock_windows: { ...made.derived_clock_windows!, hand_room_inside: true } };
            }
            return force(made, 26, 25, true);
        };
        makeExtra = (_args, call) => copyIncumbent(call.requested[0]!, call.requested[1]!);
        generateClockAlternatives(config, options);
        expect(observed.some(call => call.wider && call.pass === 0 && call.used?.[0] === 13 && call.used?.[1] === 5)).toBe(true);
        const hold_pass = observed.find(call => !call.wider && call.pass !== 0 && call.holds && call.used?.[0] === 26 && call.used?.[1] === 25)?.pass;
        expect(hold_pass).toBeDefined();
        expect(extra).toEqual([]);
        expect(allowed.mock.calls.some(([pass, swings]) => pass?.wait === hold_pass && swings === 13)).toBe(false);
    });

    it("excludes Time Study calls inside Region Lift", async () => {
        // UTILITY_SCIENCE_320_METERED_TAKERS exceeds the 2,400-tick observed-window limit (5,184 outer / 10,368 cut).
        // GRENADE_240_FILLS_BELT_EXACTLY (112 ticks) runs Time Study both outside and inside Region Lift.
        const region_build = withSearches(await loadConfigFromFile(config_paths.GRENADE_240_FILLS_BELT_EXACTLY));
        const limit = { through_count: 0, wait: 1, swing_ticks: 1,
            placement: { belt: 1, tiles: 1, sender: "a", receiver: "b", copy: 2, upstream_copy: 1 } };
        vi.spyOn(outputSwingLimit, "outputSwingLimitOf").mockReturnValue(limit);
        vi.spyOn(passes, "qualifiesAtOutputWait").mockImplementation((_clock, wait) => wait >= 1);
        let pass_index = 0;
        const origNext = passes.nextOutputSwingPass;
        vi.spyOn(passes, "nextOutputSwingPass").mockImplementation((...args) => {
            pass_index++;
            return origNext(...args);
        });
        // Pass 0 outer does not hold while pass 0 Region Lift holds at 4 × 25; pass 1 outer holds at 6 × 25.
        // Ignoring the region hold leaves the outer allowance open so pass 1 tries 3 × 5 rather than closing or poisoning with 2 × 5.
        let saw_region_hold_in_pass0 = false;
        observe = (made, call) => {
            if (call.region) {
                if (pass_index === 0) saw_region_hold_in_pass0 = true;
                return force(made, 4, 25, true);
            }
            return pass_index === 0 ? force(made, 4, 25, false) : force(made, 6, 25, true);
        };
        makeExtra = (_args, call) => copyIncumbent(call.requested[0]!, call.requested[1]!);
        generateClockAlternatives(region_build, options);
        expect(saw_region_hold_in_pass0).toBe(true);
        expect(pass_index).toBeGreaterThanOrEqual(1);
        expect(extra.filter(call => call.region)).toEqual([]);
        expect(extra.map(call => [call.requested, call.region])).toEqual([[[3, 5], false]]);
    });

    it("keeps refused smaller Time Study composition parts aligned with runs", () => {
        expect(eligible_extra.map(call => call.requested)).toEqual([[2, 5]]);
        const compositionInput = vi.spyOn(coordinatedSourcesParts, "coordinatedSourcesInputOfWithModel");
        observe = made => force(made, 4, 25);
        makeExtra = () => {
            const base = incumbent_result!;
            const entries = Object.entries(base.clock_windows);
            const [first_id, first_ranges] = entries.find(([, ranges]) => ranges.length > 0)!;
            const windows = {
                ...base.clock_windows,
                [first_id]: [{ ...first_ranges[0], end: first_ranges[0].end + 1 }, ...first_ranges.slice(1)],
            };
            const refused_part: CheckedGroupedPart = {
                name: "smaller-time-study-refused-part",
                window_cycle_ticks: base.simulation_duration.ticks,
                windows,
                counted: true,
            };
            coordinatedSourcesParts.offerCheckedGroupedPart(refused_part);
            throw new Error("refuse after offering a checked part");
        };
        generateClockAlternatives(furnace_config, options);
        expect(extra.map(call => call.requested)).toEqual([[2, 5]]);
        expect(compositionInput).toHaveBeenCalled();
        const [model, runs_arg, , refused_parts_arg] = compositionInput.mock.calls.at(-1)!;
        expect(model.version).toBe("ordinary-v1");
        const slot = refused_parts_arg?.findIndex(parts => parts?.some(part => part.name === "smaller-time-study-refused-part")) ?? -1;
        expect(slot).toBeGreaterThanOrEqual(0);
        expect(runs_arg[slot]).toBeNull();
        expect(compositionInput.mock.results.at(-1)?.value.parts.some((part: { name: string }) => part.name === "smaller-time-study-refused-part")).toBe(true);
    });

    it("carries the site's smaller Time Study allowance and earlier listed IDs across output passes", () => {
        const plan = planClockAlternatives(furnace_config, options);
        observe = made => force(made, 4, 25);
        makeExtra = (_args, call) => copyIncumbent(call.requested[0]!, call.requested[1]!);
        const first = runClockAlternativeTaskWithParts(furnace_config, plan.context, "derived", options);
        expect(extra.map(call => call.requested)).toEqual([[2, 5]]);
        expect(first.smaller_time_study_allowance?.decided).toBe(true);
        const smaller_id = first.smaller_time_study?.run?.alternatives[0]?.id;
        expect(smaller_id).toBeDefined();

        // A later pass receiving the closed allowance makes no extra call even on an eligible hold.
        extra.length = 0;
        const second = runClockAlternativeTaskWithParts(furnace_config, plan.context, "derived", options, [], undefined,
            { allowance: first.smaller_time_study_allowance });
        expect(extra).toEqual([]);
        expect(second.smaller_time_study).toBeUndefined();

        // A pass whose wider run tried (2, 5) without an ordinary hold carries that tried set into the next pass.
        extra.length = 0;
        observe = (made, call) => call.wider ? force(made, 2, 5, false)
            : { ...force(made, 4, 25, false), derived_clock_windows: { ...made.derived_clock_windows!, hand_room_inside: true } };
        const open_pass = runClockAlternativeTaskWithParts(furnace_config, plan.context, "derived", options);
        expect(open_pass.smaller_time_study_allowance?.decided).toBe(false);
        expect(open_pass.smaller_time_study_allowance?.tried).toContain("2×5");
        observe = made => force(made, 4, 25, true);
        const later_hold = runClockAlternativeTaskWithParts(furnace_config, plan.context, "derived", options, [], undefined,
            { allowance: open_pass.smaller_time_study_allowance });
        expect(extra).toEqual([]);
        expect(later_hold.smaller_time_study).toBeUndefined();
        expect(later_hold.smaller_time_study_allowance?.decided).toBe(true);

        // Earlier listed IDs passed from the site trigger listed_id_collision refusal.
        extra.length = 0;
        const not_made: { id: string; reason: string }[] = [];
        const collided = runClockAlternativeTaskWithParts(furnace_config, plan.context, "derived",
            { ...options, onNotMade: clock => { not_made.push(clock); } }, [], undefined,
            { listed_ids: [smaller_id!] });
        expect(extra.map(call => call.requested)).toEqual([[2, 5]]);
        expect(collided.smaller_time_study).toBeUndefined();
        expect(not_made.some(row => row.id === maker && row.reason.includes("reused an already listed clock ID"))).toBe(true);
    });

    it.each(["find", "improve", "full"] as const)("spends one allowance across passes in %s and rejects a pair below the pass limit", async stage => {
        const config = withSearches(await isolatedPair());
        const next = vi.spyOn(passes, "nextOutputSwingPass");
        // On pass 0 (wait = 0, through_count = 12), isolatedPair's planned 6 swings would be pruned before returning.
        // Obtain the real unpruned result for the mock so observed holds happen on pass 0 with the real swingCountAllowed.
        const unprunedObserved = (swings: number, lcm: number) => (args: Parameters<MakeStudy>) =>
            force(passes.withOutputSwingPass(args[0], undefined, () => makeStudy(...args)), swings, lcm);
        makeObserved = unprunedObserved(26, 25);
        makeExtra = () => { throw new Error("keep the ordinary output-wait result"); };
        generateClockAlternatives(config, { ...options, search_stage: stage });
        expect(next).toHaveBeenCalled();
        expect(extra.map(call => [call.requested, call.pass])).toEqual([[[13, 5], 0]]);
        extra.length = 0;
        makeObserved = unprunedObserved(4, 25);
        generateClockAlternatives(config, { ...options, search_stage: stage });
        expect(extra).toEqual([]);
    });
});

describe("a refused smaller Time Study", () => {
    const injected = ["EntityRouteError", "Error", "pair_mismatch", "listed_id_collision"] as const;
    let furnace_config: Config;
    let baseline: ReturnType<typeof listing>;

    beforeAll(async () => {
        furnace_config = withSearches(await loadConfigFromFile(config_paths.ELECTRIC_FURNACE_20));
        installSpies();
        try {
            observe = made => force(made, 4, 23);
            baseline = listing(generateClockAlternatives(furnace_config, options));
            expect(extra).toEqual([]);
        } finally {
            vi.restoreAllMocks();
        }
    });

    it.each(injected)("keeps the generation when the cause is %s", cause => {
        observe = made => force(made, 4, 25);
        makeExtra = () => {
            if (cause === "EntityRouteError") throw new EntityRouteError("an unrouted test inserter");
            return copyIncumbent(cause === "pair_mismatch" ? 1 : 2, 5);
        };
        if (cause === "Error") {
            vi.spyOn(trial, "clockVerificationSignature").mockImplementation((given, result) => {
                if (planningPeriodOf(given) === 5) throw new Error("injected after the maker returned");
                return makeSignature(given, result);
            });
        }
        if (cause === "listed_id_collision") {
            const check = searchRank.hasListedIdCollision;
            vi.spyOn(searchRank, "hasListedIdCollision").mockImplementation((runs, candidate) => {
                if (candidate === null) return check(runs, candidate);
                const id = candidate.alternatives[0].id;
                return check([...runs, { ...candidate, alternatives: [], also: [{ ...candidate, alternatives: [{ ...candidate.alternatives[0], id }] }] }], candidate);
            });
        }
        for (const log_enabled of [false, true]) {
            extra.length = 0;
            const log = vi.fn();
            const events: MakerLogEvent[] = [];
            const made = generateClockAlternatives(furnace_config, { logger: { ...quiet, log },
                ...(log_enabled && { makerLog: (event: MakerLogEvent) => { events.push(event); } }) });
            expect(extra.map(call => call.requested)).toEqual([[2, 5]]);
            expect(listing(made)).toEqual(baseline);
            expect(made.alternatives.some(clock => clock.maker === maker)).toBe(false);
            const refused = made.not_made.filter(row => row.id === maker);
            expect(refused).toHaveLength(1);
            expect(log.mock.calls.filter(([line]) => String(line).includes("Time Study at 2 swings and a repeat of 5 output cycles could not be made"))).toHaveLength(1);
            const emitted = events.filter(event => event.event === "not_made" && event.id === maker);
            expect(emitted).toEqual(log_enabled ? [expect.objectContaining({ reason: { code: "time_study_smaller_refused", terminal_swing_count: 2, lcm: 5, cause } })] : []);
            if (log_enabled) assertReasonCodesValid(events);
        }
    });
});

it("detects an ID collision inside a run's also rows", () => {
    const child = { signature: "child", alternatives: [{ id: "same" }] } as ClockAlternativeRun;
    const existing = { signature: "existing", alternatives: [], also: [child] };
    const candidate = { ...child, signature: "candidate" };
    const candidate_also = { signature: "candidate-also", alternatives: [{ id: "other" }] as ClockAlternativeRun["alternatives"], also: [candidate] };
    expect(rank.hasListedIdCollision([existing], candidate)).toBe(true);
    expect(rank.hasListedIdCollision([existing], candidate_also)).toBe(true);
    expect(rank.hasListedIdCollision([existing], { ...candidate, alternatives: [{ ...candidate.alternatives[0], id: "different" }] })).toBe(false);
    expect(rank.hasListedIdCollision([null, existing], null)).toBe(false);
});
