// @vitest-environment happy-dom
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ConfigSchema, type ClockInsight } from 'clock-generator/browser';
import { outputLinesInsights, sideLoadedDropInsights } from '../../../../../clock-generator/dist/crafting/insights.js';
import type { ShiftOptionsView } from '@/worker/resultTypes';
import { names, show } from '@/test/fixtures';
import { DetailsPanel } from './DetailsPanel';
import { InsightCard, InsightsPanel } from './InsightsPanel';

it('shows one note when many waits on the output belts cost swings', async () => {
    const config = ConfigSchema.parse({
        setpoint: { item: { name: 'iron-plate', quality: 'normal' }, items_per_second: 1, copies: 6 },
        machines: [], inserters: [], belts: [], chests: [],
        output_lines: { fallbacks: [{ inserter: 1, copy: 1, entity: null, rule: 'graph-refused', reason: 'Unmapped drop' }] },
    });
    const waits = Array.from({ length: 24 }, (_, index) => ({
        inserter: index % 2 + 1, copy: index % 6 + 1, line: 'output',
        start: index + 1, recovery: 'open' as const, join: null,
    }));
    const misses = waits.slice(0, 6).map(({ inserter, copy, start }) => ({ inserter, copy, tick: start, join: null }));
    const evidence = { statuses: [], window: [0, 60] as [number, number], deliveries: [], waits, misses };
    const insights = outputLinesInsights(config, evidence, true);
    const review = vi.fn();
    const { user, rerender } = show(<InsightsPanel insights={insights} onReviewInserter={review} />);
    expect(screen.getAllByRole('button', { name: 'Details' })).toHaveLength(1);
    const note = within(screen.getByRole('group', { name: 'Output belts block swings' }));
    expect(note.getAllByRole('listitem')).toHaveLength(2);
    await user.click(note.getByRole('button', { name: 'Review inserter 2' }));
    expect(review).toHaveBeenCalledExactlyOnceWith(2);
    await user.click(note.getByRole('button', { name: 'Details' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText('These inserters missed swings because a join on the output belt was full.')).toBeTruthy();
    expect(dialog.getByText('Give the affected inserters separate output lanes or belts.')).toBeTruthy();
    expect(dialog.queryByText(/Update the build and generate again/)).toBeNull();
    rerender(<InsightsPanel insights={outputLinesInsights(config, { ...evidence, misses: [] }, true)} />);
    expect(screen.queryByRole('button', { name: 'Details' })).toBeNull();
});

it('marks output-line fallback notes as cautions because the result uses a less detailed belt simulation', () => {
    show(<InsightsPanel insights={[{
        id: 'output-line-fallback-belt-not-modelled', scope: 'clock', title: 'Output route uses belts other than turbo belts',
        what: 'Inserter 2 drops onto the output line.', why: '', explanation: 'Check the output rate with your belts in Factorio.',
    }]} />);
    expect(within(screen.getByRole('group', { name: 'Output route uses belts other than turbo belts' })).getByTitle('Caution')).toBeTruthy();
});

it('shows the unmapped side-load caution independently of the note ID', async () => {
    const item = { name: 'iron-plate', quality: 'normal' };
    const config = ConfigSchema.parse({
        setpoint: { item, items_per_second: 1, copies: 2 },
        machines: [],
        inserters: [{ id: 1, source: { type: 'chest', id: 1 }, sink: { type: 'belt', id: 1, drop_capture: { status: 'side-loaded', tiles: 4 } } }],
        belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: item, stack_size: 4 }, { ingredient: null, stack_size: 4 }] }],
        chests: [{ id: 1, type: 'infinity-chest', item_filter: [{ item_name: item, request_count: 50 }] }],
        output_lines: { fallbacks: [{ inserter: 1, copy: 2, entity: null, rule: 'graph-refused', cause: 'unmapped-drop', reason: '' }] },
    });
    const [insight] = sideLoadedDropInsights(config);
    const { user } = show(<InsightsPanel insights={[{ ...insight, id: 'renamed-advisory' }]} />);
    await user.click(screen.getByRole('button', { name: /About this build/ }));
    const note = within(screen.getByRole('group', { name: 'Side loads not simulated' }));
    expect(note.getByTitle('Caution')).toBeTruthy();
});

