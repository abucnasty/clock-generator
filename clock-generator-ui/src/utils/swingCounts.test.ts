import { describe, expect, inject, it } from 'vitest';
import { glossaryWithFocus } from './glossary';
import { outputEnableWindowsText, outputSwingDetail, outputSwingSpanText, outputSwingText, shortSwingCount, swingCountText } from './swingCounts';

type OutputCount = Parameters<typeof outputSwingText>[0];
type OutputWindows = Parameters<typeof outputEnableWindowsText>[0];

const count: OutputCount = {
    assessment: {},
    cycleTicks: 108,
    terminalSwingCount: 2,
};

const clock: OutputWindows = {
    cycleTicks: 108,
    simulationDurationTicks: 972,
    outputInserterIds: ['inserter:1'],
    install: { wiring: [[1]], book: false, drills: [], lines: {} },
    clockWindows: {
        'inserter:1': Array.from({ length: 18 }, (_, index) => ({ start: 10 + index * 54, end: 10 + index * 54 })),
    },
};

describe('swing counts', () => {
    it('names the output machine and the duration of its output cycle', () => {
        expect(shortSwingCount(2, { kind: 'output cycle', ticks: 108 })).toEqual({ count: '2', span: 'per 108 ticks' });
        expect(outputSwingText(count)).toBe('2 swings');
        expect(outputSwingSpanText(count)).toBe(' / 108t');
        expect(outputSwingDetail({ ...clock, ...count }))
            .toBe('2 swings per 108-tick output cycle per output machine. 2 enable windows per output inserter in each output cycle, one every 54 ticks.');
    });

    it('uses hands for an item brought in to be destroyed', () => {
        const destroyed = { ...count, counts: 'destroyed', terminalSwingCount: 1 } as const;
        expect(outputSwingText(destroyed)).toBe('1 hand');
        expect(outputSwingDetail({ ...clock, ...destroyed, outputInserterIds: undefined }))
            .toBe('1 hand brought in per 108-tick output cycle per machine that destroys the item.');
    });

    it('omits the output swing count for fluids', () => {
        expect(outputSwingText({ ...count, assessment: { ...count.assessment, product_kind: 'fluid' } })).toBeNull();
    });

    it('uses singular for one recorded swing', () => {
        expect(swingCountText(1, { kind: 'recording', ticks: 1 })).toBe('1 swing recorded over 1 tick');
    });
});

describe('output enable windows', () => {
    it('counts over the output cycle and gives the spacing across a longer window cycle', () => {
        expect(outputEnableWindowsText(clock))
            .toBe('2 enable windows per output inserter in each output cycle, one every 54 ticks');
    });

    it('counts a wrapped window once and uses the singular', () => {
        expect(outputEnableWindowsText({
            ...clock,
            simulationDurationTicks: 108,
            clockWindows: { 'inserter:1': [{ start: 0, end: 2 }, { start: 105, end: 107 }] },
        })).toBe('1 enable window per output inserter in each output cycle, one every 108 ticks');
    });

    it('shows the range across inserters and output cycles, including cycles with no opening', () => {
        expect(outputEnableWindowsText({
            ...clock,
            outputInserterIds: ['inserter:1', 'inserter:2'],
            install: { ...clock.install, wiring: [[1], [2]] },
            clockWindows: { ...clock.clockWindows, 'inserter:2': [{ start: 20, end: 25 }] },
        })).toBe('0–2 enable windows per output inserter in each output cycle');
    });

    it.each<[string, number, [number, number][], string | null]>([
        ['a window that most cycles miss', 76.8, [[0, 0]], null],
        ['two windows with less than a tick between them', 76.8, [[0, 0], [1, 1]], null],
        ['less than a tick between them around the end of the cycle', 76.8, [[0, 5], [70, 76]], null],
        ['a window around the end of the cycle', 76.8, [[0, 5], [70, 76.6]], '1 enable window per output inserter in each output cycle, one every 76.8 ticks'],
        ['a window of one tick in every cycle', 26.25, [[3, 3.75]], '1 enable window per output inserter in each output cycle, one every 26.25 ticks'],
        ['a generated clock', 26.25, [[1, 9]], '1 enable window per output inserter in each output cycle, one every 26.25 ticks'],
        ['a window of one tick in a whole cycle', 77, [[0, 0]], '1 enable window per output inserter in each output cycle, one every 77 ticks'],
    ])('counts on a fractional cycle only windows that open once in every cycle: %s', (_, ticks, windows, text) => {
        expect(outputEnableWindowsText({ ...clock, cycleTicks: ticks, simulationDurationTicks: ticks,
            clockWindows: { 'inserter:1': windows.map(([start, end]) => ({ start, end })) } })).toBe(text);
    });

    it('gives no count where an output inserter repeats its windows on a counter of its own', () => {
        const window = { start: 0, end: 9 };
        const own = { kind: 'own-windows', modulus: 50, own_clock: true, window } as const;
        const two = { ...clock, ...count, outputInserterIds: ['inserter:1', 'inserter:2'], install: { ...clock.install, wiring: [[1], [2]] } };
        const swings = '2 swings per 108-tick output cycle per output machine.';
        expect(outputSwingDetail({ ...two, inserterClocks: { 'inserter:2': own } })).toBe(swings);
        expect(outputSwingDetail({ ...two, clockWindows: {}, inserterClocks: { 'inserter:1': own, 'inserter:2': own } })).toBe(swings);
        expect(outputSwingDetail({ ...two, clockWindows: { ...clock.clockWindows, 'inserter:2': clock.clockWindows['inserter:1'] },
            inserterClocks: { 'inserter:2': { ...own, own_clock: false } } })).toContain('2 enable windows per output inserter');
    });

    it('omits spacing when the gap at the window cycle boundary differs', () => {
        expect(outputEnableWindowsText({
            ...clock,
            simulationDurationTicks: 108,
            clockWindows: { 'inserter:1': [{ start: 10, end: 10 }, { start: 50, end: 50 }] },
        })).toBe('2 enable windows per output inserter in each output cycle');
    });

    it('names the clocked inserters when other output inserters are always enabled', () => {
        expect(outputEnableWindowsText({ ...clock, outputInserterIds: ['inserter:1', 'inserter:2'] }))
            .toBe('2 enable windows per clocked output inserter in each output cycle, one every 54 ticks');
        expect(outputEnableWindowsText({ ...clock, outputInserterIds: ['inserter:2'] })).toBeNull();
    });

    it('uses the rounded schedule for spacing and preserves the planned number of output cycles', () => {
        expect(outputEnableWindowsText({
            ...clock,
            cycleTicks: 108.25,
            simulationDurationTicks: 216.5,
            roundedWindowCycleTicks: 216,
            clockWindows: { 'inserter:1': [0, 54, 108, 162].map(start => ({ start, end: start })) },
        })).toBe('2 enable windows per output inserter in each output cycle, one every 54 ticks');
    });
});

it('uses the same output cycle with a shorter display precision in the rail', () => {
    const cycle_ticks = 108.125;
    expect(shortSwingCount(2, { kind: 'output cycle', ticks: cycle_ticks }).span).toBe('per 108.125 ticks');
    expect(outputSwingSpanText({ cycleTicks: cycle_ticks })).toBe(' / 108.13t');
});

it('defines the output cycle by the swing count shared by each output machine’s inserters', () => {
    const glossary = inject('maintainer_glossary');
    const [entry] = glossaryWithFocus(['crafting-cycle']).related;
    expect(entry.definition).toContain('Each output machine’s output inserters share a set number of swings');
    expect(glossary).toContain(`**Output cycle**:\n${entry.definition}`);
});
