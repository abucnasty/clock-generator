import { expect, it } from "vitest";
import { OpenRange } from "../../data-types";
import { windowsRoundedTo } from "./rounded-windows";
import { shiftRangesForCircuitLatency, windowMap, windowRecords } from "./windows";

it("retains fractional and empty windows until installation rounds them to the last tick", () => {
    const serialized = { "inserter:1": [{ start: 0.5, end: 4.25 }, { start: 12, end: 15 }], "drill:1": [] };
    const ranges = new Map([
        ["inserter:1", [OpenRange.from(0.5, 4.25), OpenRange.from(12, 15)]],
        ["drill:1", []],
    ]);
    expect(windowMap(serialized)).toEqual(ranges);
    expect(windowRecords(ranges)).toEqual(serialized);
    expect(windowsRoundedTo(serialized, 4)).toEqual({ "inserter:1": [{ start: 0, end: 3 }], "drill:1": [] });
});

it("splits circuit latency at the last whole tick or at the fractional boundary", () => {
    const ranges = [OpenRange.from(6.5, 9)];
    expect(shiftRangesForCircuitLatency(ranges, 10)).toEqual([{ start: 8.5, end: 9 }, { start: 0, end: 1 }]);
    expect(shiftRangesForCircuitLatency(ranges, 10.5)).toEqual([{ start: 8.5, end: 10.5 }, { start: 0, end: 0.5 }]);
    expect(shiftRangesForCircuitLatency([OpenRange.from(8.5, 9.5)], 10.5)).toEqual([{ start: 0, end: 1 }]);
});
