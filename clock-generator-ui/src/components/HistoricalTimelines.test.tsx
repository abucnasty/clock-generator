// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor, within, type BoundFunctions, type queries } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { useState } from 'react';
import type { SerializableEntityStateTransitions, SerializableStateTransitionHistory, SerializableTransferHistory } from 'clock-generator/browser';
import { portableFromSerializable } from 'clock-generator/light';
import { expect, it, onTestFinished, vi } from 'vitest';
import { names, show } from '../test/fixtures';
import { CHART_NAMES } from '../utils/a11yLabels';
import { defaultBuildViewContext, type TimelineViewContext } from '../utils/buildViewContext';
import { StateTransitionTimeline } from './StateTransitionTimeline';
import { TransferHistoryVisualization } from './TransferHistoryVisualization';

// Canvas geometry has its own tests; these read the rows' names and tooltips, and drive the controls above them.
function entity(type: SerializableEntityStateTransitions['entity_type'], statuses: string[]): SerializableEntityStateTransitions {
    return { entity_id: `${type}:1`, entity_type: type, label: `${type} one`, items: ['iron-plate'], initial_status: statuses[0], initial_factorio_state: 'working', factorio_states: [],
        transitions: statuses.map((status, index) => ({ tick: index * 10, duration_ticks: 10, from_status: status, to_status: status, reason: 'test transition' })) };
}
const history: SerializableStateTransitionHistory = { total_duration_ticks: 40, entities: [
    entity('machine', ['WORKING', 'OUTPUT_FULL']), entity('inserter', ['PICKUP', 'TARGET_FULL']), entity('drill', ['WORKING', 'DISABLED']),
] };
const ROWS = ['machine one', 'inserter one', 'drill one'];
const GAME_NAMES = names({ 'iron-plate': 'Iron plate', 'copper-plate': 'Copper plate', 'stack-inserter': 'Stack inserter' });
const timeline = (): TimelineViewContext => defaultBuildViewContext().timeline;

/** The timeline as the page holds it: the options it changes come back to it */
function showStates(changes: Partial<TimelineViewContext> = {}, data = history) {
    const columns = portableFromSerializable(data);
    const onOptionsChange = vi.fn<(options: TimelineViewContext) => void>();
    function Page() {
        const [options, setOptions] = useState({ ...timeline(), ...changes });
        return <StateTransitionTimeline stateTransitionHistory={columns} options={options} onOptionsChange={next => { onOptionsChange(next); setOptions(next); }} />;
    }
    return { ...show(<Page />, { names: GAME_NAMES }), options: () => onOptionsChange.mock.lastCall![0] };
}

/** What a pointer resting on `element` is told: the open tooltip that names it, or the box it is in */
async function tooltipOf(user: UserEvent, element: Element) {
    const describes = (tooltip: Element) => screen.queryAllByLabelText(tooltip.textContent!).some(named => named.contains(element));
    await user.hover(element);
    const tooltip = await waitFor(() => {
        const open = screen.getAllByRole('tooltip').find(describes);
        expect(open).toBeDefined();
        return open!;
    });
    const text = tooltip.textContent;
    await user.unhover(element);
    await waitFor(() => expect(describes(tooltip)).toBe(false));
    return text;
}
/** Each row's "Transitions: shown/total", from the tooltip on its name */
async function transitions(user: UserEvent, rows = ROWS) {
    const counts = [];
    // waits for the row to be the only element with its name: a view switch can briefly leave the old one in the page
    for (const row of rows) counts.push((await tooltipOf(user, await waitFor(() => screen.getByText(row)))).match(/Transitions: (\d+\/\d+)/)?.[1]);
    return counts;
}
type Menu = BoundFunctions<typeof queries>;
/** Opens a toolbar menu, works in it and closes it again, as a pointer user does before reading the rows */
async function inMenu(user: UserEvent, name: 'Filter by status' | 'Filter entity types', work: (menu: Menu) => unknown) {
    await user.click(screen.getByRole('button', { name }));
    await work(within(screen.getByRole('menu')));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
}
const ticked = (item: HTMLElement) => (within(item).getByRole('checkbox') as HTMLInputElement).checked;
const groupsIn = (menu: Menu) => menu.getAllByText(/ Statuses$/).map(heading => heading.textContent);
/** The detailed legend's chips for the statuses the tests hide */
const legend = () => screen.getAllByText(/^(Machine: Working|Inserter: Pickup|Drill: Working)/).map(chip => chip.textContent);
/** The rows that show, by their name or their timeline's */
const rowsShown = (chart: Menu = screen) => ROWS.filter(row => chart.queryByText(row) || chart.queryByRole('img', { name: CHART_NAMES.stateTimeline(row, 2) }));

