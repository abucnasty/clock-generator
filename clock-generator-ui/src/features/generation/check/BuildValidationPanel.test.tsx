// @vitest-environment happy-dom
import { itemRef as fixtureItem, recipeRef } from 'clock-generator/light';
import { screen, waitFor, within, render } from '@testing-library/react';
import { BeltPickupSinkError, type InserterCoverageIssue, type OutputTransferSummary } from 'clock-generator/browser';
import { describe, expect, it, vi } from 'vitest';
import { bufferChest, containerChest, drill, infinityChest, inserter, names, show, machine, belt } from '@/test/fixtures';
import { buildValidationIssues, navigateToOutputRouteRepair, outputRouteRepairTarget } from '@/utils/buildValidation';
import type { ChestFormData, InserterFormData, ConfigFormData } from '@/utils/configForm/formData';
import { focusIdOf, focusProblemTarget } from '@/utils/firstProblem';
import { outputChestIssues } from '@/utils/outputChestIssues';
import { BuildValidationPanel } from './BuildValidationPanel';
import { beltBufferForm } from '@/test/beltBufferBuild';
import { CHECK_TEXT } from '@/utils/checkThenGenerate';
import { CheckErrorAlert } from './CheckErrorAlert';
import userEvent from '@testing-library/user-event';
import { MissingInserterAlert } from './MissingInserterAlert';

// an infinity chest at the end of the line that removes nothing
const chest = infinityChest(7, { remove_unfiltered_items: false });
const missing_output: InserterCoverageIssue = { kind: 'missing_output_inserter', machine_id: 7, recipe: { name: 'processing-unit-recycling', quality: 'normal' as const },
    item_name: { name: "advanced-circuit", quality: "normal" }, fix_options: [] };
// what the machine's output facts ask for before coverage has settled
const requested = { kind: 'missing_output_inserter' as const, machine_id: 7, item_name: fixtureItem('advanced-circuit') };
const filtered = [inserter(3, { filters: [{ name: "advanced-circuit", quality: "normal" }], source: { type: 'machine', id: 7 }, sink: { type: 'chest', id: 7 } })];

function issuesOf(chests: ChestFormData[], inserters: InserterFormData[], coverage: InserterCoverageIssue[] = []) {
    const chest_issues = outputChestIssues(chests, inserters, []);
    return { chestIssues: chest_issues, issues: buildValidationIssues({ field_problems: [], coverage, chests, inserters, machines: [{ id: 7 }], chest_issues,
        coverageText: () => 'Missing output route' }) };
}

function panel(chests: ChestFormData[], inserters: InserterFormData[], coverage: InserterCoverageIssue[] = []) {
    const { chestIssues, issues } = issuesOf(chests, inserters, coverage);
    const onEnableRemoval = vi.fn();
    const view = show(<BuildValidationPanel issues={issues} machines={[]} belts={[]} chests={chests} inserters={inserters}
        onApplyFix={vi.fn()} onSwitchType={vi.fn()} onEnableRemoval={onEnableRemoval} onReview={vi.fn()} />);
    return { ...view, chestIssues, issues, onEnableRemoval };
}

it('offers the repair of the issue it is given, for a rocket silo that gets an ingredient of rocket parts', async () => {
    const chests = [containerChest(7, 'rocket-silo')], inserters = [inserter(1, { sink: { type: 'chest', id: 7 } })];
    const issues = buildValidationIssues({ field_problems: [], coverage: [], chests, inserters, machines: [], chest_issues: [{ kind: 'finite', chest: chests[0], index: 4 }], coverageText: () => '' });
    const onSwitchType = vi.fn();
    const { user } = show(<BuildValidationPanel issues={issues} machines={[]} belts={[]} chests={chests} inserters={inserters}
        onApplyFix={vi.fn()} onSwitchType={onSwitchType} onEnableRemoval={vi.fn()} onReview={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Use infinity chest for Rocket silo 7' }));
    expect(onSwitchType).toHaveBeenCalledExactlyOnceWith(4, 'infinity-chest', true);
});

it('renders one named validation panel with one chest error, preserving the repair without nested alerts', async () => {
    // a chest whose removal was never set removes nothing either
    const { user, onEnableRemoval } = panel([infinityChest(7, { remove_unfiltered_items: undefined })],
        [inserter(2, { sink: { type: 'chest', id: 7 } })]);
    const row = screen.getByRole('group', { name: 'Chest 7 needs output removal enabled' });
    expect(screen.getByRole('region', { name: 'Build check' }).contains(row)).toBe(true);
    expect(screen.getByText('1 error')).toBeDefined();
    expect(screen.getAllByText('Chest 7 needs output removal enabled')).toHaveLength(1);
    expect(document.getElementById('validation-issue-chest:7:removal-disabled')).toBe(row);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/Advisory/)).toBeNull();
    await user.click(within(row).getByRole('button', { name: 'Enable Remove unfiltered items for Chest 7' }));
    expect(onEnableRemoval).toHaveBeenCalledExactlyOnceWith(0);
});