it('merges inserter notes of any kind by reason, including in the build section', async () => {
    const note: ClockInsight = { id: 'example-first-reason', scope: 'build', title: 'First reason', what: 'The finding.', why: '', explanation: '' };
    const { user } = show(<InsightsPanel insights={[
        { ...note, inserters: [3, 1] },
        { ...note, inserters: [2, 3] },
        { ...note, id: 'example-second-reason', title: 'Second reason', inserters: [1] },
        { ...note, scope: 'clock', inserters: [3] },
    ]} onReviewInserter={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: /About this build/ }));
    const build = within(screen.getByRole('region', { name: /About this build/ }));
    expect(build.getAllByRole('button', { name: 'Details' })).toHaveLength(2);
    const first = within(build.getByRole('group', { name: 'First reason' }));
    expect(first.getAllByRole('button', { name: /Review inserter/ }).map(button => button.getAttribute('aria-label')))
        .toEqual(['Review inserter 1', 'Review inserter 2', 'Review inserter 3']);
});

it('groups missed swings and hides waits in saved diagnostics from an earlier worker', () => {
    const note: ClockInsight = { id: 'output-line-wait-1', scope: 'clock', title: 'Held hand on the output lines', what: '', why: '', explanation: '' };
    show(<InsightsPanel insights={[
        note,
        { ...note, id: 'output-line-miss-1', what: 'Inserter 2 misses swings. The join is the output lines at tick 22.' },
        { ...note, id: 'output-line-miss-2', what: 'Inserter 5 of copy 2 misses swings. The join is the output lines at tick 22.' },
    ]} />);
    expect(screen.getAllByRole('button', { name: 'Details' })).toHaveLength(1);
    const chips = within(screen.getByRole('list', { name: 'Inserters' }));
    expect(chips.getAllByRole('listitem')).toHaveLength(2);
});

describe('an insight with no reason', () => {
    // the insight of a clock above the expected output, as the engine gives it; Diagnostics shows it as a card
    const overproduces = {
        id: 'unstable', scope: 'clock' as const, title: 'This clock overproduces',
        what: 'Driven only by its enable windows, the build moved 352 of 336 items in a window cycle.', why: '', explanation: 'Use a clock marked Stable.',
    };

    it('shows what was measured and, under it, what to do: no "Why?" button and no Why part', () => {
        const { container } = show(<InsightCard insight={overproduces} />);
        expect(screen.queryByRole('button', { name: 'Why?' })).toBeNull();
        expect(screen.getByText(overproduces.what)).toBeTruthy();
        expect(screen.getByText('Use a clock marked Stable.')).toBeTruthy();
        expect(screen.getByText('Explanation')).toBeTruthy();
        expect(screen.queryByText('Why')).toBeNull();
        const text = container.querySelector('[data-insight="unstable"]')!.textContent!;
        expect(text.indexOf(overproduces.what)).toBeLessThan(text.indexOf('ExplanationUse a clock marked Stable.'));
    });
});

describe('an insight with a reason', () => {
    const underproduces = {
        id: 'unstable', scope: 'clock' as const, title: 'This clock underproduces',
        what: 'Driven only by its enable windows, the build moved 320 of 336 items in a window cycle.',
        why: 'A clock has to work from wherever the machines happen to be when it starts.', explanation: 'Use a clock marked Stable.',
    };

    it('keeps its Why and Explanation behind "Why?", as before', async () => {
        const { user } = show(<InsightCard insight={underproduces} />);
        const why = screen.getByRole('button', { name: 'Why?' });
        expect(why.getAttribute('aria-expanded')).toBe('false');
        await user.click(why);
        expect(why.getAttribute('aria-expanded')).toBe('true');
        expect(screen.getByText(underproduces.why)).toBeTruthy();
        expect(screen.getByText('Why')).toBeTruthy();
        expect(screen.getByText('Explanation')).toBeTruthy();
    });
});

