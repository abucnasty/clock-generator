import { describe, expect, it } from 'vitest';
import { enableChanges, adjacentChange } from './enableChanges';

describe('enabled inserter overview', () => {
    it('keeps handoffs even at equal counts, merges adjacent windows and includes always-on hands', () => {
        expect(enableChanges(['inserter:1', 'inserter:2', 'inserter:3', 'inserter:4'], {
            'inserter:1': [{ start: 0, end: 1 }, { start: 2, end: 3 }],
            'inserter:2': [{ start: 4, end: 5 }], 'inserter:4': [],
            'drill:1': [{ start: 2, end: 4 }],
        }, 8, { start: 0, end: 8 })).toEqual([
            { tick: 0, on: ['inserter:1', 'inserter:3'], changed: true },
            { tick: 4, on: ['inserter:2', 'inserter:3'], changed: true },
            { tick: 6, on: ['inserter:3'], changed: true },
        ]);
    });

    it('clips to a partial cycle without inventing a change at its start or a wrap seam', () => {
        const changes = enableChanges(['inserter:7'], { 'inserter:7': [{ start: 0, end: 1 }, { start: 4, end: 5 }] }, 6, { start: 1, end: 10 });
        expect(changes.map(({ tick, changed }) => [tick, changed])).toEqual([[1, false], [2, true], [4, true], [8, true]]);
        expect(adjacentChange(changes, 2, -1)).toBeUndefined();
        expect(adjacentChange(changes, 2, 1)).toBe(4);
        expect(adjacentChange(changes, 7, -1)).toBe(4);
        expect(adjacentChange(changes, 8, 1)).toBeUndefined();
    });

    it('repeats a subtick cycle after its last whole tick without a fractional off edge', () => {
        expect(enableChanges(['inserter:1'], { 'inserter:1': [{ start: 548, end: 550 }, { start: 0, end: 1 }] },
            550.957, { start: 0, end: 554 })).toEqual([
            { tick: 0, on: ['inserter:1'], changed: false },
            { tick: 2, on: [], changed: true },
            { tick: 548, on: ['inserter:1'], changed: true },
            { tick: 553, on: [], changed: true },
        ]);
    });

    it('includes both whole ticks touched by fractional output cycle boundaries', () => {
        expect(enableChanges(['inserter:1'], { 'inserter:1': [{ start: 3, end: 5 }] }, 12, { start: 3.4, end: 6.8 })).toEqual([
            { tick: 3, on: ['inserter:1'], changed: true },
            { tick: 6, on: [], changed: true },
        ]);
    });
});
