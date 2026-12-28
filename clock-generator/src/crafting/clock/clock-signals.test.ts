import { describe, expect, test } from "vitest";
import { FactorioBlueprint } from "../../blueprints/blueprint";
import { signalsPerMinuteOf } from "./clock-signals";
import type { InserterCounters } from "../wake-ups/inserter-counters";

// Signals a minute are the activation signals of the window deciders: one a window opening, shared by the inserters of a decider.
const decider = (tags?: { inserters?: number[]; drills?: number[] }) => ({ name: "decider-combinator", ...(tags && { tags: { clock_generator: tags } }) });
const blueprint = (...entities: object[]) => ({ entities }) as unknown as FactorioBlueprint;
const counters = (switch_ons: Record<number, number>) => ({
    inserters: Object.entries(switch_ons).map(([number, switch_ons_per_minute]) => ({ inserter_id: `inserter:${number}`, switch_ons_per_minute })),
}) as unknown as InserterCounters;
const no_windows = { clock_windows: {} };

describe("signalsPerMinuteOf", () => {
    test("is null where there is no long run to count on", () => {
        expect(signalsPerMinuteOf(undefined, blueprint(decider({ inserters: [1] })), 100, no_windows)).toBeNull();
    });

    test("counts a decider once, however many inserters it switches", () => {
        // inserters 1 and 2 share a decider; inserter 3 has one of its own
        const made = blueprint(decider({ inserters: [1, 2] }), decider({ inserters: [3] }), decider());
        expect(signalsPerMinuteOf(counters({ 1: 20, 2: 20, 3: 5 }), made, 100, no_windows)).toBe(25);
    });

    test("counts the most of a decider's inserters when one found itself enabled at an opening", () => {
        expect(signalsPerMinuteOf(counters({ 1: 20, 2: 18 }), blueprint(decider({ inserters: [1, 2] })), 100, no_windows)).toBe(20);
    });

    test("counts a decider of drills by the windows of its drills in a period, over the period", () => {
        const windows = [{ start: 10, end: 19 }, { start: 130, end: 139 }, { start: 250, end: 259 }];
        // 3 windows in a window cycle of 360 ticks: 30 a minute of 3,600 ticks
        expect(signalsPerMinuteOf(counters({ 1: 10 }), blueprint(decider({ inserters: [1] }), decider({ drills: [4, 5] })), 360,
            { clock_windows: { "drill:4": windows, "drill:5": windows } })).toBe(40);
    });

    test("counts the openings of a drill as the clock sees them: one over the end of the period once, none where it is always enabled, and in a fractional period those a tick meets", () => {
        const clock_windows = {
            "drill:1": [{ start: 0, end: 4 }, { start: 50, end: 59 }, { start: 340, end: 359 }],
            "drill:2": [{ start: 0, end: 359 }],
        };
        // drill 1 opens at 50 and at 340 in a period of 360 ticks: 20 a minute
        const made = blueprint(decider({ inserters: [1] }), decider({ drills: [1] }), decider({ drills: [2] }));
        expect(signalsPerMinuteOf(counters({ 1: 10 }), made, 360, { clock_windows })).toBe(30);
        // in a period of 10.5 ticks a tick meets position 0 in every second period: once in 21 ticks
        expect(signalsPerMinuteOf(counters({}), blueprint(decider({ drills: [1] })), 10.5, { clock_windows: { "drill:1": [{ start: 0, end: 0 }] } })).toBeCloseTo(3600 / 21);
    });

    test("is 0 for a clock with no window decider", () => {
        expect(signalsPerMinuteOf(counters({ 1: 0 }), blueprint(decider()), 100, no_windows)).toBe(0);
    });
});
