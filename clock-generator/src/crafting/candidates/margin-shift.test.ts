import { describe, expect, it, vi } from "vitest";
import { OpenRange } from "../../data-types";
import { rotateRanges } from "../clock/clock";
import { equalWindowGroups, marginMoves, shiftedWindows, windowGroupKey } from "./margin-shift";

describe("marginMoves", () => {
    it("groups equal windows by text key in order of first appearance", () => {
        const windows = new Map<string, OpenRange[]>([
            ["a", [OpenRange.from(0, 2)]],
            ["b", [OpenRange.from(5, 7)]],
            ["c", [OpenRange.from(0, 2)]],
            ["d", [OpenRange.from(5, 7), OpenRange.from(9, 10)]],
            ["e", [OpenRange.from(5, 7)]],
        ]);
        const groups = equalWindowGroups(windows);
        expect([...groups.entries()]).toEqual([
            ["0-2", ["a", "c"]],
            ["5-7", ["b", "e"]],
            ["5-7,9-10", ["d"]],
        ]);
        expect(windowGroupKey(windows.get("d")!)).toBe("5-7,9-10");
    });

    it("yields -1 then +1 per group lazily, keeping other windows untouched", () => {
        const windows = new Map<string, OpenRange[]>([
            ["a", [OpenRange.from(2, 4)]],
            ["b", [OpenRange.from(6, 8)]],
            ["c", [OpenRange.from(2, 4)]],
        ]);
        const groups = equalWindowGroups(windows);
        const shift = vi.fn((ranges: OpenRange[], ticks: number) => shiftedWindows(ranges, ticks, 10));
        const iterator = marginMoves(windows, groups.values(), shift);

        const first = iterator.next();
        expect(first.done).toBe(false);
        expect(first.value!.ids).toEqual(["a", "c"]);
        expect(first.value!.shift_ticks).toBe(-1);
        expect(first.value!.windows.get("a")).toEqual([OpenRange.from(1, 3)]);
        expect(first.value!.windows.get("c")).toEqual([OpenRange.from(1, 3)]);
        expect(first.value!.windows.get("b")).toBe(windows.get("b"));
        expect(shift).toHaveBeenCalledTimes(2);

        const second = iterator.next();
        expect(second.value!.ids).toEqual(["a", "c"]);
        expect(second.value!.shift_ticks).toBe(1);
        expect(second.value!.windows.get("a")).toEqual([OpenRange.from(3, 5)]);
        expect(shift).toHaveBeenCalledTimes(4);

        const third = iterator.next();
        expect(third.value!.ids).toEqual(["b"]);
        expect(third.value!.shift_ticks).toBe(-1);
        expect(third.value!.windows.get("b")).toEqual([OpenRange.from(5, 7)]);
        expect(third.value!.windows.get("a")).toBe(windows.get("a"));
        expect(shift).toHaveBeenCalledTimes(5);

        const fourth = iterator.next();
        expect(fourth.value!.ids).toEqual(["b"]);
        expect(fourth.value!.shift_ticks).toBe(1);
        expect(fourth.value!.windows.get("b")).toEqual([OpenRange.from(7, 9)]);
        expect(shift).toHaveBeenCalledTimes(6);

        expect(iterator.next().done).toBe(true);
    });

    it("keeps always-on windows when callers include them and preserves caller grouping", () => {
        const windows = new Map<string, OpenRange[]>([
            ["always", [OpenRange.from(0, 9)]],
            ["short", [OpenRange.from(0, 2)]],
        ]);
        const moves = [...marginMoves(windows, equalWindowGroups(windows).values(), (ranges, ticks) => shiftedWindows(ranges, ticks, 10))];
        expect(moves.map(move => [move.ids, move.shift_ticks])).toEqual([
            [["always"], -1],
            [["always"], 1],
            [["short"], -1],
            [["short"], 1],
        ]);
        expect(moves[0].windows.get("always")).toEqual([OpenRange.from(0, 9)]);
        expect(moves[1].windows.get("always")).toEqual([OpenRange.from(0, 9)]);

        const subset = equalWindowGroups(windows, ["short"]);
        const subset_moves = [...marginMoves(windows, subset.values(), (ranges, ticks) => shiftedWindows(ranges, ticks, 10))];
        expect(subset_moves.map(move => [move.ids, move.shift_ticks])).toEqual([
            [["short"], -1],
            [["short"], 1],
        ]);
    });

    it("wraps windows across the cycle end and supports a caller shift on fractional periods", () => {
        const windows = new Map<string, OpenRange[]>([
            ["wrap", [OpenRange.from(9, 10)]],
            ["edge", [OpenRange.from(0, 2.1)]],
        ]);
        const span = 10;
        const moves = [...marginMoves(windows, [["wrap"]], (ranges, ticks) => shiftedWindows(ranges, ticks, 11))];
        expect(moves[0].windows.get("wrap")).toEqual([OpenRange.from(8, 9)]);
        expect(moves[1].windows.get("wrap")).toEqual([OpenRange.from(0, 0), OpenRange.from(10, 10)]);

        const loopShift = (ranges: OpenRange[], ticks: number) => OpenRange.reduceRanges(ranges.flatMap(range => {
            const first = ((range.start_inclusive + ticks) % span + span) % span;
            const last = first + range.end_inclusive - range.start_inclusive;
            return last < span ? [OpenRange.from(first, last)] : [OpenRange.from(first, span - 1), OpenRange.from(0, last - span)];
        }));
        const frac_moves = [...marginMoves(windows, [["edge"]], loopShift)];
        expect(frac_moves[1].windows.get("edge")).toEqual([OpenRange.from(1, 3.1)]);

        const frac_period_moves = [...marginMoves(windows, [["wrap"]], (ranges, ticks) => OpenRange.reduceRanges(rotateRanges(ranges, 10.5 + ticks, 10.5)))];
        expect(frac_period_moves[1].windows.get("wrap")).toEqual([OpenRange.from(0, 0.5), OpenRange.from(10, 10.5)]);
    });
});
