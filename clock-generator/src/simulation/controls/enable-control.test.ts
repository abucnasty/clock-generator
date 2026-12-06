import { describe, expect, it } from "vitest";
import { Duration, OpenRange } from "../../data-types";
import { TickProvider } from "../current-tick-provider";
import { shiftRangesForCircuitLatency } from "../../crafting/clock";
import { EnableControl } from "../../common/clock-position";

describe("a clock of the game", () => {
    it("enables by its windows", () => {
        const tick_provider = TickProvider.mutable(0);
        const clock = EnableControl.clocked({
            windowCycleDuration: Duration.ofTicks(10), enabledRanges: [OpenRange.from(2, 4)], tickProvider: tick_provider, is_game_clock: true,
        });
        const enabled = Array.from({ length: 10 }, (_, tick) => { tick_provider.setCurrentTick(tick); return clock.isEnabled(); });
        expect(enabled).toEqual([false, false, true, true, true, false, false, false, false, false]);
    });

    it("keeps its count when a recording starts where it runs through the steps of a run (new dispatch)", () => {
        const tick = TickProvider.mutable(100);
        const clock = EnableControl.clocked({ windowCycleDuration: Duration.ofTicks(192),
            enabledRanges: [OpenRange.from(126, 133)], tickProvider: tick, is_game_clock: true, runs_through_steps: true });
        clock.reset(true);
        tick.setCurrentTick(100 + 1280);
        expect(clock.isEnabled()).toBe(true);
        clock.reset(false);
        expect(clock.isEnabled()).toBe(true);
        tick.setCurrentTick(100 + 1280 + 6);
        expect(clock.isEnabled()).toBe(false);
        clock.reset(true);
        expect(clock.isEnabled()).toBe(false);
    });

    it("starts its count again when a recording starts where it does not run through the steps (configured order)", () => {
        const tick = TickProvider.mutable(100);
        const clock = EnableControl.clocked({ windowCycleDuration: Duration.ofTicks(192),
            enabledRanges: [OpenRange.from(126, 133)], tickProvider: tick, is_game_clock: true });
        clock.reset(true);
        tick.setCurrentTick(100 + 1280);
        expect(clock.isEnabled()).toBe(true);
        clock.reset(false);
        expect(clock.isEnabled()).toBe(false);
    });

    it("answers a window with fractional bounds at its whole ticks, however it was asked before", () => {
        // a planner clock's window can start and end between ticks; the exported decider is open for 4..10 (`wholeBounds`)
        const window = OpenRange.from(3.5, 10.2);
        const fresh = () => {
            const tick = TickProvider.mutable(0);
            const clock = EnableControl.clocked({ windowCycleDuration: Duration.ofTicks(20), enabledRanges: [window], tickProvider: tick });
            return (at: number) => { tick.setCurrentTick(at); return clock.isEnabled(); };
        };
        const open = (at: number) => at % 20 >= 4 && at % 20 <= 10;
        const in_order = fresh();
        const ticks = Array.from({ length: 60 }, (_, at) => at);
        expect(ticks.map(at => in_order(at))).toEqual(ticks.map(open));
        for (const at of [11, 31, 51]) {
            expect(fresh()(at)).toBe(false);
        }
    });

    it("restarts a planning schedule for a new step", () => {
        const tick = TickProvider.mutable(100);
        const clock = EnableControl.clocked({ windowCycleDuration: Duration.ofTicks(192),
            enabledRanges: [OpenRange.from(126, 133)], tickProvider: tick });
        clock.reset(true);
        tick.setCurrentTick(100 + 1280);
        expect(clock.isEnabled()).toBe(true);
        clock.reset(false);
        expect(clock.isEnabled()).toBe(false);
    });
});

describe("a clock of a period of part ticks", () => {
    // 640/3 ticks, as the metallurgic science pack's derived subtick clock: the one-tick window [212, 212], moved by the
    // 2 ticks of circuit latency, wraps to [2/3, 2/3] (0.666...6572 in floats), which tick 214 + 640 k meets in the game
    const window_cycle_ticks = 640 / 3;
    const windows = shiftRangesForCircuitLatency([OpenRange.from(212, 212)], window_cycle_ticks)
        .map(range => OpenRange.from(range.start, range.end));
    const enabledTicks = (exact_subtick_positions: boolean, ticks: number): number[] => {
        const tick_provider = TickProvider.mutable(0);
        const clock = EnableControl.clocked({
            windowCycleDuration: Duration.ofTicks(window_cycle_ticks), enabledRanges: windows, tickProvider: tick_provider, is_game_clock: true,
            exact_subtick_positions,
        });
        const enabled: number[] = [];
        for (let tick = 0; tick < ticks; tick++) {
            tick_provider.setCurrentTick(tick);
            if (clock.isEnabled()) {
                enabled.push(tick);
            }
        }
        return enabled;
    };

    it("is met once every 640 ticks, period after period, in whole 1/3 ticks", () => {
        expect(enabledTicks(true, 64_000)).toEqual(Array.from({ length: 100 }, (_, k) => 214 + 640 * k));
    });

    it("is met in the first period only when worked out in floats", () => {
        expect(enabledTicks(false, 64_000)).toEqual([214]);
    });

    it("answers whole-tick windows as the float clock does", () => {
        const whole = [OpenRange.from(0, 7), OpenRange.from(16, 23), OpenRange.from(200, window_cycle_ticks)];
        const answers = (exact_subtick_positions: boolean) => {
            const tick_provider = TickProvider.mutable(0);
            const clock = EnableControl.clocked({
                windowCycleDuration: Duration.ofTicks(window_cycle_ticks), enabledRanges: whole, tickProvider: tick_provider, exact_subtick_positions,
            });
            return Array.from({ length: 6400 }, (_, tick) => { tick_provider.setCurrentTick(tick); return clock.isEnabled(); });
        };
        expect(answers(true)).toEqual(answers(false));
    });
});