it.each([
    { status: 'Working', nth: 0, kind: 'machine', ticks: [false, true], header: 'Machines (1) · 1/2 transitions', counts: ['1/2', '2/2', '2/2'],
        chips: ['Machine: Working (hidden)', 'Inserter: Pickup', 'Drill: Working'] },
    { status: 'Pickup', nth: 0, kind: 'inserter', ticks: [false], header: 'Inserters (1) · 1/2 transitions', counts: ['2/2', '1/2', '2/2'],
        chips: ['Machine: Working', 'Inserter: Pickup (hidden)', 'Drill: Working'] },
    { status: 'Working', nth: 1, kind: 'drill', ticks: [true, false], header: 'Mining Drills (1) · 1/2 transitions', counts: ['2/2', '2/2', '1/2'],
        chips: ['Machine: Working', 'Inserter: Pickup', 'Drill: Working (hidden)'] },
] as const)('applies the detailed $kind $status filter only to its own entity type', async ({ status, nth, kind, ticks, header, counts, chips }) => {
    const { user, options } = showStates({ viewMode: 'detailed' });
    await inMenu(user, 'Filter by status', async menu => {
        await user.click(menu.getAllByRole('menuitem', { name: status })[nth]);
        // a status of the same name on another type stays shown
        expect(menu.getAllByRole('menuitem', { name: status }).map(ticked)).toEqual(ticks);
    });
    expect(options().statuses).toEqual({ ...timeline().statuses, [kind]: timeline().statuses[kind].filter(shown => shown !== status.toUpperCase()) });
    expect(legend()).toEqual(chips);
    expect(screen.getByText(header)).toBeDefined();
    expect(await transitions(user)).toEqual(counts);
});

it('keeps the detailed statuses hidden on each type as the next type is filtered', async () => {
    const { user, options } = showStates({ viewMode: 'detailed' });
    await inMenu(user, 'Filter by status', async menu => {
        await user.click(menu.getAllByRole('menuitem', { name: 'Working' })[0]);
        await user.click(menu.getByRole('menuitem', { name: 'Pickup' }));
        await user.click(menu.getAllByRole('menuitem', { name: 'Working' })[1]);
        expect(menu.getAllByRole('menuitem', { name: /^(Working|Pickup)$/ }).map(ticked)).toEqual([false, false, false]);
    });
    const { statuses } = timeline();
    const without = (kind: 'machine' | 'inserter' | 'drill', status: string) => statuses[kind].filter(shown => shown !== status);
    expect(options().statuses).toEqual({ ...statuses, machine: without('machine', 'WORKING'), inserter: without('inserter', 'PICKUP'), drill: without('drill', 'WORKING') });
    expect(legend()).toEqual(['Machine: Working (hidden)', 'Inserter: Pickup (hidden)', 'Drill: Working (hidden)']);
    for (const header of ['Machines (1)', 'Inserters (1)', 'Mining Drills (1)']) expect(screen.getByText(`${header} · 1/2 transitions`)).toBeDefined();
    expect(await transitions(user)).toEqual(['1/2', '1/2', '1/2']);
});

it('shares simplified category visibility across types without changing detailed selections', async () => {
    const statuses = { ...timeline().statuses, machine: [] };
    const { user, options } = showStates({ statuses });
    await inMenu(user, 'Filter by status', menu => user.click(menu.getByRole('menuitem', { name: 'Active' })));
    expect(options().statuses).toEqual({ ...statuses, categories: statuses.categories.filter(category => category !== 'ACTIVE') });
    expect(screen.getByText('Active (hidden)')).toBeDefined();
    expect(await transitions(user)).toEqual(['1/2', '1/2', '1/2']);

    await user.click(screen.getByRole('button', { name: 'Detailed' }));
    expect(screen.getByText('Machine: Output Full (hidden)')).toBeDefined();
    expect(await transitions(user, ['machine one'])).toEqual(['0/2']);
});