/** Each kind of note the engine makes for a clock and Overview shows, with its words as the engine writes them (insights.ts, drop-spacing.ts) */
const NOTES = {
    wakeUps: {
        id: 'wake-ups', scope: 'clock', title: 'Machines wake the inserters 192.1 times a minute',
        what: 'In a long run of this clock the machines of one copy of the build woke its inserters 192.1 times a minute.',
        why: 'An enabled inserter with nothing to move sleeps on the wakeup list of the machine it waits on.',
        explanation: 'Each wakeup is a check that moves little or nothing.',
        table: { columns: ['Inserter', 'Between', 'Wakeups a minute', 'Most it could be woken a minute', 'On', 'On and waiting'],
            rows: [['Inserter 1', 'iron gear wheel belt to assembling machine 3', '158.7', '878', '39.4%', '15.3%']] },
    },
    wakeUpsFromStarts: {
        id: 'wake-ups', scope: 'clock', title: 'Machines wake the inserters 40.2 times a minute on average',
        what: 'With a loop in the build, how often depends on where the clock is when the build starts: 30 to 50 times a minute from 4 start points, 40.2 on average.',
        why: 'An enabled inserter with nothing to move sleeps on the wakeup list of the machine it waits on.',
        explanation: 'A build with a loop can settle into more than one steady state.',
        table: { columns: ['Inserter', 'Between', 'Wakeups a minute', 'Most it could be woken a minute', 'On', 'On and waiting'], rows: [['Inserter 2', '', '40.2', '80', '50%', '10%']] },
    },
    backpressureLoss: {
        id: 'backpressure-loss', scope: 'clock', title: 'This clock does not go back to its rate by itself after a supply stop or an output blockage',
        what: 'This clock moves its 12 items every window cycle for as long as nothing runs out and nothing backs up.',
        why: 'When an item stops arriving, or the output is not taken away, the machines run dry or fill up.',
        explanation: 'Such a build has to be restarted by hand after an input ran out or the output backed up. Use a clock marked Stable.',
    },
    startDependence: {
        id: 'start-dependence', scope: 'clock', title: 'This clock depends on how it is started',
        what: 'start-dependent: reaches 4/s from cold; settles at 30 a window cycle (3.5/s) from phase-90.',
        why: 'The simulator tried empty machines with initial clock phases and competing-taker orders: cold; phase-90.',
        explanation: 'The sampled outcomes above show which starts reached the target.',
    },
    dropsLand: {
        id: 'drop-spacing', scope: 'clock', title: 'Drops onto the automation science pack belt (belt 2) land on each other',
        what: 'In every window cycle of 72 ticks, the inserters (10 and 14) that drop automation science pack drop 4 hands onto the automation science pack belt (belt 2).',
        why: 'A hand dropped where items already lie waits until they have moved on.',
        explanation: 'The simulator does not count this wait.',
        table: { columns: ['Inserters', 'Hands each window cycle', 'Tiles between copies', 'Belt tiles in a window cycle', 'Pairs landing on each other', 'Longest wait (ticks)'],
            rows: [['10 and 14', '4', '-', '9', '2', '16'], ['18', '2', '-', '9', '0', '0']] },
    },
    dropsFit: {
        id: 'drop-spacing', scope: 'clock', title: 'Drops onto the automation science pack belt (belt 2) fit between each other',
        what: 'In every window cycle of 72 ticks, the inserters (1, 2 and 3) that drop automation science pack drop 3 hands onto the automation science pack belt (belt 2), and each hand lands on a stretch of belt of its own, so none waits.',
        why: 'A hand dropped where items already lie waits until they have moved on.',
        explanation: 'This holds for this spacing and these start ticks.',
        table: { columns: ['Inserters', 'Hands each window cycle', 'Tiles between copies', 'Belt tiles in a window cycle', 'Pairs landing on each other', 'Longest wait (ticks)'],
            rows: [['1, 2 and 3', '3', '12', '14', '0', '0']] },
    },
    drillsJustInTime: {
        id: 'chest-drill-windows', scope: 'clock', title: 'The drills into containers are enabled just in time',
        what: 'Drill 1 drops iron ore into iron chest 2 and is enabled 30 ticks of the 120-tick window cycle, in 2 enable windows.',
        why: 'A drill mines into a hold of its own.', explanation: 'Each enable window ends the tick before an inserter takes from the chest.',
    },
    drillsAlwaysEnabled: {
        id: 'chest-drill-windows', scope: 'clock', title: 'The drills into containers are always enabled',
        what: 'Drill 1 drops iron ore into iron chest 2 and is always enabled: nothing times it.',
        why: 'A drill mines into a hold of its own.', explanation: 'A drill stays always enabled where nothing times it.',
    },
    someDrillsAlwaysEnabled: {
        id: 'chest-drill-windows', scope: 'clock', title: 'Some drills into containers are always enabled',
        what: 'Drill 1 drops iron ore into iron chest 2 and is always enabled: nothing times it. Drill 3 drops coal into iron chest 4 and is enabled 10 ticks of the 120-tick window cycle, in 1 enable window.',
        why: 'A drill mines into a hold of its own.', explanation: 'A drill stays always enabled where nothing times it.',
    },
} satisfies Record<string, ClockInsight>;