it.each([
    { type: 'car', name: 'car' }, { type: 'tank', name: 'tank' }, { type: 'cargo-wagon', name: 'cargo wagon' },
] as const)('says what, why and what to do when two ores share the free slots of a $name', async ({ type, name }) => {
    const slots = type === 'cargo-wagon' ? 40 : 80;
    const chests = [containerChest(2, type, { slot_filters: Array.from({ length: slots - 4 }, (_, index) => ({ slot: index + 1, blocked: true as const })) })];
    const drills = ['iron-ore', 'coal'].map((ore, index) => drill(index + 1, { mined_item_name: fixtureItem(ore), target: { type: 'chest', id: 2 } }));
    const issues = buildValidationIssues({ field_problems: [], coverage: [], chests, drills, inserters: [], machines: [], chest_issues: [], coverageText: () => '' });
    expect(issues).toMatchObject([{ severity: 'warning', blocks_generation: false }]);
    const { user } = show(<BuildValidationPanel issues={issues} machines={[]} belts={[]} chests={chests} inserters={[]}
        onApplyFix={vi.fn()} onSwitchType={vi.fn()} onEnableRemoval={vi.fn()} onReview={vi.fn()} />, { names: names({ 'iron-ore': 'Iron ore', coal: 'Coal' }) });
    await user.click(screen.getByRole('button', { name: 'Details' }));
    const dialog = screen.getByRole('dialog', { name: 'Two ores share the free slots of one container' });
    expect(within(dialog).getAllByRole('term').map(term => term.textContent)).toEqual(['What', 'Why', 'What to do']);
    expect(within(dialog).getAllByRole('definition').map(row => row.textContent)).toEqual([
        `The mining drill for iron ore and the mining drill for coal both drop into the ${name}. 4 of its slots have no filter, so each slot takes the first ore that reaches it.`,
        'A slot holds one kind of item. When one ore fills all free slots, the other ore has no room, and the machine that needs it stops.',
        `In the game, filter slots of the ${name} for iron ore and other slots for coal, then import the build again. You can also set the filters here, under Filtered slots. Or use one container for each ore.`,
    ]);
});

it('says what, why and what to do when inserters bring two items into the free slots of a car', async () => {
    const supplies = ['iron-plate', 'copper-cable'].map((item, index) => infinityChest(index + 3, { item_filter: [{ item_name: fixtureItem(item), request_count: 200 }] }));
    const chests = [containerChest(2, 'car'), ...supplies];
    const machines = [machine(1, { recipe: recipeRef('electronic-circuit') })];
    const inserters = [
        ...supplies.map(({ id }, index) => inserter(index + 1, { source: { type: 'chest', id }, sink: { type: 'chest', id: 2 } })),
        inserter(3, { source: { type: 'chest', id: 2 }, sink: { type: 'machine', id: 1 } }),
    ];
    const issues = buildValidationIssues({ field_problems: [], coverage: [], chests, inserters, machines, belts: [], chest_issues: [], coverageText: () => '',
        getRecipeInfo: () => ({ ingredients: ['iron-plate', 'copper-cable'].map(name => fixtureItem(name)), results: [fixtureItem('electronic-circuit')] }) });
    expect(issues).toMatchObject([{ severity: 'warning', blocks_generation: false }]);
    const { user } = show(<BuildValidationPanel issues={issues} machines={machines} belts={[]} chests={chests} inserters={inserters}
        onApplyFix={vi.fn()} onSwitchType={vi.fn()} onEnableRemoval={vi.fn()} onReview={vi.fn()} />, { names: names({ 'iron-plate': 'Iron plate', 'copper-cable': 'Copper cable' }) });
    await user.click(screen.getByRole('button', { name: 'Details' }));
    const dialog = screen.getByRole('dialog', { name: 'Two items share the free slots of one container' });
    expect(within(dialog).getAllByRole('term').map(term => term.textContent)).toEqual(['What', 'Why', 'What to do']);
    expect(within(dialog).getAllByRole('definition').map(row => row.textContent)).toEqual([
        'Iron plate and copper cable both go into the car. 80 of its slots have no filter, so each slot takes the first item that reaches it.',
        'A slot holds one kind of item. When one item stops for a while, the other can fill all free slots. The first item then has no room when it comes back, and the build does not go back to its rate by itself.',
        'In the game, filter slots of the car for iron plate and other slots for copper cable, then import the build again. You can also set the filters here, under Filtered slots. Or use one container for each item.',
    ]);
});

it.each([
    { to: 'the empty-infinity-chest repair that subsumes a rejected recycler output', chests: [chest],
        inserters: [inserter(3, { source: { type: 'machine', id: 7 }, sink: { type: 'chest', id: 7 } })],
        id: 'chest:7:removal-disabled', row: 'Chest 7 needs output removal enabled',
        repair: 'Enable Remove unfiltered items for Chest 7' },
    { to: 'its own rendered row for an ordinary missing output', chests: [], inserters: [],
        id: 'coverage-issue-missing_output_inserter-7-advanced-circuit-normal', row: 'Missing output route' },
])('routes to $to, leaving fullscreen first', ({ chests, inserters, id, row, repair }) => {
    const { chestIssues, issues } = panel(chests, inserters, [missing_output]);
    expect(issues.map(issue => issue.id)).toEqual([id]);
    const exitFullscreen = vi.fn();
    const navigate = vi.fn(focusProblemTarget);
    expect(navigateToOutputRouteRepair(missing_output, issues, chestIssues, inserters, exitFullscreen, navigate)).toBe(true);
    expect(exitFullscreen).toHaveBeenCalledExactlyOnceWith(false);
    expect(navigate).toHaveBeenCalledExactlyOnceWith({ kind: 'validation-issue', id });
    expect(exitFullscreen.mock.invocationCallOrder[0]).toBeLessThan(navigate.mock.invocationCallOrder[0]);
    expect(document.activeElement).toBe(screen.getByRole('group', { name: row }));
    // the row routed to holds the repair
    if (repair) expect(within(screen.getByRole('group', { name: row })).getByRole('button', { name: repair })).toBeDefined();
});

