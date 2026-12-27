import { describe, expect, inject, it } from 'vitest';
import { glossaryWithFocus } from './glossary';
import { outputEnableWindowsText, outputSwingDetail, outputSwingRailText, outputSwingText, outputSwingTile, shortSwingCount, swingCountText } from './swingCounts';

type OutputCount = Parameters<typeof outputSwingTile>[0];
type OutputWindows = Parameters<typeof outputEnableWindowsText>[0];

const count: OutputCount = {
    assessment: {},
    cycleTicks: 108,
    simulationDurationTicks: 972,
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
    it('gives the period, the output swings of an output machine each period and those in a row', () => {
        expect(outputSwingTile(count)).toEqual({ count: '2', span: 'in a row · 18 a period' });
        expect(outputSwingText(count)).toBe('2 output swings in a row');
        expect(outputSwingRailText(count)).toEqual({ count: '2', span: ' in a row, every 108t' });
        expect(outputSwingDetail({ ...clock, ...count }))
            .toBe('Period: 972 ticks. Each output machine makes 18 output swings a period, 2 in a row. Each output inserter has 18 enable windows a period, one every 54 ticks.');
    });

    it('gives the range of output machines of unequal speed, not their mean', () => {
        const unequal = { ...count, cycleTicks: 10_080, simulationDurationTicks: 10_080, terminalSwingCount: 7, outputSwingsByMachine: [4, 10] };
        expect(outputSwingTile(unequal)).toEqual({ count: '4–10', span: 'in a row · 4–10 a period' });
        expect(outputSwingText(unequal)).toBe('4–10 output swings in a row');
        expect(outputSwingRailText(unequal)?.count).toBe('4–10');
        expect(outputSwingDetail({ ...clock, ...unequal, outputInserterIds: undefined }))
            .toBe('Period: 10080 ticks. Each output machine makes 4–10 output swings a period, 4–10 in a row.');
    });

    it('counts the fraction of a swing in the period', () => {
        // 25/8 output swings in each of 144 parts: 450, not 3 × 144
        const fractional = { ...count, cycleTicks: 10, simulationDurationTicks: 1440, terminalSwingCount: 3, outputSwingsByMachine: [450, 450] };
        expect(outputSwingTile(fractional)).toEqual({ count: '3–4', span: 'in a row · 450 a period' });
        expect(outputSwingDetail({ ...clock, ...fractional, outputInserterIds: undefined }))
            .toBe('Period: 1440 ticks. Each output machine makes 450 output swings a period, 3–4 in a row.');
        // 3 in a row in every part would be 432, so the rail gives the period
        expect(outputSwingRailText(fractional)).toEqual({ count: '450', span: ' a period' });
        // half a swing in a part is one swing in a row, every second part
        expect(outputSwingTile({ ...count, outputSwingsByMachine: [4.5] })).toEqual({ count: '1', span: 'in a row · 4.5 a period' });
    });

    it('gives no pace to a clock that swings in only some parts of its period', () => {
        // 3/4 of a swing in each of 8 parts of 48 ticks: 6 swings, not one every 48 ticks
        const some_parts = { ...count, cycleTicks: 48, simulationDurationTicks: 384, terminalSwingCount: 1, outputSwingsByMachine: [6] };
        expect(outputSwingRailText(some_parts)).toEqual({ count: '6', span: ' a period' });
        expect(outputSwingTile(some_parts)).toEqual({ count: '1', span: 'in a row · 6 a period' });
    });

    it('counts output machines that fill one container together', () => {
        expect(outputSwingDetail({ ...clock, ...count, outputSwingsByMachine: [18], sharedOutputContainer: true, outputInserterIds: undefined }))
            .toBe('Period: 972 ticks. Each output machine, or group of output machines that fill one container, makes 18 output swings a period, 2 in a row.');
    });

    it('gives the period in the blueprint of a rounded clock', () => {
        const rounded = { ...count, cycleTicks: 108.25, simulationDurationTicks: 216.5, roundedWindowCycleTicks: 216 };
        expect(outputSwingRailText(rounded)?.span).toBe(' in a row, every 108t');
        expect(outputSwingDetail({ ...clock, ...rounded, outputInserterIds: undefined }))
            .toBe('Period: 216 ticks. Each output machine makes 4 output swings a period, 2 in a row.');
    });

    it('counts input swings for an item brought in to be destroyed', () => {
        const destroyed = { ...count, counts: 'destroyed', terminalSwingCount: 1 } as const;
        expect(outputSwingText(destroyed)).toBe('1 input swing in a row');
        expect(outputSwingDetail({ ...clock, ...destroyed, outputInserterIds: undefined }))
            .toBe('Period: 972 ticks. Each machine that destroys the item gets 9 input swings a period, 1 in a row.');
    });

    it('omits the output swing count for fluids', () => {
        expect(outputSwingText({ ...count, assessment: { ...count.assessment, product_kind: 'fluid' } })).toBeNull();
    });

    it('uses singular for one recorded swing', () => {
        expect(swingCountText(1, { ticks: 1 })).toBe('1 swing recorded over 1 tick');
    });
});

