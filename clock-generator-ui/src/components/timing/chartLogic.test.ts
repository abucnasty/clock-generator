import { describe, expect, it } from 'vitest';
import { compareNote, recordedSwingText } from './chartLogic';
import type { TimingRow } from './timingRows';

const row: TimingRow = {
    id: 'inserter:1',
    kind: 'inserter',
    number: 1,
    label: 'Inserter 1',
    items: [{ name: 'iron-gear-wheel', quality: 'normal' }],
    bars: [],
    repeats: false,
    windowsKey: '[]',
    windowCount: 0,
    swingCount: 2,
    recordedEnd: 108,
};

describe('item swings compare notes', () => {
    it('compares each count over its recording even when the counts match', () => {
        const other = { ...row, recordedEnd: 216 };
        expect(compareNote('transfers', row, other, { a: '#1', b: '#2', periodA: 108, periodB: 216 }))
            .toBe('#2 2/216t · #1 2/108t');
    });

    it('calls out equal swing rates over different recording lengths', () => {
        const other = { ...row, swingCount: 4, recordedEnd: 216 };
        const tags = { a: '#1', b: '#2', periodA: 108, periodB: 216 };
        expect(compareNote('transfers', row, other, tags)).toBe('#2 4/216t · #1 2/108t');
        expect(compareNote('transfers', row, other, tags, true))
            .toBe('#2 4 swings recorded over 216 ticks · #1 2 swings recorded over 108 ticks. Same swing rate.');
    });

    it('gives the shared span when both recordings match', () => {
        const tags = { a: '#1', b: '#2', periodA: 108, periodB: 108 };
        expect(compareNote('transfers', row, row, tags)).toBe('Same swings');
        expect(compareNote('transfers', row, row, tags, true)).toBe('2 swings in each 108-tick recording');
        expect(recordedSwingText({ ...row, recordedEnd: undefined })).toBe('');
    });
});
