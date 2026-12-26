import { describe, expect, it } from 'vitest';
import { lastTickOf, normalizeWindows, windowLengthTicks, type TickSpan } from './wakeWindows';

type Pair = [start: number, end: number];

const spans = (...pairs: Pair[]): TickSpan[] => pairs.map(([start, end]) => ({ start, end }));
const normalize = (window_cycle_ticks: number, ...pairs: Pair[]) => normalizeWindows(spans(...pairs), window_cycle_ticks);

describe('normalizeWindows', () => {
    const shape = (window_cycle_ticks: number, ...pairs: Pair[]) => normalize(window_cycle_ticks, ...pairs).map(w => [w.start, w.end, w.length, w.wraps]);

    it('projects clock windows into the visible period', () => {
        const cases: [string, number, Pair[], [number, number, number, boolean][]][] = [
            ['sorts windows', 600, [[50, 59], [0, 9]], [[0, 9, 10, false], [50, 59, 10, false]]],
            ['merges touching windows', 600, [[0, 9], [10, 19]], [[0, 19, 20, false]]],
            ['keeps touching windows of a fractional period apart', 76.8, [[0, 0], [1, 1]], [[0, 0, 1, false], [1, 1, 1, false]]],
            ['merges overlapping windows', 600, [[0, 15], [10, 19], [30, 31]], [[0, 19, 20, false], [30, 31, 2, false]]],
            ['clamps a window that runs past the period', 600, [[590, 640]], [[590, 599, 10, false]]],
            ['drops an inverted window', 600, [[20, 10], [700, 710]], []],
            ['leaves an empty list empty', 600, [], []],
            ['does not wrap a lone window at tick 0', 100, [[0, 4]], [[0, 4, 5, false]]],
            ['keeps the wrapped window last, after the others', 100, [[0, 4], [40, 49], [96, 99]], [[40, 49, 10, false], [96, 4, 9, true]]],
        ];
        for (const [, window_cycle_ticks, raw, windows] of cases) {
            expect(shape(window_cycle_ticks, ...raw)).toEqual(windows);
        }
    });

    it('represents wrapping and fractional periods in whole ticks', () => {
        expect(normalize(100, [0, 4], [96, 99])).toEqual([{ start: 96, end: 4, length: 9, segments: spans([96, 99], [0, 4]), wraps: true }]);

        expect([lastTickOf(550.957), lastTickOf(600)]).toEqual([550, 599]);
        expect(shape(550.957, [540, 550.957], [0, 3])).toEqual([[540, 3, 15, true]]);
    });
});

describe('windowLengthTicks', () => {
    it('counts both ends of a window', () => {
        expect(windowLengthTicks({ segments: spans([212, 240]) })).toBe(29);
        expect(windowLengthTicks({ segments: spans([5, 5]) })).toBe(1);
        expect(windowLengthTicks({ segments: spans([96, 99], [0, 4]) })).toBe(9);
    });
});