it('uses rendered chest diagnostics to route an identity-only output request while coverage is pending', () => {
    const { chestIssues, issues } = issuesOf([chest], filtered);
    const exitFullscreen = vi.fn();
    const navigate = vi.fn();
    expect(issues.map(issue => issue.id)).toEqual(['chest:7:removal-disabled']);
    const target = outputRouteRepairTarget(requested, issues, chestIssues, filtered);
    expect(target).toEqual({ kind: 'validation-issue', id: 'chest:7:removal-disabled' });
    expect(focusIdOf(target!)).toBe('validation-issue-chest:7:removal-disabled');
    expect(navigateToOutputRouteRepair(requested, issues, chestIssues, filtered, exitFullscreen, navigate)).toBe(true);
    expect(exitFullscreen).toHaveBeenCalledExactlyOnceWith(false);
    expect(navigate).toHaveBeenCalledExactlyOnceWith({ kind: 'validation-issue', id: 'chest:7:removal-disabled' });
});

it('does not navigate to a chest cause that has no visible validation row', () => {
    const { chestIssues } = issuesOf([chest], filtered);
    const exitFullscreen = vi.fn();
    const navigate = vi.fn();
    expect(chestIssues).toHaveLength(1);
    expect(outputRouteRepairTarget(requested, [], chestIssues, filtered)).toBeNull();
    expect(navigateToOutputRouteRepair(requested, [], chestIssues, filtered, exitFullscreen, navigate)).toBe(false);
    expect(exitFullscreen).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
});

const opening = "No clock can hold this build's target:";
const machine_limit = 'Machine 1 (iron ore recycling) can make at most 720 crafts a second. Lower the target, or add machines or make them faster.';
const inserter_limit = 'Inserters 3, 4, 5 and 6 can bring at most 480 a second of iron ore into the build. Lower the target, or give the machines more inserters.';

it('shows a refusal of two problems as two errors, opened once and with no config path', () => {
    const issues = buildValidationIssues({ field_problems: [], coverage: [], chests: [], inserters: [], machines: [{ id: 1 }], chest_issues: [],
        coverageText: () => '', failure: { message: `${opening} ${machine_limit} ${inserter_limit}`,
            diagnostics: [{ kind: 'refusal', opening, problems: [machine_limit, inserter_limit] }] } });
    show(<BuildValidationPanel issues={issues} machines={[]} belts={[]} chests={[]} inserters={[]}
        onApplyFix={vi.fn()} onSwitchType={vi.fn()} onEnableRemoval={vi.fn()} onReview={vi.fn()} />);
    const panel = screen.getByRole('region', { name: 'Build check' });
    expect(within(panel).getByText('2 errors')).toBeDefined();
    expect(within(panel).getAllByText(opening)).toHaveLength(1);
    const items = within(panel).getAllByRole('group');
    expect(items.map(item => item.textContent)).toEqual([machine_limit, inserter_limit]);
    expect(panel.textContent).not.toMatch(/target output|items per second:/i);
    expect(within(panel).queryByRole('button')).toBeNull();
});

it('names a schema error by the field the player sees and keeps its button to the field', async () => {
    const onReview = vi.fn();
    const issues = buildValidationIssues({ field_problems: [], coverage: [], chests: [], inserters: [], machines: [{ id: 1 }], chest_issues: [],
        coverageText: () => '', failure: { message: 'x', diagnostics: [{ kind: 'field', path: ['setpoint', 'items_per_second'], message: 'Too small' }] } });
    const { user } = show(<BuildValidationPanel issues={issues} machines={[]} belts={[]} chests={[]} inserters={[]}
        onApplyFix={vi.fn()} onSwitchType={vi.fn()} onEnableRemoval={vi.fn()} onReview={onReview} />);
    expect(screen.getByText('Items per Second: Too small')).toBeDefined();
    await user.click(screen.getByRole('button', { name: 'Review setting' }));
    expect(onReview).toHaveBeenCalledExactlyOnceWith({ kind: 'target-rate' });
});

