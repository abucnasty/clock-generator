import { afterEach, describe, it, expect, vi } from "vitest";
import { LOOP_WINDOW_CHECK_TICKS } from "./trial-long-run";
import { rankingWindowCount } from "../search";
import * as loopWindows from "../candidates/loop-windows";
import { anyFeederCarriesFuel } from "../candidates/loop-windows";
import { hasPlannedWindowsNotHands } from "../candidates/pitch-pickups";
import type { Inserter } from "../../entities";
import { ItemSet, itemRef } from "../../data/item-ref";
import { OpenRange } from "../../data-types";
import { quiet } from "../generate-blueprint-test-helpers";
import * as trialAsBuilt from "./trial-as-built";
import { trialWithLoopWindows, withReusedOutOfLoopPhases } from "./trial-windows";
import type { StockRecording } from "../wake-ups/machine-stock";
import type { Config } from "../../config";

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

            withReusedOutOfLoopPhases(() => {
                const base = fakeRun(true, 200);
                // First call runs the grid search and caches phase 8.
                const first = trialWithLoopWindows(config, new Map(), 48, base, 12, quiet);
                expect(first?.windows.get("inserter:5")?.[0]?.start_inclusive).toBe(8);
                expect(screen_starts).toEqual([0, 4, 8, 12]);

                // Second call reuses phase 8 via long-run only; in_loop discards on wakeups >= 150, so completion is skipped.
                screen_starts.length = 0;
                mode = "discard-in-loop";
                const discarded = trialWithLoopWindows(config, new Map(), 48, base, 12, quiet, undefined, false, true, {}, { fewer_wake_ups_than: 150 });
                expect(discarded).toBeNull();
                expect(screen_starts).toEqual([]);
                expect(completed).not.toHaveBeenCalled();

                // Third call: hinted_run (120) can beat 150 and in_loop fails, so completion runs; completion fails and falls back to phase 12.
                mode = "complete-fail";
                const fallback = trialWithLoopWindows(config, new Map(), 48, base, 12, quiet, undefined, false, true, {}, { fewer_wake_ups_than: 150 });
                expect(completed).toHaveBeenCalledTimes(1);
                expect(screen_starts).toEqual([0, 4, 8, 12]);
                expect(fallback?.windows.get("inserter:5")?.[0]?.start_inclusive).toBe(12);
                expect(verified).toHaveBeenCalled();
            });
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

            withReusedOutOfLoopPhases(() => {
                const first = trialWithLoopWindows(config, new Map(), 48, fakeRun(true, 200), 12, quiet);
                expect(first?.windows.get("inserter:5")?.[0]?.start_inclusive).toBe(8);
                primed = true;

                // Underlying run beats incumbent (120 < 150): must not defer-discard or call onDiscard.
                const result = trialWithLoopWindows(config, new Map([["inserter:1", [OpenRange.from(0, 2)]]]), 48,
                    fakeRun(true, 120), 12, quiet, undefined, false, true, {}, { fewer_wake_ups_than: 150, onDiscard });
                expect(result).toBeNull();
                expect(onDiscard).not.toHaveBeenCalled();

                // Even when underlying run cannot win (200 >= 150) and own is empty, completion runs and falls back without onDiscard.
                const result_no_own = trialWithLoopWindows(config, new Map([["inserter:1", [OpenRange.from(0, 2)]]]), 48,
                    fakeRun(true, 200), 12, quiet, undefined, false, true, {}, { fewer_wake_ups_than: 150, onDiscard });
                expect(result_no_own).toBeNull();
                expect(completed).toHaveBeenCalledTimes(1);
                expect(onDiscard).not.toHaveBeenCalled();
            });
        });
    });
});