describe('output enable windows', () => {
    it('counts over the period and gives the spacing', () => {
        expect(outputEnableWindowsText(clock))
            .toBe('Each output inserter has 18 enable windows a period, one every 54 ticks');
    });

    it('counts a wrapped window once and uses the singular', () => {
        expect(outputEnableWindowsText({
            ...clock,
            simulationDurationTicks: 108,
            clockWindows: { 'inserter:1': [{ start: 0, end: 2 }, { start: 105, end: 107 }] },
        })).toBe('Each output inserter has 1 enable window a period');
    });

    it('shows the range across inserters, including one with no opening', () => {
        expect(outputEnableWindowsText({
            ...clock,
            outputInserterIds: ['inserter:1', 'inserter:2'],
            install: { ...clock.install, wiring: [[1], [2]] },
            clockWindows: { ...clock.clockWindows, 'inserter:2': [{ start: 20, end: 25 }] },
        })).toBe('Each output inserter has 1–18 enable windows a period');
        expect(outputEnableWindowsText({
            ...clock,
            outputInserterIds: ['inserter:1', 'inserter:2'],
            install: { ...clock.install, wiring: [[1], [2]] },
        })).toBe('Each output inserter has 0–18 enable windows a period');
    });

    it.each<[string, number, [number, number][], string | null]>([
        ['a window that most cycles miss', 76.8, [[0, 0]], null],
        ['two windows with less than a tick between them', 76.8, [[0, 0], [1, 1]], null],
        ['less than a tick between them around the end of the cycle', 76.8, [[0, 5], [70, 76]], null],
        ['a window around the end of the cycle', 76.8, [[0, 5], [70, 76.6]], 'Each output inserter has 1 enable window a period'],
        ['a window of one tick in every cycle', 26.25, [[3, 3.75]], 'Each output inserter has 1 enable window a period'],
        ['a generated clock', 26.25, [[1, 9]], 'Each output inserter has 1 enable window a period'],
        ['a window of one tick in a whole cycle', 77, [[0, 0]], 'Each output inserter has 1 enable window a period'],
    ])('counts on a fractional cycle only windows that open once in every cycle: %s', (_, ticks, windows, text) => {
        expect(outputEnableWindowsText({ ...clock, cycleTicks: ticks, simulationDurationTicks: ticks,
            clockWindows: { 'inserter:1': windows.map(([start, end]) => ({ start, end })) } })).toBe(text);
    });

    it('gives no count where an output inserter repeats its windows on a counter of its own', () => {
        const window = { start: 0, end: 9 };
        const own = { kind: 'own-windows', modulus: 50, own_clock: true, window } as const;
        const two = { ...clock, ...count, outputInserterIds: ['inserter:1', 'inserter:2'], install: { ...clock.install, wiring: [[1], [2]] } };
        const swings = 'Period: 972 ticks. Each output machine makes 18 output swings a period, 2 in a row.';
        expect(outputSwingDetail({ ...two, inserterClocks: { 'inserter:2': own } })).toBe(swings);
        expect(outputSwingDetail({ ...two, clockWindows: {}, inserterClocks: { 'inserter:1': own, 'inserter:2': own } })).toBe(swings);
        expect(outputSwingDetail({ ...two, clockWindows: { ...clock.clockWindows, 'inserter:2': clock.clockWindows['inserter:1'] },
            inserterClocks: { 'inserter:2': { ...own, own_clock: false } } })).toContain('Each output inserter has 18 enable windows');
    });

    it('omits spacing when the gap at the end of the period differs', () => {
        expect(outputEnableWindowsText({
            ...clock,
            simulationDurationTicks: 108,
            clockWindows: { 'inserter:1': [{ start: 10, end: 10 }, { start: 50, end: 50 }] },
        })).toBe('Each output inserter has 2 enable windows a period');
    });

    it('names the clocked inserters when other output inserters are always enabled', () => {
        expect(outputEnableWindowsText({ ...clock, outputInserterIds: ['inserter:1', 'inserter:2'] }))
            .toBe('Each clocked output inserter has 18 enable windows a period, one every 54 ticks');
        expect(outputEnableWindowsText({ ...clock, outputInserterIds: ['inserter:2'] })).toBeNull();
    });

    it('uses the rounded schedule for the count and the spacing', () => {
        expect(outputEnableWindowsText({
            ...clock,
            cycleTicks: 108.25,
            simulationDurationTicks: 216.5,
            roundedWindowCycleTicks: 216,
            clockWindows: { 'inserter:1': [0, 54, 108, 162].map(start => ({ start, end: start })) },
        })).toBe('Each output inserter has 4 enable windows a period, one every 54 ticks');
    });
});

it('shows how often the swings come with a shorter display precision in the rail', () => {
    const clock_period = { ...count, simulationDurationTicks: 108.125, cycleTicks: 108.125 };
    expect(outputSwingDetail({ ...clock, ...clock_period })).toContain('Period: 108.125 ticks.');
    expect(outputSwingRailText(clock_period)?.span).toBe(' in a row, every 108.13t');
});

it('keeps the count of a recording apart from its length', () => {
    expect(shortSwingCount(2, { ticks: 108 })).toEqual({ count: '2', span: '/108t' });
});

it('defines the terms of the period and the output swings as the glossary in docs does', () => {
    const glossary = inject('maintainer_glossary').replace(/\s+/g, ' ');
    const ids = ['output-machine', 'crafting-cycle', 'window-cycle-time', 'repeat-every', 'swings-each-period', 'startup-duration'] as const;
    const { related } = glossaryWithFocus(ids);
    expect(related).toHaveLength(ids.length);
    for (const { term, definition } of related) {
        expect(glossary).toContain(`**${term[0].toUpperCase()}${term.slice(1)}**: ${definition}`);
    }
});