describe('an advisory as one line with a detail window', () => {
    /** Six inserters whose drops the Sidecar marked as side-loading, two tiles before the other belt */
    const side_loaded = [11, 12, 13, 15, 16, 17].map(inserter_id => ({ inserter_id, tiles: 2 }));
    const untested = [{ inserter_id: 1, belt_id: 1, item: fixtureItem('iron-plate'), lane_stack_sizes: [], hand_size: 12, item_stack_size: null }];
    const engine_sentence = 'The inserter (inserter 11) that drops automation science pack drops onto a 2 tile belt buffer that side-loads onto another belt.';
    const none = { field_problems: [], coverage: [], chests: [], inserters: [], machines: [{ id: 1 }], chest_issues: [], coverageText: () => '' };

    function advisories(input: Partial<Parameters<typeof buildValidationIssues>[0]>) {
        const onReviewInserter = vi.fn();
        const onReview = vi.fn();
        const view = show(<BuildValidationPanel issues={buildValidationIssues({ ...none, ...input })} machines={[]} belts={[]} chests={[]} inserters={input.inserters ?? []}
            onApplyFix={vi.fn()} onSwitchType={vi.fn()} onEnableRemoval={vi.fn()} onReview={onReview} onReviewInserter={onReviewInserter} />,
            { names: names({ 'iron-plate': 'Iron plate' }) });
        return { ...view, onReview, onReviewInserter, panel: screen.getByRole('region', { name: 'Build check' }) };
    }

    it('warns about blocked output lanes and groups other belt limits with actions for each reason', async () => {
        const { user, panel, onReviewInserter } = advisories({
            inserters: [inserter(2, { sink: { type: 'belt', id: 4 } }), inserter(5, { sink: { type: 'belt', id: 6 } })],
            output_line_fallbacks: [
                { inserter: 1, copy: 1, kind: null }, { inserter: 3, copy: 1, kind: 'copies-mismatch' },
                { inserter: 5, copy: 1, kind: 'shut-lane' }, { inserter: 2, copy: 2, kind: 'shut-lane' }, { inserter: 2, copy: 1, kind: 'shut-lane' },
            ],
        });
        const title = "Items can't pass on an output belt lane";
        const lines = within(panel).getAllByRole('group');
        expect(lines.map(line => line.getAttribute('aria-label'))).toEqual([title, 'Output belts simulated with less detail']);
        const [line, limits] = lines;
        expect(within(line).getByRole('img', { name: 'Advisory, does not block generation' })).toBeDefined();
        expect(within(line).getAllByRole('button', { name: /Review inserter/ }).map(button => button.getAttribute('aria-label')))
            .toEqual(['Review inserter 2', 'Review inserter 5']);
        await user.click(within(line).getByRole('button', { name: 'Review inserter 2' }));
        expect(onReviewInserter).toHaveBeenCalledExactlyOnceWith(2);
        await user.click(within(line).getByRole('button', { name: 'Details' }));
        const dialog = within(screen.getByRole('dialog', { name: title }));
        expect(dialog.getAllByRole('listitem').map(row => row.textContent)).toEqual([
            'Inserter 2 drops onto Belt 4.', 'Inserter 2 (copy 2) drops onto Belt 4.', 'Inserter 5 drops onto Belt 6.',
        ]);
        expect(dialog.getByText(/Feed the output belt from an open side/)).toBeDefined();
        await user.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        await user.click(within(limits).getByRole('button', { name: 'Details' }));
        expect(screen.getByText(/Match the setpoint's copy count to the blueprint/)).toBeDefined();
    });

    it('shows ground inserters with clickable machines and explains them in Details', async () => {
        const { user, panel, onReview } = advisories({ ground_inserters: [
            { entity_number: 8, name: 'stack-inserter', quality: 'legendary', end: 'drop', chained: true, connected: { list: 'machines', id: 3 } },
            { entity_number: 9, name: 'stack-inserter', end: 'pickup', chained: true, connected: { list: 'machines', id: 1 } },
        ] });
        const title = 'Inserters dropping onto and picking up from the ground were left out';
        const line = within(panel).getByRole('group', { name: title });
        const machines = within(line).getByRole('list', { name: 'Machines' });
        expect(within(machines).getAllByRole('listitem').map(item => item.textContent)).toEqual(['1', '3']);
        await user.click(within(machines).getByRole('button', { name: 'Review machine 3' }));
        expect(onReview).toHaveBeenCalledTimes(1);
        await user.click(within(line).getByRole('button', { name: 'Details' }));
        const details = within(screen.getByRole('dialog', { name: title }));
        expect(details.getByText(/8 \(from Machine 3\): drops onto the ground/)).toBeDefined();
        expect(details.getByText(/9 \(into Machine 1\): picks up from the ground/)).toBeDefined();
        expect(details.getAllByRole('term').map(term => term.textContent)).toEqual(['Why', 'What it can cost', 'What to do']);
        expect(details.getByText(/^Put a chest, belt or machine between the inserters/)).toBeDefined();
    });

    it.each([
        ['drop', 'Inserters dropping onto the ground were left out'],
        ['pickup', 'Inserters picking up from the ground were left out'],
        ['both', 'Inserters dropping onto and picking up from the ground were left out'],
    ] as const)('names the ground actions in Build check when the end is %s', (end, title) => {
        const { panel } = advisories({ ground_inserters: [{ entity_number: 8, name: 'stack-inserter', end, chained: false }] });
        expect(within(panel).getByRole('group', { name: title })).toBeDefined();
    });

    it('shows a side-loaded drop as one line: the kind, a chip for each inserter, Details; the count counts the line', async () => {
        const { user, panel, onReviewInserter } = advisories({ side_loaded_drops: side_loaded });
        expect(within(panel).getByText('1 advisory')).toBeDefined();
        const line = within(panel).getByRole('group', { name: 'Drops onto a belt that side-loads' });
        const chips = within(within(line).getByRole('list', { name: 'Inserters' })).getAllByRole('listitem');
        expect(chips.map(chip => within(chip).getByRole('button').getAttribute('aria-label')))
            .toEqual(['Review inserter 11', 'Review inserter 12', 'Review inserter 13', 'Review inserter 15', 'Review inserter 16', 'Review inserter 17']);
        expect(chips.map(chip => chip.textContent)).toEqual(['11', '12', '13', '15', '16', '17']);
        expect(within(line).getByRole('button', { name: 'Details' })).toBeDefined();
        // the window holds the rest: the line says nothing more, and nothing of the engine's sentence
        expect(panel.textContent).not.toMatch(/belt buffer|Why|What to do|Advisory · does not block/);
        expect(panel.textContent).not.toContain(engine_sentence);
        await user.click(within(line).getByRole('button', { name: 'Review inserter 15' }));
        expect(onReviewInserter).toHaveBeenCalledExactlyOnceWith(15);
    });

    it('opens the window from Details: the drawing from the data, then why, what it can cost and what to do', async () => {
        const { user } = advisories({ side_loaded_drops: [...side_loaded.slice(0, 2), { inserter_id: 4, tiles: 3 }] });
        await user.click(screen.getByRole('button', { name: 'Details' }));
        const window = screen.getByRole('dialog', { name: 'Drops onto a belt that side-loads' });
        // one drawing for each length of the belt to the side-load, with its inserters and its tiles
        expect(within(window).getAllByRole('img').map(drawing => drawing.getAttribute('aria-label'))).toEqual([
            'Inserters 11 and 12 drop onto a belt of 2 tiles that side-loads onto another belt. Other inserters drop onto the other belt further on.',
            'Inserter 4 drops onto a belt of 3 tiles that side-loads onto another belt. Other inserters drop onto the other belt further on.',
        ]);
        expect(within(window).getByText('11, 12')).toBeDefined();
        expect(within(window).getByText('2 tiles')).toBeDefined();
        expect(within(window).getByText('3 tiles')).toBeDefined();
        const terms = within(window).getAllByRole('term').map(term => term.textContent);
        expect(terms).toEqual(['Why', 'What it can cost', 'What to do']);
        expect(within(window).getByText(/^The simulator counts only the room on the short belt\./)).toBeDefined();
        expect(within(window).getByText(/^Give each drop a belt of its own/)).toBeDefined();
        // the line's words are the window's name, and not said again in it
        const body = window.querySelector('.MuiDialogContent-root')!.textContent!;
        expect(body).not.toContain('Drops onto a belt that side-loads');
        expect(body).not.toContain('belt buffer');
    });

    it('names only the unmapped copies for each inserter in Details', async () => {
        const { user, panel } = advisories({
            side_loaded_drops: [{ inserter_id: 2, tiles: 4, unmapped_copies: [2, 3] }, { inserter_id: 5, tiles: 4, unmapped_copies: [1] }],
        });
        const line = within(panel).getByRole('group', { name: 'Side loads not simulated' });
        expect(within(line).getAllByRole('listitem').map(chip => chip.textContent)).toEqual(['2', '5']);
        await user.click(within(line).getByRole('button', { name: 'Details' }));
        const window = within(screen.getByRole('dialog', { name: 'Side loads not simulated' }));
        expect(window.getAllByRole('listitem').map(row => row.textContent)).toEqual(['Inserter 2, copies 2, 3', 'Inserter 5, copy 1']);
        expect(window.getAllByRole('term').map(term => term.textContent)).toEqual(['Why', 'What to do']);
        expect(window.getByText('The saved build leaves out these belt routes.')).toBeDefined();
        expect(window.getByText('Check the clock in Factorio.')).toBeDefined();
    });

    it('closes the window on Escape and gives the focus back to Details', async () => {
        const { user } = advisories({ side_loaded_drops: side_loaded });
        const details = screen.getByRole('button', { name: 'Details' });
        await user.click(details);
        expect(screen.getByRole('dialog')).toBeDefined();
        await user.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        await waitFor(() => expect(document.activeElement).toBe(details));
    });

    it('stacks two kinds as two lines, in the order of the check, and counts two', async () => {
        const { user, panel } = advisories({ side_loaded_drops: side_loaded, pickups_not_tested: untested });
        expect(within(panel).getByText('2 advisories')).toBeDefined();
        expect(within(panel).getAllByRole('group').map(line => line.getAttribute('aria-label'))).toEqual(['Belt pickup not tested', 'Drops onto a belt that side-loads']);
        const pickup = within(panel).getByRole('group', { name: 'Belt pickup not tested' });
        expect(within(pickup).getAllByRole('listitem').map(chip => chip.textContent)).toEqual(['1']);
        await user.click(within(pickup).getByRole('button', { name: 'Details' }));
        const window = screen.getByRole('dialog', { name: 'Belt pickup not tested' });
        expect(within(window).getByText('Inserter 1 picks up iron plate from belt 1 with a 12-item hand.')).toBeDefined();
        // the engine's words say why and what it can cost, and nothing of what to do
        expect(within(window).getAllByRole('term').map(term => term.textContent)).toEqual(['Why', 'What it can cost']);
        expect(within(window).getByText('The timing of this belt pickup is not tested in the game.')).toBeDefined();
        expect(within(window).getByText('The clock may not match the game.')).toBeDefined();
    });

    it('shows drops over one side of a belt as a line with its inserters, and the whole warning in the window', async () => {
        const text = 'The inserters drop 1.08 times what the iron gear wheel lane (lane 1 of belt 2) carries (130 a second, of 120). '
            + 'This is only a warning. Put some of them on the other side of the belt.';
        const { user, panel } = advisories({ side_overfilled: { text, inserters: [2, 4] } });
        const line = within(panel).getByRole('group', { name: 'Inserters drop more than one side of a belt carries' });
        expect(within(line).getAllByRole('listitem').map(chip => chip.textContent)).toEqual(['2', '4']);
        await user.click(within(line).getByRole('button', { name: 'Details' }));
        expect(within(screen.getByRole('dialog', { name: 'Inserters drop more than one side of a belt carries' })).getByText(text)).toBeDefined();
    });

    it('shows the other kinds as lines too, with their inserters or machines as chips and their words in the window', async () => {
        const shared = 'If the 3 copies share the iron plate lane (lane 1 of belt 1), they drop 1.46 times what it carries (3 × 48 = 144 a second, of 99). '
            + 'This is only a warning. If each copy has a lane of its own, set the lane to per copy.';
        const gap = 'The 3 copies may drop onto the same iron plate belt (belt 1). Say how far apart they stand to check whether their drops fit between each other.';
        const cannot = (id: number) => `Machine ${id}: cryogenic plant can't craft iron plate. Machines that can: stone furnace. The clock is made as configured, but the game does not let this machine be set to the recipe.`;
        const { user, panel, onReview } = advisories({ lane_shared_by_copies: shared, lane_shared_by_copies_inserters: [2, 5], copy_gap_needed: gap,
            machine_prototypes: [1, 3].map(machine_id => ({ machine_id, kind: 'recipe-not-made' as const, message: cannot(machine_id) })) });
        expect(within(panel).getByText('3 advisories')).toBeDefined();
        const lines = within(panel).getAllByRole('group');
        expect(lines.map(line => line.getAttribute('aria-label'))).toEqual(['Copies drop more than a shared lane carries', 'Copies may drop onto the same belt', "Machine can't craft its recipe"]);
        expect(within(lines[0]).getAllByRole('listitem').map(chip => chip.textContent)).toEqual(['2', '5']);
        expect(within(lines[1]).queryByRole('list')).toBeNull();
        expect(within(within(lines[2]).getByRole('list', { name: 'Machines' })).getAllByRole('listitem').map(chip => chip.textContent)).toEqual(['1', '3']);
        await user.click(within(lines[2]).getByRole('button', { name: 'Review machine 3' }));
        expect(onReview).toHaveBeenCalledExactlyOnceWith({ kind: 'machine-recipe', machine_id: 3 });
        // the engine's words, whole, in the window and not on the line
        expect(panel.textContent).not.toContain(shared);
        await user.click(within(lines[0]).getByRole('button', { name: 'Details' }));
        expect(within(screen.getByRole('dialog', { name: 'Copies drop more than a shared lane carries' })).getByText(shared)).toBeDefined();
        await user.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        await user.click(within(lines[2]).getByRole('button', { name: 'Details' }));
        const machines = screen.getByRole('dialog', { name: "Machine can't craft its recipe" });
        expect(within(machines).getByText(cannot(1))).toBeDefined();
        expect(within(machines).getByText(cannot(3))).toBeDefined();
    });

    it('leaves the errors and a chest advisory as they are', () => {
        const finite = [bufferChest(7, { item_filter: { name: "iron-gear-wheel", quality: "normal" } })];
        const route = [inserter(2, { stack_size: 1, source: { type: 'machine', id: 3 }, sink: { type: 'chest', id: 7 } })];
        const issues = buildValidationIssues({ ...none, chests: finite, inserters: route,
            chest_issues: outputChestIssues(finite, route, []), scope_refusal: 'Refused', side_loaded_drops: side_loaded });
        show(<BuildValidationPanel issues={issues} machines={[]} belts={[]} chests={finite} inserters={route}
            onApplyFix={vi.fn()} onSwitchType={vi.fn()} onEnableRemoval={vi.fn()} onReview={vi.fn()} />);
        const panel = screen.getByRole('region', { name: 'Build check' });
        expect(within(panel).getByText('1 error · 2 advisories')).toBeDefined();
        // the chest's advice keeps its caption; the line has none
        expect(within(panel).getAllByText('Advisory · does not block generation')).toHaveLength(1);
        expect(within(panel).getByText('Refused')).toBeDefined();
        // without a step to the rows, a chip is not a button
        const line = within(panel).getByRole('group', { name: 'Drops onto a belt that side-loads' });
        expect(within(line).getAllByRole('button').map(button => button.textContent)).toEqual(['Details']);
    });
});

it('points at each inserter the engine refuses (#650): one button per named inserter, to its row', async () => {
    const refusal = new BeltPickupSinkError([
        { inserter_id: 3, belt_id: 4, sink: { type: 'chest', id: 2 } },
        { inserter_id: 5, belt_id: 3, sink: { type: 'chest', id: 1 } },
    ]);
    const message = 'Inserters 3 and 5 take from a belt and drop into something a belt pickup cannot drop into: Inserter 3 takes from Belt 4 and drops into Chest 2; '
        + 'Inserter 5 takes from Belt 3 and drops into Chest 1. A belt pickup can drop into a machine or into a plain chest, and nowhere else, '
        + 'so this build cannot be clocked. Make each of them drop into a machine or into a plain chest.';
    const issues = buildValidationIssues({ field_problems: [], coverage: [], chests: [], inserters: [], machines: [{ id: 1 }], chest_issues: [],
        coverageText: () => '', scope_refusal: refusal.message, scope_refusal_inserters: refusal.inserter_ids,
        failure: { message: refusal.message } });
    const onReviewInserter = vi.fn();
    const { user } = show(<BuildValidationPanel issues={issues} machines={[]} belts={[]} chests={[]} inserters={[]}
        onApplyFix={vi.fn()} onSwitchType={vi.fn()} onEnableRemoval={vi.fn()} onReview={vi.fn()} onReviewInserter={onReviewInserter} />);
    expect(screen.getAllByText(refusal.message)).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: /^Review inserter / }).map(button => button.textContent))
        .toEqual(['Review inserter 3', 'Review inserter 5']);
    await user.click(screen.getByRole('button', { name: 'Review inserter 5' }));
    expect(onReviewInserter).toHaveBeenCalledExactlyOnceWith(5);
    expect(refusal.message).toBe(message);
});

