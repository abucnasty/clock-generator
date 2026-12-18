import { afterEach, describe, expect, it, vi } from "vitest";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { withoutOutsideSupply } from "../config/outside-supply";
import type { Config } from "../config/schema";
import {
    generateClockAlternatives,
    isWakeLessSwingsCandidate,
    planClockAlternatives,
    predictedSwingCountWindowCycleTicks,
    splitLowerSwingDefinitions,
} from "./alternatives";
import * as generation from "./generate-clock";
import * as phaseShiftedBatch from "./candidates/phase-shifted-batch";
import { quiet } from "./generate-blueprint-test-helpers";
import { outputSwingRanking, userForcedTerminalSwingCount, type OutputSwingPass } from "./output-swing-pass";
import { swingCountsListed } from "./planner/window-cycles";
import { stableClockOnOffer, type ClockRanking } from "./rank";
import { CodedError, reasonOf } from "./maker-log";

const options = { logger: quiet, factorio_states: false, fuel_consumption_view: false };

// The 37 wake-less counts of STONE_BRICK_HALF_DRILL_BELT (window cycle >= 36,000 ticks without orbit judging).
const stone_wake_less = [...Array.from({ length: 31 }, (_, at) => 39 + 2 * at), 78, 82, 86, 90, 94, 98];

interface TestFirstDef {
    id: string;
    lower_swing_count?: number;
}

function firstDefinitionsFor(config: Config, swings: number, window_cycle_ticks: number, pass?: OutputSwingPass): TestFirstDef[] {
    const forced = userForcedTerminalSwingCount(config);
    const { lower, higher } = swingCountsListed(swings, swings, forced, window_cycle_ticks, pass);
    const non_wake_less_lower = lower.filter(count => !isWakeLessSwingsCandidate(config, count));
    return [
        { id: "fractional" },
        { id: "even-hands" },
        ...higher.map(count => ({ id: `swings-${count}` })),
        ...non_wake_less_lower.map(count => ({ id: `swings-${count}`, lower_swing_count: count })),
        { id: "lcm-repeat" },
    ];
}