it('All/None affect all statuses and categories, while entity filters hide matching rows and detailed groups', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => { vi.useRealTimers(); });
    const { container, options } = showStates({ viewMode: 'detailed' });
    const chart = within(container);
    const advance = () => act(async () => { await vi.runOnlyPendingTimersAsync(); });
    const open = async (name: string, work: (menu: Menu) => void) => {
        fireEvent.click(chart.getByLabelText(name));
        const menu = screen.getByRole('menu');
        work(within(menu));
        fireEvent.keyDown(menu, { key: 'Escape' });
        await advance();
        expect(screen.queryByRole('menu')).toBeNull();
    };
    const countRows = async () => {
        const counts = [];
        for (const row of ROWS) {
            const label = chart.getByText(row);
            fireEvent.mouseOver(label);
            await advance();
            const trigger = label.parentElement!;
            const tooltip = document.getElementById(trigger.getAttribute('aria-labelledby') ?? '');
            expect(tooltip?.getAttribute('role')).toBe('tooltip');
            counts.push(tooltip!.textContent.match(/Transitions: (\d+\/\d+)/)?.[1]);
            fireEvent.mouseLeave(label);
            await advance();
            expect(trigger.hasAttribute('aria-labelledby')).toBe(false);
        }
        return counts;
    };
    await open('Filter by status', menu => { fireEvent.click(menu.getByText('None', { selector: 'button' })); });
    expect(Object.values(options().statuses)).toEqual([[], [], [], []]);
    expect(await countRows()).toEqual(['0/2', '0/2', '0/2']);
    await open('Filter by status', menu => {
        expect(groupsIn(menu)).toEqual(['Machine Statuses', 'Inserter Statuses', 'Drill Statuses']);
        fireEvent.click(menu.getByText('All', { selector: 'button' }));
    });
    expect(options().statuses).toEqual(timeline().statuses);
    expect(await countRows()).toEqual(['2/2', '2/2', '2/2']);

    await open('Filter entity types', menu => { fireEvent.click(menu.getByRole('menuitem', { name: 'Inserters' })); });
    await open('Filter by status', menu => expect(groupsIn(menu)).toEqual(['Machine Statuses', 'Drill Statuses']));
    expect(screen.queryByText(/^Inserter: /)).toBeNull();
    expect(rowsShown(chart)).toEqual(['machine one', 'drill one']);
});

it.each(['By Type', 'By Flow'])('uses the same filtered entities when sorted %s', async sort => {
    const { user } = showStates({ filters: { machine: true, inserter: true, drill: false } });
    await user.click(screen.getByRole('button', { name: sort }));
    expect(screen.getByRole('button', { name: sort }).getAttribute('aria-pressed')).toBe('true');
    expect(rowsShown()).toEqual(['machine one', 'inserter one']);
    expect(screen.getByText(/ · 2 entities$/)).toBeDefined();
});

it('retains state row routes, item icons, counts, initial status and accessible canvas names', async () => {
    const row = { ...history.entities[1], source: { entity_id: 'belt:2', entity_type: 'belt' as const, label: 'Input belt' },
        sink: { entity_id: 'machine:3', entity_type: 'machine' as const, label: 'Output machine' } };
    const { user } = showStates({}, { ...history, entities: [row] });
    expect(await tooltipOf(user, screen.getByText('inserter one'))).toBe('inserter oneFrom: Input beltTo: Output machineTransitions: 2/2Initial: Pickup');
    expect(screen.getByRole('img', { name: 'Iron plate' })).toBeDefined();
    // the type's picture is not read out: its row's name says it
    expect(screen.queryByRole('img', { name: 'Stack inserter' })).toBeNull();
    // with its quality pip: a row the saved config does not name is the stack inserter of Legendary quality
    expect(screen.getAllByRole('presentation').map(picture => picture.getAttribute('src'))).toEqual(['/icons/stack-inserter.png', '/images/inserter-preview/badge-legendary.png']);
    expect(screen.getByRole('img', { name: CHART_NAMES.stateTimeline('inserter one', 2) })).toBeDefined();
});