it('has no inserter review action for a plain Check refusal with no live IDs', () => {
    const message = 'The check failed.';
    const issues = buildValidationIssues({ field_problems: [], coverage: [], chests: [], inserters: [], machines: [], chest_issues: [],
        coverageText: () => '', failure: { message } });
    show(<BuildValidationPanel issues={issues} machines={[]} belts={[]} chests={[]} inserters={[]}
        onApplyFix={vi.fn()} onSwitchType={vi.fn()} onEnableRemoval={vi.fn()} onReview={vi.fn()} onReviewInserter={vi.fn()} />);
    expect(screen.getAllByText(message)).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /^Review inserter / })).toBeNull();
});

describe("Belt-fed infinity chest repairs", () => {
    /** The panel of the build's checks with the given coverage issues, as the page shows it */
    function panel(form: ConfigFormData, coverage: InserterCoverageIssue[], output_transfers?: OutputTransferSummary[]) {
        const chest_issues = outputChestIssues(form.chests, form.inserters, form.belts);
        const issues = buildValidationIssues({ field_problems: [], coverage, chests: form.chests, inserters: form.inserters, machines: form.machines, chest_issues,
            coverageText: () => 'Missing connection' });
        return show(<BuildValidationPanel issues={issues} machines={form.machines} belts={form.belts} chests={form.chests} inserters={form.inserters}
            output_transfers={output_transfers} onApplyFix={vi.fn()} onSwitchType={vi.fn()} onEnableRemoval={vi.fn()} onReview={vi.fn()} />,
        { names: names({ 'iron-plate': 'Iron plate', 'copper-cable': 'Copper cable' }) });
    }

    /** Machine 2, a recycler of copper cable, places its results into chest 1, which takes none of them */
    const recycler = (form: ConfigFormData): ConfigFormData => ({ ...form,
        machines: [...form.machines, machine(2, { recipe: { name: 'copper-cable-recycling', quality: 'normal' as const }, result_target: { type: 'chest', id: 1 } })] });
    const rejected: InserterCoverageIssue = { kind: 'missing_output_inserter', machine_id: 2, recipe: { name: 'copper-cable-recycling', quality: 'normal' as const }, item_name: { name: "copper-cable", quality: "normal" }, fix_options: [] };
    const transfer: OutputTransferSummary = { source: { type: 'machine', id: 2 }, mechanism: 'result-placement', status: 'known', physical_target: { type: 'chest', id: 1 },
        results: [{ item_name: { name: "copper-cable", quality: "normal" }, direct: 'rejected', coverage: 'missing', inserters: [] }] };
    const ENABLE = /Enable “Also remove unfiltered items” on Chest 1/;

    describe('an empty infinity chest that a belt arm fills, in the repairs', () => {

        it('has no repair that turns removal on, as the belt arm into a chest that removes is refused', async () => {
            const { user } = panel(recycler(beltBufferForm()), [rejected], [transfer]);
            // with no other repair, the menu itself is not offered
            const more = screen.queryByRole('button', { name: /Other options|Add destination/ });
            if (more) await user.click(more);
            expect(screen.queryByRole('menuitem', { name: ENABLE })).toBeNull();
            expect(screen.queryByText(ENABLE)).toBeNull();
        });

        it('has the repair where no belt arm fills the chest', async () => {
            const form = recycler(beltBufferForm());
            const { user } = panel({ ...form, inserters: form.inserters.filter(it => it.id !== 1) }, [rejected], [transfer]);
            await user.click(screen.getByRole('button', { name: /Other options|Add destination/ }));
            expect(screen.getByRole('menuitem', { name: ENABLE })).toBeDefined();
        });
    });
});