describe("shortest swing counts first", () => {
    const stone = async () => withoutOutsideSupply(await loadConfigFromFile(config_paths.STONE_BRICK_HALF_DRILL_BELT));

    afterEach(() => {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    it("selects the 8 shortest predicted periods plus ties on a long lower-count list by default", async () => {
        const config = await stone();
        const first = firstDefinitionsFor(config, 101, 1200);
        const eligible = first.filter(def => def.lower_swing_count !== undefined);
        expect(eligible).toHaveLength(63);

        const { first_run, deferred_lower } = splitLowerSwingDefinitions(config, first);

        const initial_lower = first_run.filter(def => def.lower_swing_count !== undefined);
        const initial_counts = initial_lower.map(def => def.lower_swing_count!);
        expect(initial_counts).toEqual([8, 4, 2, 1, 16, 24, 12, 6, 3]);
        expect(initial_counts.map(count => predictedSwingCountWindowCycleTicks(config, count)))
            .toEqual([960, 960, 960, 960, 1920, 2880, 2880, 2880, 2880]);

        const deferred_counts = deferred_lower.map(def => def.lower_swing_count!);
        expect(deferred_counts).toHaveLength(54);
        expect(deferred_counts).toEqual([...deferred_counts].sort((a, b) => b - a));

        const wake_less_set = new Set(stone_wake_less);
        expect(initial_counts.filter(count => wake_less_set.has(count))).toEqual([]);
        expect(deferred_counts.filter(count => wake_less_set.has(count))).toEqual([]);

        // Non-lower definitions keep their surrounding positions in first_run.
        expect(first_run.slice(0, 2).map(def => def.id)).toEqual(["fractional", "even-hands"]);
        expect(first_run[first_run.length - 1].id).toBe("lcm-repeat");
    });

    it("leaves short lists (<= 8 eligible lower counts) untouched and activates at 9", async () => {
        const military = await loadConfigFromFile(config_paths.MILITARY_SCIENCE_240);
        const military_first = firstDefinitionsFor(military, 4, 480);
        expect(military_first.filter(def => def.lower_swing_count !== undefined).map(def => def.lower_swing_count))
            .toEqual([3, 2, 1]);
        const military_split = splitLowerSwingDefinitions(military, military_first);
        expect(military_split.first_run.filter(def => def.lower_swing_count !== undefined).map(def => def.lower_swing_count))
            .toEqual([3, 2, 1]);
        expect(military_split.deferred_lower).toEqual([]);

        const config = await stone();
        const boundary8_first = firstDefinitionsFor(config, 9, 1200);
        expect(boundary8_first.filter(def => def.lower_swing_count !== undefined).map(def => def.lower_swing_count))
            .toEqual([8, 7, 6, 5, 4, 3, 2, 1]);
        const boundary8_split = splitLowerSwingDefinitions(config, boundary8_first);
        expect(boundary8_split.first_run.filter(def => def.lower_swing_count !== undefined).map(def => def.lower_swing_count))
            .toEqual([8, 7, 6, 5, 4, 3, 2, 1]);
        expect(boundary8_split.deferred_lower).toEqual([]);

        const boundary9_first = firstDefinitionsFor(config, 10, 1200);
        const boundary9_split = splitLowerSwingDefinitions(config, boundary9_first);
        expect(boundary9_split.first_run.filter(def => def.lower_swing_count !== undefined).map(def => def.lower_swing_count))
            .toEqual([8, 4, 2, 1, 6, 3, 5, 7]);
        expect(boundary9_split.deferred_lower.map(def => def.lower_swing_count)).toEqual([9]);
    });

    it("leaves forced terminal_swing_count unchanged", async () => {
        const base = await stone();
        const forced: Config = { ...base, overrides: { ...base.overrides, terminal_swing_count: 10 } };

        const first = firstDefinitionsFor(forced, 101, 1200);
        expect(first.filter(def => def.lower_swing_count !== undefined)).toEqual([]);
        const split = splitLowerSwingDefinitions(forced, first);
        expect(split.first_run.filter(def => def.lower_swing_count !== undefined)).toEqual([]);
        expect(split.deferred_lower).toEqual([]);

        // Without the forced count the same lower list splits; with it, the forced-count gate keeps it untouched.
        const direct_first = firstDefinitionsFor(base, 101, 1200);
        expect(splitLowerSwingDefinitions(base, direct_first).deferred_lower).toHaveLength(54);
        const direct_split = splitLowerSwingDefinitions(forced, direct_first);
        expect(direct_split.first_run).toEqual(direct_first);
        expect(direct_split.deferred_lower).toEqual([]);
    });

    it("preserves output-swing pass eligibility before the > 8 gate and shortest-8 selection", async () => {
        const config = await stone();
        const pass = {
            limit: { through_count: 4, wait: 6, swing_ticks: 24, placement: { belt: 1, tiles: 1, sender: "s", receiver: "r", copy: 1, upstream_copy: 1 } },
            wait: 0,
        } satisfies OutputSwingPass;

        // Long list with counts 1..4 disallowed: 59 eligible lower counts remain; 1..4 never appear in initial or deferred.
        const long_first = firstDefinitionsFor(config, 101, 1200, pass);
        const long_split = splitLowerSwingDefinitions(config, long_first);
        const initial_counts = long_split.first_run.filter(def => def.lower_swing_count !== undefined).map(def => def.lower_swing_count!);
        const deferred_counts = long_split.deferred_lower.map(def => def.lower_swing_count!);
        for (const disallowed of [1, 2, 3, 4]) {
            expect(initial_counts).not.toContain(disallowed);
            expect(deferred_counts).not.toContain(disallowed);
        }
        // Shortest 8 plus ties at 4800 ticks without 1..4: [8 (960), 16 (1920), 24/12/6 (2880), 32 (3840), 40/20/10/5 (4800)].
        expect(initial_counts).toEqual([8, 16, 24, 12, 6, 32, 40, 20, 10, 5]);
        expect(deferred_counts).toHaveLength(49);
        expect(deferred_counts).toEqual([...deferred_counts].sort((a, b) => b - a));

        // 12 lower counts minus 4 disallowed leaves 8 counts -> <= 8 gate keeps descending order with no deferral.
        const gate_first = firstDefinitionsFor(config, 13, 1200, pass);
        const gate_split = splitLowerSwingDefinitions(config, gate_first);
        expect(gate_split.first_run.filter(def => def.lower_swing_count !== undefined).map(def => def.lower_swing_count))
            .toEqual([12, 11, 10, 9, 8, 7, 6, 5]);
        expect(gate_split.deferred_lower).toEqual([]);
    });

    it("keeps Search deeper untouched in Node and keeps all lower counts in planClockAlternatives", async () => {
        const config = await stone();
        const first = firstDefinitionsFor(config, 101, 1200);
        const expected_descending = first.filter(def => def.lower_swing_count !== undefined).map(def => def.lower_swing_count);

        expect(splitLowerSwingDefinitions(config, first).deferred_lower).toHaveLength(54);

        const deeper: Config = { ...config, overrides: { ...config.overrides, search_for_fewer_wake_ups: true } };
        const split = splitLowerSwingDefinitions(deeper, first);
        expect(split.first_run.filter(def => def.lower_swing_count !== undefined).map(def => def.lower_swing_count))
            .toEqual(expected_descending);
        expect(split.deferred_lower).toEqual([]);

        const tasks = planClockAlternatives(config, options).tasks;
        const planned_lower = tasks
            .filter(task => task.id.startsWith("swings-") && !task.only_when_needed)
            .map(task => Number(task.id.slice(7)));
        const planned_wake_less = tasks
            .filter(task => task.id.startsWith("swings-") && task.wake_less_fallback === true)
            .map(task => Number(task.id.slice(7)))
            .sort((a, b) => a - b);
        expect(planned_lower).toEqual(expected_descending);
        expect(planned_wake_less).toEqual([...stone_wake_less].sort((a, b) => a - b));
    });

    describe("local fallback firing and non-firing", () => {
        const makeClock = (
            id: string,
            fields: {
                verdict?: string;
                wake_ups?: number | null;
                runs_fast?: number;
                recovery_untried?: boolean;
                judged_output_wait?: number;
            },
        ) => {
            const ranking: ClockRanking = {
                meets_target_rate: (fields.verdict ?? "stable") !== "unstable",
                rate_off_target: fields.runs_fast ?? 0,
                holds_expected_output: (fields.verdict ?? "stable") !== "unstable",
                wake_ups_per_minute: fields.wake_ups === undefined ? 1 : fields.wake_ups,
                window_count: 1,
                ...(fields.runs_fast !== undefined && { runs_fast: fields.runs_fast }),
                ...(fields.recovery_untried === true && { recovery_untried: true }),
            };
            return {
                id,
                label: id,
                verdict: fields.verdict ?? "stable",
                judged_output_wait: fields.judged_output_wait,
                ranking,
            };
        };
        const makeRun = (...clocks: ReturnType<typeof makeClock>[]) => ({ signature: clocks[0].id, alternatives: clocks });
        const rank = (it: ReturnType<typeof makeClock>) => it.ranking;

        it("signals undefined when no counted stable clock is on offer, and defined at wake_ups >= 0 including 0", () => {
            expect(stableClockOnOffer([makeRun(makeClock("primary", { verdict: "unstable" }))], rank)).toBeUndefined();
            expect(stableClockOnOffer([makeRun(makeClock("primary", { wake_ups: null }))], rank)).toBeUndefined();
            expect(stableClockOnOffer([makeRun(makeClock("swings-8", { runs_fast: 0.0002, wake_ups: 1 }))], rank)).toBeUndefined();
            expect(stableClockOnOffer([makeRun(makeClock("swings-8", { recovery_untried: true, wake_ups: 1 }))], rank)).toBeUndefined();

            const pass = {
                limit: { through_count: 4, wait: 6, swing_ticks: 24, placement: { belt: 1, tiles: 1, sender: "s", receiver: "r", copy: 1, upstream_copy: 1 } },
                wait: 6,
            } satisfies OutputSwingPass;
            const failed_wait = [makeRun(makeClock("swings-8", { wake_ups: 1, judged_output_wait: 12 }))];
            expect(stableClockOnOffer(failed_wait, it => outputSwingRanking(it, pass))).toBeUndefined();
            expect(stableClockOnOffer(failed_wait, it => outputSwingRanking(it, { ...pass, wait: 12 }))).toEqual({
                id: "swings-8",
                label: "swings-8",
                wake_ups_per_minute: 1,
            });

            expect(stableClockOnOffer([makeRun(makeClock("swings-8", { wake_ups: 0 }))], rank)).toEqual({
                id: "swings-8",
                label: "swings-8",
                wake_ups_per_minute: 0,
            });
            expect(stableClockOnOffer([makeRun(makeClock("primary", { wake_ups: null })), makeRun(makeClock("swings-8", { wake_ups: 2.5 }))], rank)).toEqual({
                id: "swings-8",
                label: "swings-8",
                wake_ups_per_minute: 2.5,
            });
        });

        it("fires fallback in generateClockAlternatives when no initial clock is counted stable, running deferred counts descending before later stages", async () => {
            const config = await stone();
            const originalForConfig = generation.generateClockForConfig;
            const stone_plan = planClockAlternatives(config, options);
            expect(stone_plan.primary).not.toBeNull();
            const primary_result = stone_plan.primary!.alternatives[0].result;
            const unstable_primary = {
                ...primary_result,
                stability_check: {
                    ...primary_result.stability_check,
                    as_built: primary_result.stability_check.as_built === undefined
                        ? undefined
                        : { ...primary_result.stability_check.as_built, holds: false },
                },
            };

            const events: string[] = [];
            const logs: string[] = [];
            const refusal = () => new CodedError("stub refused", reasonOf("no_search_pick", { search: "stub" }));

            vi.spyOn(phaseShiftedBatch, "phaseShiftedBatchClock").mockImplementation(() => {
                events.push("search:shifted-swings");
                throw refusal();
            });
            vi.spyOn(generation, "generateClockWithSwingBackoff").mockImplementation((given, opts, make) => {
                if (make !== undefined) {
                    events.push(`backoff:${make.name || "anonymous"}`);
                    throw refusal();
                }
                events.push("primary");
                return unstable_primary;
            });
            vi.spyOn(generation, "generateClockForConfig").mockImplementation((given, opts) => {
                if (opts?.takt_window_room?.call === "lower_swings") {
                    events.push(`swings-${opts.takt_window_room.swings}`);
                    throw refusal();
                }
                return originalForConfig(given, opts);
            });

            const progress_steps: string[] = [];
            generateClockAlternatives(config, {
                ...options,
                logger: { log: msg => logs.push(msg), warn: () => {}, error: () => {}, debug: () => {} },
                onProgress: ({ step }) => {
                    if (progress_steps[progress_steps.length - 1] !== step) progress_steps.push(step);
                },
            });

            const expected_initial = [8, 4, 2, 1, 16, 24, 12, 6, 3];
            const wake_less_set = new Set(stone_wake_less);
            const initial_set = new Set(expected_initial);
            const expected_deferred = Array.from({ length: 100 }, (_, i) => 100 - i)
                .filter(count => !wake_less_set.has(count) && !initial_set.has(count));

            const lower_events = events.filter(ev => ev.startsWith("swings-")).map(ev => Number(ev.slice(7)));
            expect(lower_events.slice(0, 9)).toEqual(expected_initial);
            expect(lower_events.slice(9, 9 + 54)).toEqual(expected_deferred);
            // Deferred lower counts run before searches (pitchPickupsClock), fallbacks (metered-takers), wake-less fallbacks, and per-branch.
            const last_deferred_idx = events.indexOf(`swings-${expected_deferred[expected_deferred.length - 1]}`);
            const shifted_idx = events.indexOf("search:shifted-swings");
            const full_hand_idx = events.indexOf("backoff:pitchPickupsClock");
            const first_wake_less_idx = events.findIndex(ev => ev.startsWith("swings-") && wake_less_set.has(Number(ev.slice(7))));
            expect(last_deferred_idx).toBeGreaterThan(-1);
            expect(shifted_idx).toBeGreaterThan(last_deferred_idx);
            expect(full_hand_idx).toBeGreaterThan(shifted_idx);
            expect(first_wake_less_idx).toBeGreaterThan(full_hand_idx);
            expect(lower_events.slice(9 + 54)).toHaveLength(37);
            const last_deferred_step_idx = progress_steps.findIndex(step => step.includes(`: ${expected_deferred[expected_deferred.length - 1]} output swing`));
            const metered_step_idx = progress_steps.findIndex(step => /metered takers/i.test(step));
            const per_branch_step_idx = progress_steps.findIndex(step => /coordinated sources/i.test(step));
            expect(last_deferred_step_idx).toBeGreaterThan(-1);
            expect(metered_step_idx).toBeGreaterThan(last_deferred_step_idx);
            expect(per_branch_step_idx).toBeGreaterThan(metered_step_idx);
            expect(logs).toContain(
                `Fallback (${expected_deferred.length} deferred lower output swing counts): no stable clock with counted wake-ups is on offer.`,
            );
        });

        it("skips deferred lower counts without firing fallback when an initial clock is counted stable", async () => {
            const config = await stone();
            const originalForConfig = generation.generateClockForConfig;
            const initial_set = new Set([8, 4, 2, 1, 16, 24, 12, 6, 3]);
            const made_lower: number[] = [];
            const logs: string[] = [];

            // Run the real generator for the 9 initial counts; short-circuit any unexpected deferred count so a red run fails fast.
            vi.spyOn(generation, "generateClockForConfig").mockImplementation((given, opts) => {
                if (opts?.takt_window_room?.call === "lower_swings" && opts.takt_window_room.swings !== undefined) {
                    const count = opts.takt_window_room.swings;
                    made_lower.push(count);
                    if (!initial_set.has(count)) {
                        throw new CodedError("unexpected deferred count", reasonOf("no_search_pick", { search: "stub" }));
                    }
                }
                return originalForConfig(given, opts);
            });

            const result = generateClockAlternatives(config, {
                ...options,
                logger: { log: msg => logs.push(msg), warn: () => {}, error: () => {}, debug: () => {} },
            });

            expect(made_lower).toEqual([8, 4, 2, 1, 16, 24, 12, 6, 3]);
            expect(result.alternatives.map(alt => alt.id)).toEqual([
                "takt_batches_observed",
                "takt_batches_observed_swings_24",
                "takt_batches_observed_swings_16",
                "takt_batches_observed_swings_12",
                "takt_batches_observed_swings_8",
                "takt_batches_observed_swings_6",
                "takt_batches_observed_swings_4",
                "takt_batches_observed_swings_3",
                "takt_batches_observed_swings_2",
                "takt_batches_observed_swings_1",
                "coordinated_sources",
            ]);
            expect(result.alternatives[result.selected_index].id).toBe("coordinated_sources");
            expect(logs.some(msg =>
                msg.startsWith("Not made (")
                && msg.endsWith("a stable clock with counted wake-ups is on offer from the shortest output swing counts.")
            )).toBe(true);
            expect(logs.some(msg => msg.startsWith("Fallback ("))).toBe(false);
            // Skipped deferred counts emit no not_made entries.
            const deferred_ids = new Set(Array.from({ length: 100 }, (_, i) => 100 - i)
                .filter(count => !stone_wake_less.includes(count) && !initial_set.has(count))
                .map(count => `swings-${count}`));
            expect(result.not_made.filter(entry => deferred_ids.has(entry.id))).toEqual([]);
        }, 120_000);
    });

    it("applies shortest-first by default with no environment switch (even if CLOCK_SHORTEST_SWING_COUNTS_FIRST=0)", async () => {
        const stone_config = await stone();
        const stone_first = firstDefinitionsFor(stone_config, 101, 1200);
        const expected_initial = [8, 4, 2, 1, 16, 24, 12, 6, 3];

        vi.unstubAllEnvs();
        const default_split = splitLowerSwingDefinitions(stone_config, stone_first);
        expect(default_split.first_run.filter(def => def.lower_swing_count !== undefined).map(def => def.lower_swing_count))
            .toEqual(expected_initial);
        expect(default_split.deferred_lower).toHaveLength(54);

        vi.stubEnv("CLOCK_SHORTEST_SWING_COUNTS_FIRST", "0");
        expect(splitLowerSwingDefinitions(stone_config, stone_first)).toEqual(default_split);
    });
});
