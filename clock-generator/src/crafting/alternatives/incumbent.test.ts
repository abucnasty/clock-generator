import { describe, expect, it } from "vitest";
import type { OutputSwingPass } from "../generate/output-swing-pass";
import { beatenBy, clockToBeat, noteBeaten, withClockToBeat } from "./incumbent";

const clock = { id: "best", label: "Best", wake_ups_per_minute: 100 };

describe("the clock to beat", () => {
    it("is the stable clock on offer, except in a pass at an output wait or where every clock is checked", () => {
        expect(clockToBeat(clock, {}, undefined)).toBe(clock);
        expect(clockToBeat(undefined, {}, undefined)).toBeUndefined();
        expect(clockToBeat(clock, { check_every_clock: true }, undefined)).toBeUndefined();
        expect(clockToBeat(clock, {}, {} as OutputSwingPass)).toBeUndefined();
    });

    it("beats a clock with more wake-ups, and none with fewer", () => {
        withClockToBeat(clock, () => {
            expect(beatenBy(100.001)).toBe(clock);
            expect(beatenBy(99)).toBeUndefined();
        });
    });

    it("does not beat a tie, which is compared to a thousandth", () => {
        withClockToBeat(clock, () => {
            expect(beatenBy(100)).toBeUndefined();
            expect(beatenBy(100.0004)).toBeUndefined();
        });
    });

    it("does not beat a clock whose wake-ups were not counted", () => {
        withClockToBeat(clock, () => {
            expect(beatenBy(undefined)).toBeUndefined();
            expect(beatenBy(Infinity)).toBeUndefined();
            expect(beatenBy(NaN)).toBeUndefined();
        });
    });

    it("beats nothing where there is none, also inside work that has one", () => {
        expect(beatenBy(1000)).toBeUndefined();
        withClockToBeat(clock, () => {
            withClockToBeat(undefined, () => { expect(beatenBy(1000)).toBeUndefined(); });
            expect(beatenBy(1000)).toBe(clock);
        });
        expect(() => withClockToBeat(clock, () => { throw Error("stop"); })).toThrow("stop");
        expect(beatenBy(1000)).toBeUndefined();
    });

    it("gives the fewest wake-ups of the clocks dropped", () => {
        const dropped = withClockToBeat(clock, () => {
            noteBeaten(300);
            noteBeaten(200);
            withClockToBeat(undefined, () => { noteBeaten(1); });
            return "made";
        });
        expect(dropped).toEqual({ value: "made", beaten: 200 });
        expect(withClockToBeat(clock, () => "made")).toEqual({ value: "made" });
    });
});