describe("Check failures", () => {
    vi.stubGlobal('APP_VERSION', '9.9.9');

    it('shows an unexpected error as an internal error, not as a refusal, with the details to copy', () => {
        show(<CheckErrorAlert crashed message="Cannot convert undefined or null to object"
            internal={{ message: 'Cannot convert undefined or null to object', stack: 'TypeError: at f', dataMismatch: false }} />);
        expect(screen.getByText(CHECK_TEXT.internalTitle)).toBeTruthy();
        expect(screen.getByText(CHECK_TEXT.internalText)).toBeTruthy();
        expect(screen.queryByText(CHECK_TEXT.errorTitle)).toBeNull();
        expect(screen.getByTestId('internal-error-details').textContent).toBe('Cannot convert undefined or null to object\nTypeError: at f\nPage version: 9.9.9');
        expect(screen.getByRole('button', { name: CHECK_TEXT.internalCopy })).toBeTruthy();
    });

    it('says so when the game data does not match the generator', () => {
        show(<CheckErrorAlert crashed message="x" internal={{ message: 'x', dataMismatch: true }} />);
        expect(screen.getByText(CHECK_TEXT.internalDataText)).toBeTruthy();
    });

    it('still shows an engine refusal as a refusal', () => {
        show(<CheckErrorAlert message="No clock fits" />);
        expect(screen.getByText(CHECK_TEXT.errorTitle)).toBeTruthy();
        expect(screen.queryByText(CHECK_TEXT.internalTitle)).toBeNull();
    });
});

