import { afterEach, describe, it, expect, vi } from "vitest";
import { LOOP_WINDOW_CHECK_TICKS } from "./trial-long-run";
import { rankingWindowCount } from "../search";
import * as loopWindows from "../candidates/loop-windows";
import { anyFeederCarriesFuel } from "../candidates/loop-windows";
import * as loopStock from "../candidates/loop-stock-bound";
import { hasPlannedWindowsNotHands } from "../candidates/pitch-pickups";
import type { Inserter } from "../../entities";
import { ItemSet, itemRef } from "../../data/item-ref";
import { OpenRange } from "../../data-types";
import { quiet } from "../generate-blueprint-test-helpers";
import * as trialAsBuilt from "./trial-as-built";
import * as trial from "./trial";
import { newOutOfLoopPhaseReuse, trialWithLoopWindows } from "./trial-windows";
import type { StockRecording } from "../wake-ups/machine-stock";
import { ConfigSchema, type Config } from "../../config";
import * as ghostWakeUps from "../wake-ups/wake-ups";
import * as ghostWindows from "../plan/ghost-windows";
import { generateClockForConfig } from "../generate/generate-clock";

// the rules of the windows of the inserters out of a loop (agricultural science, agricultural-science-loop-windows.generation.test.ts),
// as they are, with no build generated
describe("loop windows", () => {
    it("verifies the clock with the windows out of the loop over a longer run than the standard check: at least 72,000 ticks", () => {
        expect(LOOP_WINDOW_CHECK_TICKS).toBeGreaterThanOrEqual(72_000);
    });

    describe("the pieces of the rule for the inserters out of a loop", () => {
        const inserter = (id: number, source: string, sink: string, filtered: string[] = []) => ({
            entity_id: { id: `inserter:${id}` },
            source: { entity_id: { id: source, type: source.split(":")[0] } },
            sink: { entity_id: { id: sink, type: sink.split(":")[0] } },
            filtered_items: new ItemSet(filtered.map(name => itemRef(name))),
        }) as unknown as Inserter;

        it("counts the windows of the inserters out of a loop as they are without their windows when it ranks", () => {
            const windows = { "inserter:1": [{ start: 0, end: 1 }], "inserter:9": [1, 2, 3, 4, 5].map(it => ({ start: it, end: it })) } as never;
            expect(rankingWindowCount(6, windows, undefined)).toBe(6);
            expect(rankingWindowCount(6, windows, { inserter_ids: ["inserter:9"], window_count_without_loop_windows: 0 })).toBe(1);
            expect(rankingWindowCount(6, windows, { inserter_ids: ["inserter:9"], window_count_without_loop_windows: 2 })).toBe(3);
        });

        it("leaves every inserter out of the loop into a machine alone when any of them can carry its fuel", () => {
            const eggs = inserter(1, "machine:3", "machine:5", ["pentapod-egg"]);
            const nutrients = inserter(2, "machine:3", "machine:5", ["nutrients", "pentapod-egg"]);
            expect(anyFeederCarriesFuel([eggs], { name: "nutrients", quality: "normal" })).toBe(false);
            expect(anyFeederCarriesFuel([eggs, nutrients], { name: "nutrients", quality: "normal" })).toBe(true);
            expect(anyFeederCarriesFuel([nutrients], undefined)).toBe(false);
        });

        it("skips an inserter whose windows are the plan's only in a build with always-enabled inserters", () => {
            expect(hasPlannedWindowsNotHands(new Set(["inserter:9"]), "inserter:3")).toBe(true);
            expect(hasPlannedWindowsNotHands(new Set(["inserter:9"]), "inserter:9")).toBe(false);
            expect(hasPlannedWindowsNotHands(new Set(), "inserter:3")).toBe(false);
        });
    });

    describe("out-of-loop phase reuse and deferred hint starts", () => {
        afterEach(() => vi.restoreAllMocks());

        const fakeRun = (holds: boolean, wake_ups_per_minute: number, start_phases_checked = 12): trialAsBuilt.AsBuiltRun => ({
            result: {} as trialAsBuilt.AsBuiltRun["result"],
            check: {
                holds, actual_output_items: 100, start_phases_checked,
                wake_ups: { wake_ups_per_minute, ticks: 100, uncounted_per_minute: { "arm away": 0 }, true_starts_unknown: [], inserters: [] },
            },
            stock: { ticks: 100, inserters: [], machines: [] } as unknown as StockRecording,
        });

        it("reuses the placed phase, skips deferred hint starts when in_loop is discarded, and completes then falls back when the hint can win", () => {
            const config = { entities: [], setpoint: { item_name: "iron-plate", items_per_second: 1 } } as unknown as Config;
            const proposal = new Map([["inserter:5", { windows: [OpenRange.from(0, 3)], items: [itemRef("iron-plate")], phase_slot: 16 }]]);
            const own = new Map([["inserter:6", { windows: [OpenRange.from(4, 7)], items: [itemRef("iron-plate")], rule: "turns" as const }]]);
            vi.spyOn(loopWindows, "loopInserterWindows").mockReturnValue(proposal);
            vi.spyOn(loopWindows, "inLoopInserterWindows").mockReturnValue(own);

            const screen_starts: number[] = [];
            let mode: "initial" | "discard-in-loop" | "complete-fail" = "initial";
            const verified = vi.spyOn(trialAsBuilt, "verifiedCheck").mockImplementation((kind, _cfg, cand, _cycle, _log, _p, _r, _t, _pa, _pc, _sd, _sw, through) => {
                const start = cand.get("inserter:5")?.[0]?.start_inclusive ?? -1;
                if (kind === "screen") {
                    screen_starts.push(start);
                    // Only phase 8 passes during the initial search, and phase 12 passes on fallback.
                    const ok = mode === "complete-fail" ? start === 12 : start === 8;
                    return fakeRun(ok, 200);
                }
                const has_in_loop = cand.has("inserter:6");
                if (mode === "discard-in-loop") {
                    if (!has_in_loop) {
                        expect(through).toBe("long-run");
                        return fakeRun(true, 180, 1);
                    }
                    // LongRunDiscard returns true when wakeups >= fewer_wake_ups_than (150).
                    expect(typeof through).toBe("function");
                    if ((through as (w: number, r: trialAsBuilt.AsBuiltRun) => boolean)(160, fakeRun(true, 160, 1))) return null;
                    return fakeRun(true, 160);
                }
                if (mode === "complete-fail") {
                    if (!has_in_loop && through === "long-run") return fakeRun(true, 120, 1);
                    if (has_in_loop) return fakeRun(false, 200);
                    return fakeRun(start === 12, 110);
                }
                return fakeRun(!has_in_loop, 200);
            });
            const completed = vi.spyOn(trialAsBuilt, "completedAsBuiltCheck").mockImplementation(() => fakeRun(false, 120, 1));

            const phase_reuse = newOutOfLoopPhaseReuse();
            const base = fakeRun(true, 200);
            // First call runs the grid search and caches phase 8.
            const first = trialWithLoopWindows(config, new Map(), 48, base, 12, quiet, undefined, false, true, {},
                { out_of_loop_phase_reuse: phase_reuse });
            expect(first?.windows.get("inserter:5")?.[0]?.start_inclusive).toBe(8);
            expect(screen_starts).toEqual([0, 4, 8, 12]);

            // Second call reuses phase 8 via long-run only; in_loop discards on wakeups >= 150, so completion is skipped.
            screen_starts.length = 0;
            mode = "discard-in-loop";
            const discarded = trialWithLoopWindows(config, new Map(), 48, base, 12, quiet, undefined, false, true, {},
                { fewer_wake_ups_than: 150, out_of_loop_phase_reuse: phase_reuse });
            expect(discarded).toBeNull();
            expect(screen_starts).toEqual([]);
            expect(completed).not.toHaveBeenCalled();

            // Third call: hinted_run (120) can beat 150 and in_loop fails, so completion runs; completion fails and falls back to phase 12.
            mode = "complete-fail";
            const fallback = trialWithLoopWindows(config, new Map(), 48, base, 12, quiet, undefined, false, true, {},
                { fewer_wake_ups_than: 150, out_of_loop_phase_reuse: phase_reuse });
            expect(completed).toHaveBeenCalledTimes(1);
            expect(screen_starts).toEqual([0, 4, 8, 12]);
            expect(fallback?.windows.get("inserter:5")?.[0]?.start_inclusive).toBe(12);
            expect(verified).toHaveBeenCalled();
        });

        it("never discards a winning underlying run when a reused phase holds long-run at a worse cost but fails starts", () => {
            const config = { entities: [], setpoint: { item_name: "iron-plate", items_per_second: 1 } } as unknown as Config;
            const proposal = new Map([["inserter:5", { windows: [OpenRange.from(0, 3)], items: [itemRef("iron-plate")], phase_slot: 16 }]]);
            vi.spyOn(loopWindows, "loopInserterWindows").mockReturnValue(proposal);
            vi.spyOn(loopWindows, "inLoopInserterWindows").mockReturnValue(new Map());

            let primed = false;
            vi.spyOn(trialAsBuilt, "verifiedCheck").mockImplementation((kind, _cfg, cand, _c, _l, _p, _r, _t, _pa, _pc, _sd, _sw, through) => {
                const start = cand.get("inserter:5")?.[0]?.start_inclusive ?? -1;
                if (!primed) return fakeRun(start === 8, 200);
                // After priming: no placement passes full starts, though phase 8 would hold long-run at 180.
                if (kind === "loop" && through === "long-run" && start === 8) return fakeRun(true, 180, 1);
                return fakeRun(false, 180);
            });
            const completed = vi.spyOn(trialAsBuilt, "completedAsBuiltCheck").mockImplementation(() => fakeRun(false, 180, 1));
            const onDiscard = vi.fn();

            const phase_reuse = newOutOfLoopPhaseReuse();
            const first = trialWithLoopWindows(config, new Map(), 48, fakeRun(true, 200), 12, quiet, undefined, false, true, {},
                { out_of_loop_phase_reuse: phase_reuse });
            expect(first?.windows.get("inserter:5")?.[0]?.start_inclusive).toBe(8);
            primed = true;

            // Underlying run beats incumbent (120 < 150): must not defer-discard or call onDiscard.
            const result = trialWithLoopWindows(config, new Map([["inserter:1", [OpenRange.from(0, 2)]]]), 48,
                fakeRun(true, 120), 12, quiet, undefined, false, true, {},
                { fewer_wake_ups_than: 150, out_of_loop_phase_reuse: phase_reuse, onDiscard });
            expect(result).toBeNull();
            expect(onDiscard).not.toHaveBeenCalled();

            // Even when underlying run cannot win (200 >= 150) and own is empty, completion runs and falls back without onDiscard.
            const result_no_own = trialWithLoopWindows(config, new Map([["inserter:1", [OpenRange.from(0, 2)]]]), 48,
                fakeRun(true, 200), 12, quiet, undefined, false, true, {},
                { fewer_wake_ups_than: 150, out_of_loop_phase_reuse: phase_reuse, onDiscard });
            expect(result_no_own).toBeNull();
            expect(completed).toHaveBeenCalledTimes(1);
            expect(onDiscard).not.toHaveBeenCalled();
        });
    });

    describe("ghost-wakeup rounds out-of-loop phase reuse and final full search", () => {
        afterEach(() => vi.restoreAllMocks());

        const circuitBuild = () => ConfigSchema.parse({
            setpoint: { item: { name: "electronic-circuit", quality: "normal" }, items_per_second: 1, copies: 1 },
            machines: [{ id: 1, recipe: { name: "electronic-circuit", quality: "normal" as const }, crafting_speed: 1, productivity: 0, prototype: "assembling-machine-2" }],
            belts: [],
            chests: [
                { type: "infinity-chest", id: 1, item_filter: [{ item_name: { name: "iron-plate", quality: "normal" }, request_count: 100 }] },
                { type: "infinity-chest", id: 2, item_filter: [{ item_name: { name: "copper-cable", quality: "normal" }, request_count: 100 }] },
                { type: "infinity-chest", id: 3, item_filter: [], remove_unfiltered_items: true },
            ],
            inserters: [
                { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, prototype: "fast-inserter" },
                { id: 2, source: { type: "chest", id: 2 }, sink: { type: "machine", id: 1 }, prototype: "fast-inserter" },
                { id: 3, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 3 }, prototype: "fast-inserter" },
            ],
        });

        const fakeRun = (holds: boolean, wake_ups_per_minute: number, start_phases_checked = 12): trialAsBuilt.AsBuiltRun => ({
            result: {
                stability_check: { holds, actual_output_items: 100, expected_output_items: 100 },
                simulation_ticks: 100,
                inserter_states: [],
                machine_states: [],
                belt_states: [],
            } as unknown as trialAsBuilt.AsBuiltRun["result"],
            check: {
                holds, actual_output_items: 100, start_phases_checked,
                wake_ups: { wake_ups_per_minute, ticks: 100, uncounted_per_minute: { "arm away": 0 }, true_starts_unknown: [], inserters: [] },
            },
            stock: { ticks: 100, inserters: [], machines: [] } as unknown as StockRecording,
        });

        const setupGhostHarness = () => {
            const config = circuitBuild();
            const proposal = new Map([["inserter:3", { windows: [OpenRange.from(0, 3)], items: [itemRef("electronic-circuit")], phase_slot: 16 }]]);
            vi.spyOn(loopWindows, "machineLoopsOf").mockReturnValue([{ own: [], out: [] }]);
            vi.spyOn(loopWindows, "loopInserterWindows").mockReturnValue(proposal);
            vi.spyOn(loopStock, "loopStockShortOf").mockReturnValue(null);
            vi.spyOn(trial, "disturbanceTrialVerdictOf").mockReturnValue({ disturbance_trial: { survives: true } } as ReturnType<typeof trial.disturbanceTrialVerdictOf>);
            vi.spyOn(ghostWakeUps, "ghostWakeUpsOfStock").mockReturnValue([{ inserter_id: "inserter:1" }] as unknown as ReturnType<typeof ghostWakeUps.ghostWakeUpsOfStock>);
            let unshaped_i1_end = -1;
            let unshaped_i2_end = -1;
            vi.spyOn(ghostWindows, "windowsWithoutGhostWakeUps").mockImplementation(windows => {
                const i1 = windows.get("inserter:1")![0];
                const i2 = windows.get("inserter:2")![0];
                unshaped_i1_end = i1.end_inclusive;
                unshaped_i2_end = i2.end_inclusive;
                const shaped_i1 = OpenRange.from(i1.start_inclusive, Math.max(i1.start_inclusive, i1.end_inclusive - 1));
                const shaped_i2 = OpenRange.from(i2.start_inclusive, Math.max(i2.start_inclusive, i2.end_inclusive - 1));
                const next = new Map(Array.from(windows, ([id, ranges]) => [id, [...ranges]] as [string, OpenRange[]]));
                next.set("inserter:1", [shaped_i1]);
                next.set("inserter:2", [shaped_i2]);
                return {
                    windows: next,
                    shaped: [
                        { inserter_id: "inserter:1", window: i1, shaped: shaped_i1, ghost_wake_ups: 1 },
                        { inserter_id: "inserter:2", window: i2, shaped: shaped_i2, ghost_wake_ups: 1 },
                    ],
                };
            });
            const shapeOf = (cand: ReadonlyMap<string, readonly OpenRange[]>) => {
                const i1_shaped = unshaped_i1_end >= 0 && cand.get("inserter:1")?.[0]?.end_inclusive !== unshaped_i1_end;
                const i2_shaped = unshaped_i2_end >= 0 && cand.get("inserter:2")?.[0]?.end_inclusive !== unshaped_i2_end;
                if (!i1_shaped && !i2_shaped) return "primary" as const;
                if (i1_shaped && i2_shaped) return "both" as const;
                if (i1_shaped) return "i1" as const;
                return "i2" as const;
            };
            return { config, shapeOf };
        };

        it("delivers the 120 clock on kept ghost windows when 0/4/8 pass at 120 and 180", () => {
            const { config, shapeOf } = setupGhostHarness();
            vi.spyOn(loopWindows, "inLoopInserterWindows").mockReturnValue(new Map());

            const i1_screens: number[] = [];
            let i1_loop_calls = 0;
            vi.spyOn(trialAsBuilt, "verifiedCheck").mockImplementation((kind, _cfg, cand) => {
                const shape = shapeOf(cand);
                const phase = cand.get("inserter:3")?.[0]?.start_inclusive ?? -1;
                if (kind === "check") return fakeRun(true, 250);
                if (shape === "primary") {
                    return fakeRun(phase === 8, 200);
                }
                if (shape === "both") {
                    // Primes hint phase 8 inside withoutGhostWakeUps, but does not beat primary (210 >= 200).
                    return fakeRun(phase === 8, 210);
                }
                if (shape === "i1") {
                    if (kind === "screen") {
                        i1_screens.push(phase);
                        return fakeRun(phase === 0 || phase === 4 || phase === 8, 200);
                    }
                    i1_loop_calls++;
                    if (phase === 4) return fakeRun(true, 120);
                    if (phase === 8) return fakeRun(true, 180);
                    return fakeRun(false, 200);
                }
                return fakeRun(false, 250);
            });

            const result = generateClockForConfig(config, { verify_as_built: true, logger: quiet });
            // Round 1 reused phase 8 at 180 (< 200), then the final full search on kept i1 windows chose phase 4 at 120.
            expect(result.stability_check.as_built?.wake_ups?.wake_ups_per_minute).toBe(120);
            expect(result.clock_windows["inserter:3"]?.[0]?.start).toBe(4);
            expect(result.ghost_wakeup_windows?.map(it => it.inserter_id)).toEqual(["inserter:1"]);
            expect(i1_screens).toEqual([0, 4, 8]);
            expect(i1_loop_calls).toBe(2);
        });

        it("delivers the 120 clock on kept ghost windows when only phase 4 passes full starts at 120 while hinted phase 8 holds with in-loop at 160", () => {
            const { config, shapeOf } = setupGhostHarness();
            const own_in_loop = new Map([["inserter:2", { windows: [OpenRange.from(2, 5)], items: [itemRef("copper-cable")], rule: "turns" as const }]]);
            vi.spyOn(loopWindows, "inLoopInserterWindows").mockImplementation((_cfg, _ticks, base) =>
                shapeOf(base) === "i1" ? own_in_loop : new Map());

            const i1_screens: number[] = [];
            vi.spyOn(trialAsBuilt, "verifiedCheck").mockImplementation((kind, _cfg, cand, _c, _l, _p, _r, _t, _pa, _pc, _sd, _sw, through) => {
                const shape = shapeOf(cand);
                const phase = cand.get("inserter:3")?.[0]?.start_inclusive ?? -1;
                const is_in_loop = cand.get("inserter:2")?.[0]?.start_inclusive === 2 && cand.get("inserter:2")?.[0]?.end_inclusive === 5;
                if (kind === "check" && typeof through !== "function") return fakeRun(true, 250);
                if (shape === "primary") return fakeRun(phase === 8, 200);
                if (shape === "both") return fakeRun(phase === 8, 210);
                if (shape === "i1") {
                    if (kind === "screen") {
                        // Margin checks on in_loop shift inserter:2 by +-1; allow margin moves so phase 8 with in_loop is kept in Round 1.
                        const i2 = cand.get("inserter:2")?.[0];
                        if (i2 && (i2.start_inclusive === 1 || i2.start_inclusive === 3)) return fakeRun(true, 160);
                        i1_screens.push(phase);
                        return fakeRun(phase === 4, 120);
                    }
                    if (phase === 8) {
                        // Hinted phase 8 holds long-run and with in_loop passes at 160 (< 200), but fails full starts without in_loop.
                        if (is_in_loop) return fakeRun(true, 160);
                        if (through === "long-run") return fakeRun(true, 180, 1);
                        return fakeRun(false, 180);
                    }
                    if (phase === 4) return fakeRun(!is_in_loop, 120);
                }
                return fakeRun(false, 250);
            });

            const result = generateClockForConfig(config, { verify_as_built: true, logger: quiet });
            // Round 1 kept i1 via hinted phase 8 + in_loop at 160, then the final full search found phase 4 at 120.
            expect(result.stability_check.as_built?.wake_ups?.wake_ups_per_minute).toBe(120);
            expect(result.clock_windows["inserter:3"]?.[0]?.start).toBe(4);
            expect(result.ghost_wakeup_windows?.map(it => it.inserter_id)).toEqual(["inserter:1"]);
            expect(i1_screens).toEqual([0, 4, 8, 12]);
        });

        it("prefers the full-search clock on a wake-up tie, judges recovery on that winner, and names the final search in progress", () => {
            const { config, shapeOf } = setupGhostHarness();
            vi.spyOn(loopWindows, "inLoopInserterWindows").mockReturnValue(new Map());
            const judged_phases: number[] = [];
            vi.spyOn(trial, "disturbanceTrialVerdictOf").mockImplementation((_cfg, res) => {
                judged_phases.push(res.clock_windows["inserter:3"]?.[0]?.start ?? -1);
                return { disturbance_trial: { survives: true } } as ReturnType<typeof trial.disturbanceTrialVerdictOf>;
            });

            const progress: string[] = [];
            const i1_screens: number[] = [];
            vi.spyOn(trialAsBuilt, "verifiedCheck").mockImplementation((kind, _cfg, cand, _c, _l, _p, report) => {
                report?.(1, 12);
                const shape = shapeOf(cand);
                const phase = cand.get("inserter:3")?.[0]?.start_inclusive ?? -1;
                if (kind === "check") return fakeRun(true, shape === "i1" ? 190 : 250);
                if (shape === "primary") return fakeRun(phase === 8, 200);
                if (shape === "both") return fakeRun(phase === 8, 210);
                if (shape === "i1") {
                    if (kind === "screen") {
                        i1_screens.push(phase);
                        return fakeRun(phase === 0 || phase === 4 || phase === 8, 200);
                    }
                    // Exact tie: reused phase 8 and full-search middle phase 4 both cost 150 wakeups/min.
                    if (phase === 4 || phase === 8) return fakeRun(true, 150);
                }
                return fakeRun(false, 250);
            });

            const result = generateClockForConfig(config, {
                verify_as_built: true,
                logger: quiet,
                onProgressDetail: detail => progress.push(detail),
            });
            expect(result.stability_check.as_built?.wake_ups?.wake_ups_per_minute).toBe(150);
            expect(result.clock_windows["inserter:3"]?.[0]?.start).toBe(4);
            expect(i1_screens).toEqual([0, 4, 8]);
            // Recovery is judged on the winning full-search clock (phase 4), not the tied reused clock (phase 8).
            expect(judged_phases).toEqual([4]);
            expect(progress.some(line => line.startsWith("Ghost final placement:"))).toBe(true);
        });

        it("never takes a reused phase hint for primary or withHandRoomInside", () => {
            const belt_build = ConfigSchema.parse({
                setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 0.5, copies: 1 },
                machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: "normal" as const }, crafting_speed: 1, productivity: 0, prototype: "assembling-machine-2" }],
                belts: [
                    { id: 1, type: "transport-belt", lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 1, lane_end: { kind: "infinite" } }, { ingredient: null, stack_size: 1 }] },
                ],
                chests: [
                    { type: "infinity-chest", id: 2, item_filter: [], remove_unfiltered_items: true },
                ],
                inserters: [
                    { id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, prototype: "fast-inserter", stack_size: 2 },
                    { id: 3, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 }, prototype: "fast-inserter" },
                ],
            });
            const proposal = new Map([["inserter:3", { windows: [OpenRange.from(0, 3)], items: [itemRef("iron-gear-wheel")], phase_slot: 16 }]]);
            vi.spyOn(loopWindows, "machineLoopsOf").mockReturnValue([{ own: [], out: [] }]);
            vi.spyOn(loopWindows, "loopInserterWindows").mockReturnValue(proposal);
            vi.spyOn(loopWindows, "inLoopInserterWindows").mockReturnValue(new Map());
            vi.spyOn(trial, "disturbanceTrialVerdictOf").mockReturnValue({ disturbance_trial: { survives: true } } as ReturnType<typeof trial.disturbanceTrialVerdictOf>);
            vi.spyOn(ghostWakeUps, "ghostWakeUpsOfStock").mockReturnValue([]);

            let stage = 0;
            const stage_screens: number[][] = [];
            vi.spyOn(trialAsBuilt, "verifiedCheck").mockImplementation((kind, _cfg, cand) => {
                const phase = cand.get("inserter:3")?.[0]?.start_inclusive ?? -1;
                if (kind === "check") {
                    stage++;
                    stage_screens.push([]);
                    return fakeRun(true, 250);
                }
                if (kind === "screen") {
                    stage_screens[stage - 1].push(phase);
                    // Stage 1 (primary) picks phase 8; stage 2 (withHandRoomInside) and the next generation's primary pass at 0/4/8.
                    return fakeRun(stage === 1 ? phase === 8 : (phase === 0 || phase === 4 || phase === 8), 200);
                }
                if (stage === 1) return fakeRun(phase === 8, 200);
                if (phase === 4) return fakeRun(true, 120);
                if (phase === 8) return fakeRun(true, 180);
                return fakeRun(false, 200);
            });

            // Inside one generation: planned picks 8, and both arithmeticBesidePlanned and withHandRoomInside still run full searches (0/4/8 -> 4 at 120).
            const first = generateClockForConfig(belt_build, { verify_as_built: true, lane_hand_room: "always", logger: quiet });
            expect(first.stability_check.as_built?.wake_ups?.wake_ups_per_minute).toBe(120);
            expect(first.clock_windows["inserter:3"]?.[0]?.start).toBe(4);
            expect(stage_screens).toEqual([[0, 4, 8, 12], [0, 4, 8], [0, 4, 8]]);

            // A subsequent generation's primary also runs full search, never taking a hint from an earlier generation.
            stage = 1;
            stage_screens.length = 0;
            stage_screens.push([]);
            const second = generateClockForConfig(belt_build, { verify_as_built: true, lane_hand_room: "never", logger: quiet });
            expect(second.stability_check.as_built?.wake_ups?.wake_ups_per_minute).toBe(120);
            expect(second.clock_windows["inserter:3"]?.[0]?.start).toBe(4);
            expect(stage_screens[1]).toEqual([0, 4, 8]);
        });

        it.each([
            { label: "nested from logger on tie (150 vs 150)", trigger: "logger" as const, cost_4: 150, cost_8: 150 },
            { label: "nested from onProgressDetail on cost difference (120 vs 180)", trigger: "progress" as const, cost_4: 120, cost_8: 180 },
        ])("isolates phase reuse across a nested generation called from a callback: $label", ({ trigger, cost_4, cost_8 }) => {
            const { config, shapeOf } = setupGhostHarness();
            vi.spyOn(loopWindows, "inLoopInserterWindows").mockReturnValue(new Map());

            const screens_by_depth: number[][] = [[], []];
            let depth = 0;
            vi.spyOn(trialAsBuilt, "verifiedCheck").mockImplementation((kind, _cfg, cand, _c, _l, _p, report) => {
                report?.(1, 12);
                const shape = shapeOf(cand);
                const phase = cand.get("inserter:3")?.[0]?.start_inclusive ?? -1;
                if (kind === "check") return fakeRun(true, shape === "i1" ? 190 : 250);
                if (shape === "primary") return fakeRun(phase === 8, 200);
                if (shape === "both") return fakeRun(phase === 8, 210);
                if (shape === "i1") {
                    if (kind === "screen") {
                        screens_by_depth[depth].push(phase);
                        return fakeRun(phase === 0 || phase === 4 || phase === 8, 200);
                    }
                    if (phase === 4) return fakeRun(true, cost_4);
                    if (phase === 8) return fakeRun(true, cost_8);
                }
                return fakeRun(false, 250);
            });

            let nested: ReturnType<typeof generateClockForConfig> | undefined;
            const runNestedOnce = () => {
                if (nested !== undefined) return;
                depth = 1;
                try {
                    nested = generateClockForConfig(config, { verify_as_built: true, logger: quiet });
                } finally {
                    depth = 0;
                }
            };
            const outer_logger = {
                ...quiet,
                log(msg: string) {
                    if (trigger === "logger" && msg.includes("not used")) runNestedOnce();
                },
            };
            const outer = generateClockForConfig(config, {
                verify_as_built: true,
                logger: outer_logger,
                onProgressDetail: detail => {
                    if (trigger === "progress" && detail.startsWith("Ghost round 2")) runNestedOnce();
                },
            });

            expect(nested).toBeDefined();
            // Both outer and nested generations run their final full placement search on i1 and pick phase 4 at cost_4.
            expect(nested!.stability_check.as_built?.wake_ups?.wake_ups_per_minute).toBe(cost_4);
            expect(nested!.clock_windows["inserter:3"]?.[0]?.start).toBe(4);
            expect(screens_by_depth[1]).toEqual([0, 4, 8]);
            expect(outer.stability_check.as_built?.wake_ups?.wake_ups_per_minute).toBe(cost_4);
            expect(outer.clock_windows["inserter:3"]?.[0]?.start).toBe(4);
            expect(screens_by_depth[0]).toEqual([0, 4, 8]);
        });
    });
});
