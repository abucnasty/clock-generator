import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfigPaths } from "../config/config-paths";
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
const stoneWakeLess = [...Array.from({ length: 31 }, (_, at) => 39 + 2 * at), 78, 82, 86, 90, 94, 98];

interface TestFirstDef {
    id: string;
    lower_swing_count?: number;
}

function firstDefinitionsFor(config: Config, swings: number, window_cycle_ticks: number, pass?: OutputSwingPass): TestFirstDef[] {
    const forced = userForcedTerminalSwingCount(config);
    const { lower, higher } = swingCountsListed(swings, swings, forced, window_cycle_ticks, pass);
    const nonWakeLessLower = lower.filter(count => !isWakeLessSwingsCandidate(config, count));
    return [
        { id: "fractional" },
        { id: "even-hands" },
        ...higher.map(count => ({ id: `swings-${count}` })),
        ...nonWakeLessLower.map(count => ({ id: `swings-${count}`, lower_swing_count: count })),
        { id: "lcm-repeat" },
    ];
}

describe("shortest swing counts first", () => {
    const stone = async () => withoutOutsideSupply(await loadConfigFromFile(ConfigPaths.STONE_BRICK_HALF_DRILL_BELT));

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

        const initialLower = first_run.filter(def => def.lower_swing_count !== undefined);
        const initialCounts = initialLower.map(def => def.lower_swing_count!);
        expect(initialCounts).toEqual([8, 4, 2, 1, 16, 24, 12, 6, 3]);
        expect(initialCounts.map(count => predictedSwingCountWindowCycleTicks(config, count)))
            .toEqual([960, 960, 960, 960, 1920, 2880, 2880, 2880, 2880]);

        const deferredCounts = deferred_lower.map(def => def.lower_swing_count!);
        expect(deferredCounts).toHaveLength(54);
        expect(deferredCounts).toEqual([...deferredCounts].sort((a, b) => b - a));

        const wakeLessSet = new Set(stoneWakeLess);
        expect(initialCounts.filter(count => wakeLessSet.has(count))).toEqual([]);
        expect(deferredCounts.filter(count => wakeLessSet.has(count))).toEqual([]);

        // Non-lower definitions keep their surrounding positions in first_run.
        expect(first_run.slice(0, 2).map(def => def.id)).toEqual(["fractional", "even-hands"]);
        expect(first_run[first_run.length - 1].id).toBe("lcm-repeat");
    });

    it("leaves short lists (<= 8 eligible lower counts) untouched and activates at 9", async () => {
        const military = await loadConfigFromFile(ConfigPaths.MILITARY_SCIENCE_240);
        const militaryFirst = firstDefinitionsFor(military, 4, 480);
        expect(militaryFirst.filter(def => def.lower_swing_count !== undefined).map(def => def.lower_swing_count))
            .toEqual([3, 2, 1]);
        const militarySplit = splitLowerSwingDefinitions(military, militaryFirst);
        expect(militarySplit.first_run.filter(def => def.lower_swing_count !== undefined).map(def => def.lower_swing_count))
            .toEqual([3, 2, 1]);
        expect(militarySplit.deferred_lower).toEqual([]);

        const config = await stone();
        const boundary8First = firstDefinitionsFor(config, 9, 1200);
        expect(boundary8First.filter(def => def.lower_swing_count !== undefined).map(def => def.lower_swing_count))
            .toEqual([8, 7, 6, 5, 4, 3, 2, 1]);
        const boundary8Split = splitLowerSwingDefinitions(config, boundary8First);
        expect(boundary8Split.first_run.filter(def => def.lower_swing_count !== undefined).map(def => def.lower_swing_count))
            .toEqual([8, 7, 6, 5, 4, 3, 2, 1]);
        expect(boundary8Split.deferred_lower).toEqual([]);

        const boundary9First = firstDefinitionsFor(config, 10, 1200);
        const boundary9Split = splitLowerSwingDefinitions(config, boundary9First);
        expect(boundary9Split.first_run.filter(def => def.lower_swing_count !== undefined).map(def => def.lower_swing_count))
            .toEqual([8, 4, 2, 1, 6, 3, 5, 7]);
        expect(boundary9Split.deferred_lower.map(def => def.lower_swing_count)).toEqual([9]);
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
        const directFirst = firstDefinitionsFor(base, 101, 1200);
        expect(splitLowerSwingDefinitions(base, directFirst).deferred_lower).toHaveLength(54);
        const directSplit = splitLowerSwingDefinitions(forced, directFirst);
        expect(directSplit.first_run).toEqual(directFirst);
        expect(directSplit.deferred_lower).toEqual([]);
    });

    it("preserves output-swing pass eligibility before the > 8 gate and shortest-8 selection", async () => {
        const config = await stone();
        const pass = {
            limit: { through_count: 4, wait: 6, swing_ticks: 24, placement: { belt: 1, tiles: 1, sender: "s", receiver: "r", copy: 1, upstream_copy: 1 } },
            wait: 0,
        } satisfies OutputSwingPass;

        // Long list with counts 1..4 disallowed: 59 eligible lower counts remain; 1..4 never appear in initial or deferred.
        const longFirst = firstDefinitionsFor(config, 101, 1200, pass);
        const longSplit = splitLowerSwingDefinitions(config, longFirst);
        const initialCounts = longSplit.first_run.filter(def => def.lower_swing_count !== undefined).map(def => def.lower_swing_count!);
        const deferredCounts = longSplit.deferred_lower.map(def => def.lower_swing_count!);
        for (const disallowed of [1, 2, 3, 4]) {
            expect(initialCounts).not.toContain(disallowed);
            expect(deferredCounts).not.toContain(disallowed);
        }
        // Shortest 8 plus ties at 4800 ticks without 1..4: [8 (960), 16 (1920), 24/12/6 (2880), 32 (3840), 40/20/10/5 (4800)].
        expect(initialCounts).toEqual([8, 16, 24, 12, 6, 32, 40, 20, 10, 5]);
        expect(deferredCounts).toHaveLength(49);
        expect(deferredCounts).toEqual([...deferredCounts].sort((a, b) => b - a));

        // 12 lower counts minus 4 disallowed leaves 8 counts -> <= 8 gate keeps descending order with no deferral.
        const gateFirst = firstDefinitionsFor(config, 13, 1200, pass);
        const gateSplit = splitLowerSwingDefinitions(config, gateFirst);
        expect(gateSplit.first_run.filter(def => def.lower_swing_count !== undefined).map(def => def.lower_swing_count))
            .toEqual([12, 11, 10, 9, 8, 7, 6, 5]);
        expect(gateSplit.deferred_lower).toEqual([]);
    });

    it("keeps Search deeper untouched in Node and keeps all lower counts in planClockAlternatives", async () => {
        const config = await stone();
        const first = firstDefinitionsFor(config, 101, 1200);
        const expectedDescending = first.filter(def => def.lower_swing_count !== undefined).map(def => def.lower_swing_count);

        expect(splitLowerSwingDefinitions(config, first).deferred_lower).toHaveLength(54);

        const deeper: Config = { ...config, overrides: { ...config.overrides, search_for_fewer_wake_ups: true } };
        const split = splitLowerSwingDefinitions(deeper, first);
        expect(split.first_run.filter(def => def.lower_swing_count !== undefined).map(def => def.lower_swing_count))
            .toEqual(expectedDescending);
        expect(split.deferred_lower).toEqual([]);

        const tasks = planClockAlternatives(config, options).tasks;
        const plannedLower = tasks
            .filter(task => task.id.startsWith("swings-") && !task.only_when_needed)
            .map(task => Number(task.id.slice(7)));
        const plannedWakeLess = tasks
            .filter(task => task.id.startsWith("swings-") && task.wake_less_fallback === true)
            .map(task => Number(task.id.slice(7)))
            .sort((a, b) => a - b);
        expect(plannedLower).toEqual(expectedDescending);
        expect(plannedWakeLess).toEqual([...stoneWakeLess].sort((a, b) => a - b));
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
            const failedWait = [makeRun(makeClock("swings-8", { wake_ups: 1, judged_output_wait: 12 }))];
            expect(stableClockOnOffer(failedWait, it => outputSwingRanking(it, pass))).toBeUndefined();
            expect(stableClockOnOffer(failedWait, it => outputSwingRanking(it, { ...pass, wait: 12 }))).toEqual({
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
            const stonePlan = planClockAlternatives(config, options);
            expect(stonePlan.primary).not.toBeNull();
            const primaryResult = stonePlan.primary!.alternatives[0].result;
            const unstablePrimary = {
                ...primaryResult,
                stability_check: {
                    ...primaryResult.stability_check,
                    as_built: primaryResult.stability_check.as_built === undefined
                        ? undefined
                        : { ...primaryResult.stability_check.as_built, holds: false },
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
                return unstablePrimary;
            });
            vi.spyOn(generation, "generateClockForConfig").mockImplementation((given, opts) => {
                if (opts?.takt_window_room?.call === "lower_swings") {
                    events.push(`swings-${opts.takt_window_room.swings}`);
                    throw refusal();
                }
                return originalForConfig(given, opts);
            });

            const progressSteps: string[] = [];
            generateClockAlternatives(config, {
                ...options,
                logger: { log: msg => logs.push(msg), warn: () => {}, error: () => {}, debug: () => {} },
                on_progress: ({ step }) => {
                    if (progressSteps[progressSteps.length - 1] !== step) progressSteps.push(step);
                },
            });

            const expectedInitial = [8, 4, 2, 1, 16, 24, 12, 6, 3];
            const wakeLessSet = new Set(stoneWakeLess);
            const initialSet = new Set(expectedInitial);
            const expectedDeferred = Array.from({ length: 100 }, (_, i) => 100 - i)
                .filter(count => !wakeLessSet.has(count) && !initialSet.has(count));

            const lowerEvents = events.filter(ev => ev.startsWith("swings-")).map(ev => Number(ev.slice(7)));
            expect(lowerEvents.slice(0, 9)).toEqual(expectedInitial);
            expect(lowerEvents.slice(9, 9 + 54)).toEqual(expectedDeferred);
            // Deferred lower counts run before searches (pitchPickupsClock), fallbacks (metered-takers), wake-less fallbacks, and per-branch.
            const lastDeferredIdx = events.indexOf(`swings-${expectedDeferred[expectedDeferred.length - 1]}`);
            const shiftedIdx = events.indexOf("search:shifted-swings");
            const fullHandIdx = events.indexOf("backoff:pitchPickupsClock");
            const firstWakeLessIdx = events.findIndex(ev => ev.startsWith("swings-") && wakeLessSet.has(Number(ev.slice(7))));
            expect(lastDeferredIdx).toBeGreaterThan(-1);
            expect(shiftedIdx).toBeGreaterThan(lastDeferredIdx);
            expect(fullHandIdx).toBeGreaterThan(shiftedIdx);
            expect(firstWakeLessIdx).toBeGreaterThan(fullHandIdx);
            expect(lowerEvents.slice(9 + 54)).toHaveLength(37);
            const lastDeferredStepIdx = progressSteps.findIndex(step => step.includes(`: ${expectedDeferred[expectedDeferred.length - 1]} output swing`));
            const meteredStepIdx = progressSteps.findIndex(step => /metered takers/i.test(step));
            const perBranchStepIdx = progressSteps.findIndex(step => /coordinated sources/i.test(step));
            expect(lastDeferredStepIdx).toBeGreaterThan(-1);
            expect(meteredStepIdx).toBeGreaterThan(lastDeferredStepIdx);
            expect(perBranchStepIdx).toBeGreaterThan(meteredStepIdx);
            expect(logs).toContain(
                `Fallback (${expectedDeferred.length} deferred lower output swing counts): no stable clock with counted wake-ups is on offer.`,
            );
        });

        it("skips deferred lower counts without firing fallback when an initial clock is counted stable", async () => {
            const config = await stone();
            const originalForConfig = generation.generateClockForConfig;
            const initialSet = new Set([8, 4, 2, 1, 16, 24, 12, 6, 3]);
            const madeLower: number[] = [];
            const logs: string[] = [];

            // Run the real generator for the 9 initial counts; short-circuit any unexpected deferred count so a red run fails fast.
            vi.spyOn(generation, "generateClockForConfig").mockImplementation((given, opts) => {
                if (opts?.takt_window_room?.call === "lower_swings" && opts.takt_window_room.swings !== undefined) {
                    const count = opts.takt_window_room.swings;
                    madeLower.push(count);
                    if (!initialSet.has(count)) {
                        throw new CodedError("unexpected deferred count", reasonOf("no_search_pick", { search: "stub" }));
                    }
                }
                return originalForConfig(given, opts);
            });

            const result = generateClockAlternatives(config, {
                ...options,
                logger: { log: msg => logs.push(msg), warn: () => {}, error: () => {}, debug: () => {} },
            });

            expect(madeLower).toEqual([8, 4, 2, 1, 16, 24, 12, 6, 3]);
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
            const deferredIds = new Set(Array.from({ length: 100 }, (_, i) => 100 - i)
                .filter(count => !stoneWakeLess.includes(count) && !initialSet.has(count))
                .map(count => `swings-${count}`));
            expect(result.not_made.filter(entry => deferredIds.has(entry.id))).toEqual([]);
        }, 120_000);
    });

    it("applies shortest-first by default with no environment switch (even if CLOCK_SHORTEST_SWING_COUNTS_FIRST=0)", async () => {
        const stoneConfig = await stone();
        const stoneFirst = firstDefinitionsFor(stoneConfig, 101, 1200);
        const expectedInitial = [8, 4, 2, 1, 16, 24, 12, 6, 3];

        vi.unstubAllEnvs();
        const defaultSplit = splitLowerSwingDefinitions(stoneConfig, stoneFirst);
        expect(defaultSplit.first_run.filter(def => def.lower_swing_count !== undefined).map(def => def.lower_swing_count))
            .toEqual(expectedInitial);
        expect(defaultSplit.deferred_lower).toHaveLength(54);

        vi.stubEnv("CLOCK_SHORTEST_SWING_COUNTS_FIRST", "0");
        expect(splitLowerSwingDefinitions(stoneConfig, stoneFirst)).toEqual(defaultSplit);
    });
});