it('offers receiver removal in Other options and invokes the existing chest update without adding an inserter', async () => {
    const issue: InserterCoverageIssue = { kind: 'missing_output_inserter', machine_id: 7, recipe: { name: 'processing-unit-recycling', quality: 'normal' as const }, item_name: { name: "electronic-circuit", quality: "normal" },
        fix_options: [{ type: 'review_filters', inserter_id: 4, item_name: { name: "electronic-circuit", quality: "normal" } }] };
    const transfer: OutputTransferSummary = { source: { type: 'machine', id: 7 }, mechanism: 'result-placement', status: 'known', physical_target: { type: 'chest', id: 3 },
        results: [{ item_name: issue.item_name, direct: 'rejected', coverage: 'missing', inserters: [] }] };
    const onEnableRemoval = vi.fn(), onApplyFix = vi.fn();
    const chests = [
        { id: 9, _uuid: 'unrelated', type: 'infinity-chest', item_filter: [] },
        { id: 3, _uuid: 'receiver', type: 'infinity-chest', item_filter: [], remove_unfiltered_items: false },
    ] as ChestFormData[];
    render(<MissingInserterAlert issues={[issue]} output_transfers={[transfer]} chests={chests} onEnableRemoval={onEnableRemoval} onApplyFix={onApplyFix} />);
    const user = userEvent.setup();
    const other = screen.getByRole('button', { name: 'Other options…' });
    await user.click(other);
    await user.click(screen.getByRole('menuitem', { name: /Chest 3/ }));
    expect(onEnableRemoval).toHaveBeenCalledExactlyOnceWith(1);
    expect(onApplyFix).not.toHaveBeenCalled();
    // the menu is closed: its button no longer controls one
    expect(other.hasAttribute('aria-controls')).toBe(false);
});