it('retains transfer routes, item icons, totals, ticks and zero-duration transfers', async () => {
    const transfers: SerializableTransferHistory = { total_duration_ticks: 40, entities: [{ entity_id: 'inserter:1', entity_type: 'inserter', label: 'Transfer inserter',
        source: { entity_id: 'belt:2', label: 'Input belt' }, sink: { entity_id: 'machine:3', label: 'Output machine' }, transfers: [
            { item_name: 'iron-plate', start_tick: 0, end_tick: 10, amount: 3 }, { item_name: 'copper-plate', start_tick: 40, end_tick: 40, amount: 4 },
        ] }] };
    const { user } = show(<TransferHistoryVisualization transferHistory={transfers} />, { names: GAME_NAMES });
    const name = screen.getByText('Transfer inserter');
    expect(await tooltipOf(user, name)).toBe('Transfer inserterFrom: Input beltTo: Output machineTotal moved: 7');
    for (const icon of ['Stack inserter', 'Copper plate', 'Iron plate']) expect(screen.getByRole('img', { name: icon })).toBeDefined();
    for (const item of ['Copper plate', 'Iron plate']) expect(screen.getByText(item)).toBeDefined();
    // a transfer's mark has no text or role of its own: it is drawn on the row's chart, beside the row's name
    const tips = [];
    for (const mark of name.parentElement!.parentElement!.nextElementSibling!.children) tips.push(await tooltipOf(user, mark));
    expect(tips).toEqual(['Iron plateAmount: 3Tick 0 → 10Duration: 10 ticks', 'Copper plateAmount: 4Tick 40 → 40Duration: 0 ticks']);
});

it('reaches a transfer\'s mark with the keyboard and tells what the pointer is told', async () => {
    const transfers: SerializableTransferHistory = { total_duration_ticks: 40, entities: [{ entity_id: 'inserter:1', entity_type: 'inserter', label: 'Transfer inserter',
        transfers: [{ item_name: 'iron-plate', start_tick: 0, end_tick: 10, amount: 3 }, { item_name: 'copper-plate', start_tick: 40, end_tick: 40, amount: 4 }] }] };
    const { user } = show(<TransferHistoryVisualization transferHistory={transfers} />, { names: GAME_NAMES });
    const marks = [
        { name: 'Iron plate: amount 3, tick 0 to 10, duration 10 ticks', tip: 'Iron plateAmount: 3Tick 0 → 10Duration: 10 ticks' },
        { name: 'Copper plate: amount 4, tick 40 to 40, duration 0 ticks', tip: 'Copper plateAmount: 4Tick 40 → 40Duration: 0 ticks' },
    ];
    // the page's other stops (the chart's scroll region) come first; the marks follow in the order they are drawn
    const focused: (string | null)[] = [];
    for (let stops = 0; stops < 6 && focused.length < marks.length; stops++) {
        await user.tab();
        const active = document.activeElement!;
        if (active.getAttribute('role') !== 'img') continue;
        focused.push(active.getAttribute('aria-label'));
        expect((await screen.findByRole('tooltip')).textContent).toBe(marks[focused.length - 1].tip);
    }
    expect(focused).toEqual(marks.map(mark => mark.name));
});

it.each([
    ['iron-plate/uncommon', 'Picked up full stack of Uncommon iron plate'],
    ['iron-plate', 'Picked up full stack of iron-plate'],
])('formats the state timeline hover for %s', async (item, expected) => {
    const arm = entity('inserter', ['PICKUP']);
    arm.transitions[0].reason = `Picked up full stack of ${item}`;
    showStates({ viewMode: 'detailed' }, { total_duration_ticks: 10, entities: [arm] });
    const canvas = screen.getByRole('img', { name: CHART_NAMES.stateTimeline(arm.label, 1) });
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 20));
    fireEvent.mouseMove(canvas, { clientX: 30 });
    expect((await screen.findByRole('tooltip')).textContent).toContain(expected);
});
