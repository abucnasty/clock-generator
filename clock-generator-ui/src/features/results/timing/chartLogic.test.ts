import type { Config } from 'clock-generator/browser';
import { ItemMap } from 'clock-generator/light';
import { describe, expect, it } from 'vitest';
import { AUTOMATION_240, viewsOf } from '@/test/checkedLanesFixtures';
import { compareNote, recordedSwingText, tiledRows } from './chartLogic';
import { enableChanges } from './enableChanges';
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

describe('item transfers compare notes', () => {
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
    /** The bars over `ticks` ticks from the start */
    const bars = (window_cycle: number, windows: Windows, ticks: number, own_cycle?: number) =>
        tiledRows([side(window_cycle, windows, own_cycle).row], window_cycle, { start: 0, end: ticks })[0].bars;

    it('writes a whole window cycle of 1000 ticks or more without a separator', () => {
        expect(note(side(1200, [[0, 7]]), side(2400, [[0, 7]]))).toBe('#2 opens 1 window per 2400 ticks; #1 opens 2 in the same span');
        expect(note(side(1200, 'always'), side(1200, [[0, 7]]))).toBe('#2 opens 1 window per 1200 ticks; #1 leaves it on');
    });

    it('compares no count of windows that do not open once in every fractional cycle', () => {
        for (const windows of [[[0, 0]], [[0, 0], [1, 1]], [[0, 0], [76, 76]]] satisfies Windows[]) {
            expect(note(side(76.8, windows), side(153.6, windows))).toBe('');
            expect(note(side(76.8, 'always'), side(153.6, windows))).toBe('');
            expect(note(side(76.8, windows), side(76.8, windows))).toBe('Same windows');
        }
        expect(note(side(26.25, [[1, 9]]), side(52.5, [[1, 9]]))).toBe('#2 opens 1 window per 52.5 ticks; #1 opens 2 in the same span');
    });

    it('repeats the windows of a whole window cycle tick by tick', () => {
        expect(bars(72, [[0, 4], [9, 9]], 150).map(({ start, end, own }) => [start, end, own && [own.start, own.end]])).toEqual([
            [0, 5, undefined], [9, 10, undefined], [72, 77, [0, 5]], [81, 82, [9, 10]], [144, 149, [0, 5]],
        ]);
    });

    it.each<[string, number, number, Windows]>([
        ['one position each', 384, 5, [[0, 0], [1, 1]]],
        ['up to the end of the cycle', 384, 5, [[70, 76.7999]]],
        ['in the last part of a tick alone', 384, 5, [[76.4, 76.6]]],
        ['as the generator makes them', 38400, 77, [[0, 4], [2 + 100, 127 - 1 / 77], [490, 38400 / 77 - 1 / 77]]],
    ])('draws a fractional window cycle at the ticks that its blueprint counts: %s', (_, count, scale, windows) => {
        const cycle = count / scale;
        const counted = Array.from({ length: count }, (_, tick) => tick).filter(tick => windows.some(([start, end]) => {
            const position = tick * scale % count;
            return Math.round(start * scale) <= position && position <= Math.round(end * scale);
        }));
        const ticksIn = (spans: { start: number; end: number }[]) =>
            [...new Set(spans.flatMap(({ start, end }) => Array.from({ length: end - start }, (_, i) => start + i)))].filter(tick => tick >= 0 && tick < count).sort((a, b) => a - b);
        const changes = enableChanges(['inserter:10'], { 'inserter:10': windows.map(([start, end]) => ({ start, end })) }, cycle, { start: 0, end: count });
        expect(ticksIn(bars(cycle, windows, count))).toEqual(counted);
        expect(ticksIn(bars(100, windows, count, cycle))).toEqual(counted);
        expect(ticksIn(changes.flatMap(({ tick, on }, i) => on.length ? [{ start: tick, end: changes[i + 1]?.tick ?? count }] : []))).toEqual(counted);
    });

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

    it('calls windows the same that repeat alike at different window cycles', () => {
        const repeated = (ticks: number, count: number, start: number, end: number): Windows => Array.from({ length: count }, (_, i) => [i * ticks + start, i * ticks + end]);
        const at = (cycle: number, start = 0, end = 9) => side(cycle, repeated(36, cycle / 36, start, end));
        expect(note(at(72), at(144))).toBe('Same windows');
        expect(note(at(144), at(72))).toBe('Same windows');
        expect(note(at(72), at(108))).toBe('Same windows');
        expect(note(side(128, [[0, 9]], 36), at(72))).toBe('Same windows');
        // over the end of the cycle, and on all the time
        expect(note(side(72, [[0, 3], [30, 39], [66, 71]]), side(144, [[0, 3], [30, 39], [66, 75], [102, 111], [138, 143]]))).toBe('Same windows');
        expect(note(at(72, 0, 35), at(144, 0, 35))).toBe('Same windows');
        // not alike: shifted, longer, spaced differently
        expect(note(at(72), at(144, 5, 14))).toBe('#2 opens 5 ticks later');
        expect(note(at(72), at(144, 0, 11))).toBe('#2 stays on 2 ticks longer per window');
        expect(note(at(72), side(144, [[0, 9], [36, 45], [72, 81], [110, 119]]))).toBe('#2 spaces its windows differently');
        expect(note(at(72), side(144, [[0, 9], [40, 49], [72, 81], [112, 121]]))).toBe('#2 spaces its windows differently');
    });

    it('compares an own clock with the main clock by period and windows', () => {
        expect(note(side(192, [[0, 7]]), side(128, [[0, 7]], 192))).toBe('Same windows');
        expect(note(side(128, [[0, 7]], 192), side(192, [[5, 12]]))).toBe('#2 opens 5 ticks later');
        expect(note(side(128, [[0, 7]]), side(128, [[0, 7]], 192))).toBe('#2 opens 1 window per 192 ticks; #1 1 per 128');
    });
});