it('keeps a belt repair labeled by belt number when its contents have quality', () => {
    const item = fixtureItem('iron-plate', 'uncommon');
    const issue: InserterCoverageIssue = { kind: 'missing_input_inserter', machine_id: 7, recipe: recipeRef('iron-gear-wheel'),
        item_name: item, fix_options: [{ type: 'existing_connection', endpoint_type: 'belt', endpoint_id: 2, item_name: item }] };
    show(<MissingInserterAlert issues={[issue]} onApplyFix={() => {}}
        belts={[belt(2, { lanes: [{ ingredient: item, stack_size: 1 }, { ingredient: null, stack_size: 1 }] })]} />,
        { names: names({ 'iron-plate': 'Iron plate' }) });
    const action = screen.getByRole('button', { name: /Connect Belt 2.*Uncommon iron plate/i });
    expect(within(action).getByText('Belt 2')).toBeDefined();
    expect(action.querySelector('img[src$="/badge-uncommon.png"]')).not.toBeNull();
});

it('uses a pip and keeps the full hover name in the missing inputs and outputs', () => {
    const item = fixtureItem('iron-plate', 'uncommon');
    const issue = { machine_id: 7, recipe: recipeRef('iron-gear-wheel'), item_name: item, fix_options: [] };
    show(<MissingInserterAlert issues={[
        { ...issue, kind: 'missing_input_inserter' },
        { ...issue, kind: 'missing_output_inserter' },
    ]} onApplyFix={() => {}} />, { names: names({ 'iron-plate': 'Iron plate' }) });
    const group = screen.getByRole('group', { name: 'Missing connections for Machine 7' });
    for (const side of ['In', 'Out']) {
        const row = within(group).getByText(side).parentElement!;
        expect.soft(row.querySelector('img[src$="/badge-uncommon.png"]')).not.toBeNull();
        expect.soft(within(row).queryByText('Iron plate')?.getAttribute('aria-hidden')).toBe('true');
        expect(within(row).getByTitle('Uncommon iron plate (iron-plate)').textContent).toContain('Uncommon iron plate');
    }
});

it('offers to put a missing ingredient on the empty lane of a belt that feeds the machine', async () => {
    const fix = { type: 'fill_empty_lane', belt_id: 2, item_name: fixtureItem('copper-cable') };
    const issue = { kind: 'missing_input_inserter', machine_id: 7, recipe: recipeRef('electronic-circuit'), item_name: fixtureItem('copper-cable'),
        fix_options: [fix] } as unknown as InserterCoverageIssue;
    const onApplyFix = vi.fn();
    render(<MissingInserterAlert issues={[issue]} onApplyFix={onApplyFix} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Add source…' }));
    const choice = screen.getByRole('menuitem', { name: 'Put it on the empty lane of Belt 2' });
    expect(within(choice).getByText(/Updates the belt/)).toBeTruthy();
    await user.click(choice);
    expect(onApplyFix).toHaveBeenCalledExactlyOnceWith(issue, fix);
});
