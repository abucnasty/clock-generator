import { describe, test, expect } from "vitest"
import { OpenRange } from "./open-range";

describe("OpenRange", () => {
    test("creates range from start and end", () => {
        const range = OpenRange.from(5, 10);
        expect(range.start_inclusive).toBe(5);
        expect(range.end_inclusive).toBe(10);
    })

    test("creates range from start and duration", () => {
        const range = OpenRange.fromStartAndDuration(5, 6);
        expect(range.start_inclusive).toBe(5);
        expect(range.end_inclusive).toBe(10);
    })

    describe("::isValidInSpan", () => {
        test.each([
            { start: 0, end: 0, span: 1, expected: true },
            { start: 0, end: 9, span: 10, expected: true },
            { start: 3, end: 7, span: 10, expected: true },
            { start: 0, end: 9, span: 9.5, expected: true },
            { start: -1, end: 2, span: 10, expected: false },
            { start: 0, end: 10, span: 10, expected: false },
            { start: 5, end: 4, span: 10, expected: false },
            { start: 0.5, end: 2, span: 10, expected: false },
            { start: 0, end: 2.5, span: 10, expected: false },
            { start: 0, end: 0, span: 0, expected: false },
            { start: NaN, end: 2, span: 10, expected: false },
            { start: 0, end: 2, span: NaN, expected: false },
        ])("returns $expected for [$start, $end] in span $span", ({ start, end, span, expected }) => {
            expect(OpenRange.isValidInSpan(start, end, span)).toBe(expected);
        });
    });

    describe("::coversWholeSpan", () => {
        test.each([
            { ranges: [[0, 9]], span: 10, expected: true },
            { ranges: [[5, 9], [0, 4]], span: 10, expected: true },
            { ranges: [[0, 6], [4, 9]], span: 10, expected: true },
            { ranges: [], span: 10, expected: false },
            { ranges: [[1, 9]], span: 10, expected: false },
            { ranges: [[0, 8]], span: 10, expected: false },
            { ranges: [[0, 3], [5, 9]], span: 10, expected: false },
            { ranges: [[0, 10]], span: 10, expected: false },
            { ranges: [[-1, 9]], span: 10, expected: false },
        ])("returns $expected for $ranges over span $span", ({ ranges, span, expected }) => {
            expect(OpenRange.coversWholeSpan(ranges.map(([start, end]) => OpenRange.from(start, end)), span)).toBe(expected);
        });
    });

    describe("::wrappedFromStartAndDuration", () => {
        test.each([
            { start: -2, ticks: 4, span: 10, expected: [[8, 9], [0, 1]] },
            { start: 0, ticks: 1, span: 10, expected: [[0, 0]] },
            { start: 0, ticks: 0, span: 10, expected: [[0, -1]] },
            { start: 0, ticks: 10, span: 10, expected: [[0, 9]] },
            { start: 8, ticks: 10, span: 10, expected: [[8, 9], [0, 7]] },
            { start: 8, ticks: 25, span: 10, expected: [[8, 9], [0, 22]] },
            { start: 10, ticks: 2, span: 10, expected: [[0, 1]] },
            { start: 23, ticks: 3, span: 10, expected: [[3, 5]] },
            { start: 3, ticks: -2, span: 10, expected: [[3, 0]] },
            { start: 8, ticks: 4, span: 10.5, expected: [[8, 9.5], [0, 0.5]] },
            { start: -2, ticks: 4, span: 10.5, expected: [[8.5, 9.5], [0, 1]] },
            { start: 0, ticks: 1, span: 0, expected: [[NaN, -1], [0, NaN]] },
            { start: 0, ticks: 1, span: NaN, expected: [[NaN, NaN], [0, NaN]] },
            { start: Infinity, ticks: 1, span: 10, expected: [[NaN, 9], [0, NaN]] },
            { start: 0, ticks: 1, span: Infinity, expected: [[NaN, Infinity], [0, NaN]] },
        ])("preserves endpoints and order for $start, $ticks, $span", ({ start, ticks, span, expected }) => {
            const ranges = OpenRange.wrappedFromStartAndDuration(start, ticks, span);
            expect(ranges.map(range => [range.start_inclusive, range.end_inclusive])).toEqual(expected);
        });

        test.each([-0, -10])("normalizes start %s to positive zero", start => {
            const [range] = OpenRange.wrappedFromStartAndDuration(start, 1, 10);
            expect(Object.is(range.start_inclusive, 0)).toBe(true);
            expect(Object.is(range.end_inclusive, 0)).toBe(true);
        });
    });

    test("calculates duration", () => {
        const range = OpenRange.from(3, 8);
        const duration = range.duration();
        expect(duration.ticks).toBe(5);
    })

    test("checks if value is contained in range", () => {
        const range = OpenRange.from(10, 20);
        expect(range.contains(10)).toBe(true);
        expect(range.contains(15)).toBe(true);
        expect(range.contains(20)).toBe(true);
        expect(range.contains(9)).toBe(false);
        expect(range.contains(21)).toBe(false);
    })

    describe("::reduceRanges", () => {

        test("reduces overlapping ranges", () => {
            const ranges = [
                OpenRange.from(1, 5),
                OpenRange.from(4, 10),
            ];
            const result = OpenRange.reduceRanges(ranges);
            expect(result.length).toBe(1);
            const first_result = result[0];
            expect(first_result.start_inclusive).toBe(1);
            expect(first_result.end_inclusive).toBe(10);
        })

        test("reduces contiguous ranges", () => {
            const ranges = [
                OpenRange.from(1, 5),
                OpenRange.from(5, 10),
            ];
            const result = OpenRange.reduceRanges(ranges);
            expect(result.length).toBe(1);
            const first_result = result[0];
            expect(first_result.start_inclusive).toBe(1);
            expect(first_result.end_inclusive).toBe(10);
        })

        test("does not merge ranges with gaps", () => {
            const ranges = [
                OpenRange.from(1, 5),
                OpenRange.from(7, 10),
            ];
            const result = OpenRange.reduceRanges(ranges);
            expect(result.length).toBe(2);

            const first_result = result[0];
            expect(first_result.start_inclusive).toBe(1);
            expect(first_result.end_inclusive).toBe(5);

            const second_result = result[1];
            expect(second_result.start_inclusive).toBe(7);
            expect(second_result.end_inclusive).toBe(10);
        })
    })
});