/** Each kind's mark and chips: caution where the note names something to do, information where it names nothing */
const LINES: [keyof typeof NOTES, 'Caution' | 'Information', string[]][] = [
    ['wakeUps', 'Information', []],
    ['wakeUpsFromStarts', 'Information', []],
    ['backpressureLoss', 'Caution', []],
    ['startDependence', 'Caution', []],
    ['dropsLand', 'Caution', ['10', '14']],
    ['dropsFit', 'Information', ['1', '2', '3']],
    ['drillsJustInTime', 'Information', []],
    ['drillsAlwaysEnabled', 'Information', []],
    ['someDrillsAlwaysEnabled', 'Information', []],
];

describe('the notes on this clock, one line each', () => {
    it('shows the kind, title, inserters and Details on each note', () => {
        for (const [kind, mark, chips] of LINES) {
            const note = NOTES[kind];
            const { container, unmount } = show(<InsightsPanel insights={[note]} />);
            const line = screen.getByRole('group', { name: note.title });
            expect(line.getAttribute('data-insight')).toBe(note.id);
            expect(within(line).getByTitle(mark)).toBeDefined();
            expect(within(line).getByText(note.title)).toBeDefined();
            const list = within(line).queryByRole('list', { name: 'Inserters' });
            expect(list === null ? [] : within(list).getAllByRole('listitem').map(chip => chip.textContent)).toEqual(chips);
            // a chip here is no button: the results have no step to the inserter's row
            expect(within(line).getAllByRole('button').map(button => button.textContent)).toEqual(['Details']);
            // the rest is in the window: no card, no "Why?", none of the engine's sentences on the page
            expect(screen.queryByRole('button', { name: 'Why?' })).toBeNull();
            expect(container.textContent).not.toContain(note.what);
            expect(container.querySelector('table')).toBeNull();
            unmount();
        }
    });

    it('opens the window from Details: the table first, then what, why and the explanation, as the engine words them', async () => {
        const note = NOTES.dropsLand;
        const { user } = show(<InsightsPanel insights={[note]} />);
        await user.click(within(screen.getByRole('group', { name: note.title })).getByRole('button', { name: 'Details' }));
        const window = screen.getByRole('dialog', { name: note.title });
        const table = within(window).getByRole('table', { name: `${note.title} table` });
        expect(within(table).getAllByRole('columnheader').map(cell => cell.textContent)).toEqual(note.table.columns);
        expect(within(table).getAllByRole('row')).toHaveLength(3);
        const terms = within(window).getAllByRole('term');
        expect(terms.map(term => term.textContent)).toEqual(['What', 'Why', 'Explanation']);
        // the table stands before the words
        expect(table.compareDocumentPosition(terms[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(within(window).getByText(note.what)).toBeDefined();
        expect(within(window).getByText(note.why)).toBeDefined();
        expect(within(window).getByText(note.explanation)).toBeDefined();
        // The window has one title. The table carries its own accessible caption.
        expect(within(window).getAllByText(note.title, { exact: true })).toHaveLength(1);
    });

    it('gives a note without a table its words alone, and leaves out a part the engine leaves empty', async () => {
        const note = { ...NOTES.backpressureLoss, why: '' };
        const { user } = show(<InsightsPanel insights={[note]} />);
        await user.click(screen.getByRole('button', { name: 'Details' }));
        const window = screen.getByRole('dialog', { name: note.title });
        expect(within(window).queryByRole('table')).toBeNull();
        expect(within(window).getAllByRole('term').map(term => term.textContent)).toEqual(['What', 'Explanation']);
        expect(within(window).getByText(note.explanation)).toBeDefined();
    });

    it('closes the window on Escape and gives the focus back to Details', async () => {
        const { user } = show(<InsightsPanel insights={[NOTES.wakeUps]} />);
        const details = screen.getByRole('button', { name: 'Details' });
        await user.click(details);
        expect(screen.getByRole('dialog', { name: NOTES.wakeUps.title })).toBeDefined();
        await user.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        await waitFor(() => expect(document.activeElement).toBe(details));
    });

    it('lists the lines in the order the engine gives the notes', () => {
        show(<InsightsPanel insights={[NOTES.wakeUps, NOTES.backpressureLoss, NOTES.dropsLand]} />);
        expect(screen.getAllByRole('group').map(line => line.getAttribute('aria-label')))
            .toEqual([NOTES.wakeUps.title, NOTES.backpressureLoss.title, NOTES.dropsLand.title]);
    });

});

describe('where the swings a clock moved can go', () => {
    const options: ShiftOptionsView = {
        moved: 'output-swing', chosenIndex: 1, chosenShiftTicks: -4, movedDescription: 'the output swing', plannedTicks: null,
        rows: [{ index: 1, shifts: [-8, -4, 0, 4].map(shift_ticks => ({ shift_ticks, holds: shift_ticks !== 4 })) }],
        earliest: { shift_ticks: -8, is_search_limit: true, notes: [] }, latest: { shift_ticks: 0, is_search_limit: false, notes: ['Machine 2 is at its insertion limit'] },
    };

    const details = (shift_options: ShiftOptionsView) => show(<DetailsPanel insights={[]} shift_options={shift_options} swing_backoff_report={null} fuel_view={null} />);

    it('is one line with an information mark; its window holds the picture first, then the words', async () => {
        const { user, container } = details(options);
        const line = screen.getByRole('group', { name: 'Where the output swing can go' });
        expect(within(line).getByTitle('Information')).toBeDefined();
        expect(container.textContent).not.toContain('Earliest that works');
        expect(container.textContent).not.toContain('Nothing stands out');
        await user.click(within(line).getByRole('button', { name: 'Details' }));
        const window = screen.getByRole('dialog', { name: 'Where the output swing can go' });
        const picture = window.querySelector('[data-shift-chart]')!;
        const words = within(window).getByText(/^This clock moves the output swing/);
        expect(picture.compareDocumentPosition(words) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(within(window).getByText(/Earliest that works/)).toBeDefined();
        expect(within(window).getByText('• Machine 2 is at its insertion limit')).toBeDefined();
    });

});

it('names the qualified item in a details table and its accessible title', async () => {
    const label = 'Uncommon iron plate';
    const table = { columns: ['Item'], rows: [[label]] };
    const insight: ClockInsight = {
        id: 'lanes-exactly-full', scope: 'clock', title: `Lane carries ${label}`,
        what: '', why: '', explanation: '', table,
    };
    const { user } = show(<InsightsPanel insights={[insight]} />, { names: names({ 'iron-plate': 'Iron plate' }) });
    await user.click(screen.getByRole('button', { name: 'Details' }));
    const details = screen.getByRole('table', { name: 'Lane carries Uncommon iron plate table' });
    expect(within(details).getByRole('cell', { name: 'Uncommon iron plate' })).toBeDefined();
    expect(insight.title).toBe('Lane carries Uncommon iron plate');
    expect(table.rows).toEqual([[label]]);
});
