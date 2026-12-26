import type { Config } from 'clock-generator/browser';
import { ItemMap } from 'clock-generator/light';
import { describe, expect, it } from 'vitest';
import { AUTOMATION_240, viewsOf } from '@/test/checkedLanesFixtures';
import { compareNote, recordedSwingText } from './chartLogic';
import { rowsOf, type TimingRow } from './timingRows';

const row: TimingRow = {
    id: 'inserter:1',
    kind: 'inserter',
    number: 1,
    label: 'Inserter 1',
    items: [{ name: 'iron-gear-wheel', quality: 'normal' }],
    bars: [],
    repeats: false,
    windows_key: '[]',
    window_count: 0,
    swing_count: 2,
    recorded_end: 108,
};

describe('item swings compare notes', () => {
    it('compares each count over its recording even when the counts match', () => {
        const other = { ...row, recorded_end: 216 };
        expect(compareNote('transfers', row, other, { a: '#1', b: '#2', period_a: 108, period_b: 216 }))
            .toBe('#2 2/216t · #1 2/108t');
    });

    it('calls out equal swing rates over different recording lengths', () => {
        const other = { ...row, swing_count: 4, recorded_end: 216 };
        const tags = { a: '#1', b: '#2', period_a: 108, period_b: 216 };
        expect(compareNote('transfers', row, other, tags)).toBe('#2 4/216t · #1 2/108t');
        expect(compareNote('transfers', row, other, tags, true))
            .toBe('#2 4 swings recorded over 216 ticks · #1 2 swings recorded over 108 ticks. Same swing rate.');
    });

    it('gives the shared span when both recordings match', () => {
        const tags = { a: '#1', b: '#2', period_a: 108, period_b: 108 };
        expect(compareNote('transfers', row, row, tags)).toBe('Same swings');
        expect(compareNote('transfers', row, row, tags, true)).toBe('2 swings in each 108-tick recording');
        expect(recordedSwingText({ ...row, recorded_end: undefined })).toBe('');
    });
});

describe('enable window compare notes', () => {
    type Windows = [start: number, end: number][];
    const clock = {
        ...viewsOf(AUTOMATION_240)[AUTOMATION_240.selected_index],
        stateTransitionHistory: { total_duration_ticks: 128, entities: [], reasons: [] },
    };
    const config: Config = {
        setpoint: { item: { name: 'rocket-fuel', quality: 'normal' }, items_per_second: 1, copies: 1 },
        machines: [], belts: [], chests: [], inserters: [{ id: 10, source: { type: 'chest', id: 1 }, sink: { type: 'belt', id: 1 } }],
    };
    /** An inserter's row as the page builds it: on the main clock, or with `own_cycle` on a clock of its own */
    const side = (window_cycle: number, windows: Windows | 'always', own_cycle?: number) => {
        const spans = windows === 'always' ? [] : windows.map(([start, end]) => ({ start, end }));
        const [windows_row] = rowsOf('windows', config, {
            ...clock, simulationDurationTicks: window_cycle,
            clockWindows: own_cycle || windows === 'always' ? {} : { 'inserter:10': spans },
            inserterClocks: own_cycle ? { 'inserter:10': { kind: 'own-windows', modulus: own_cycle, own_clock: true, window: spans[0], windows: spans } } : {},
        }, new ItemMap(), null, item => item.name);
        return { row: windows_row, window_cycle };
    };
    const note = (a: ReturnType<typeof side>, b: ReturnType<typeof side>) =>
        compareNote('windows', a.row, b.row, { a: '#1', b: '#2', period_a: a.window_cycle, period_b: b.window_cycle });
    const every = (ticks: number, count: number): Windows => Array.from({ length: count }, (_, i) => [i * ticks, i * ticks + 7]);

    it('gives each inserter’s own period where they differ at one window cycle', () => {
        expect(note(side(128, [[0, 7]], 192), side(128, [[0, 7]], 352))).toBe('#2 opens 1 window per 352 ticks; #1 1 per 192');
        expect(note(side(128, 'always'), side(128, [[0, 7]], 352))).toBe('#2 opens 1 window per 352 ticks; #1 leaves it on');
    });

    it('calls windows on one own period the same at different window cycles', () => {
        expect(note(side(128, [[0, 7]], 192), side(240, [[0, 7]], 192))).toBe('Same windows');
    });

    it('says how windows on one own period are shifted', () => {
        expect(note(side(128, [[0, 7]], 192), side(128, [[5, 14]], 192))).toBe('#2 opens 5 ticks later and stays on 2 ticks longer per window');
    });

    it('counts the first clock over the second one’s period, where that is a whole number', () => {
        expect(note(side(240, every(60, 4)), side(120, every(40, 3)))).toBe('#2 opens 3 windows per 120 ticks; #1 opens 2 in the same span');
        expect(note(side(240, every(48, 5)), side(120, every(40, 3)))).toBe('#2 opens 3 windows per 120 ticks; #1 5 per 240');
        expect(note(side(120, every(40, 3)), side(240, every(60, 4)))).toBe('#2 opens 4 windows per 240 ticks; #1 opens 6 in the same span');
    });

    it('compares an own clock with the main clock by period and windows', () => {
        expect(note(side(192, [[0, 7]]), side(128, [[0, 7]], 192))).toBe('Same windows');
        expect(note(side(128, [[0, 7]], 192), side(192, [[5, 12]]))).toBe('#2 opens 5 ticks later');
        expect(note(side(128, [[0, 7]]), side(128, [[0, 7]], 192))).toBe('#2 opens 1 window per 192 ticks; #1 1 per 128');
    });
});
