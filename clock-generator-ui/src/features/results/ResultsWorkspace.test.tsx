// @vitest-environment happy-dom
import {
    estimatePrismClock,
    itemRef as fixtureItem,
    PRISM_1_0_PRICES,
    PRISM_1_0_UNPRICED_ITEMS,
    PRISM_RANKING_MODEL,
    RANKING_MODEL,
    withLongerRun,
    type PrismClockCounts,
    type PrismPartId,
    type PrismUnpricedItemId,
    type RankingModelId,
} from 'clock-generator/light';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Config } from 'clock-generator/browser';
import { oscillatingOf } from '@/test/oscillationFixture';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import { names, pageWidth, show } from '@/test/fixtures';
import { AUTOMATION_240, ELECTROMAGNETIC_330_TWO_SWINGS, MILITARY_240, viewsOf } from '@/test/checkedLanesFixtures';
import { rankOrderOf, recommendedIndexOf } from './recommendedClock';
import { statusOf } from '@/utils/clockSummary';
import { strategyNameOf } from '@/utils/strategyNames';
import { ResultsProvider, ResultsWorkspace } from '@/features/results';
import { useResultsActions, useResultsLog, useResultsState, type ResultsProviderProps as Props } from './useResults';
import { ChangeButtons, NextChanges } from './timing/EnableOverview';
import { closedWindowsOfClock } from 'clock-generator/testing';
import { siloWithoutDrill } from 'clock-generator/test-data';
import { generate } from '@/test/coreGeneration';
import { core_assets } from '@/test/coreWasm';
import { generatedClocks } from '@/test/simulationWorker';
import { buildEnableControlOverride, enableControlDraftOf } from '@/utils/enableControlDraft';
import { ruleProblemsOf } from '@/utils/ruleProblems';
import { cardWarningOf, UNCLOCKED_RECOVERY_UNAVAILABLE } from '@/utils/rateWarning';

const game_names = names({ 'iron-gear-wheel': 'Iron gear wheel', 'copper-plate': 'Copper plate', 'automation-science-pack': 'Automation science pack',
    'accumulator': 'Accumulator', 'supercapacitor': 'Supercapacitor', 'military-science-pack': 'Military science pack' });

type Simulation = Props['simulation'];
const empty: never[] = [];
type FixtureProps = Partial<Pick<Simulation, 'not_made' | 'generation_assumptions' | 'logs' | 'run_stats' | 'generated_for' | 'fuel_view' | 'shift_options' | 'pending_alternatives' | 'skipped_searches' | 'is_running' | 'searched_deeper' | 'pick_gone'>
    & Pick<Props['search'], 'onSearchDeeper'>>;

/** The results of a kept result as the page shows them, with the selection and the workspace's tab kept as the page keeps them */
function Results({ alternatives, recommended_index, initial_index, swing_backoff_report = null, is_running = false, judged_start, fixture, active = true, initial_model = RANKING_MODEL.short_name, onSelect, children = <ResultsWorkspace /> }: {
    children?: ReactNode;
    active?: boolean;
    alternatives: ClockAlternativeView[]; recommended_index: number | null; initial_index: number;
    swing_backoff_report?: Simulation['swing_backoff_report'];
    is_running?: boolean;
    initial_model?: RankingModelId;
    onSelect?: (index: number) => void;
    /** The start the results were made for, in the config they were generated from; none names none */
    judged_start?: 'cold';
    fixture?: FixtureProps;
}) {
    const [selected_index, setSelectedIndex] = useState(initial_index);
    const [display_ranking_model, setDisplayRankingModel] = useState<RankingModelId>(initial_model);
    const config: Config = { setpoint: { item: fixtureItem('automation-science-pack'), items_per_second: 4, copies: 1 },
        machines: [], inserters: [], belts: [], chests: [], ...(judged_start && { overrides: { judged_start } }) };
    const { onSearchDeeper = () => {}, ...simulation_fixture } = fixture ?? {};
    const simulation: Simulation = {
        generated_for: judged_start === undefined ? null
            : { key: JSON.stringify(config), config, item: config.setpoint.item, itemsPerSecond: 4, generatedAt: 0 },
        run_stats: undefined, generation_assumptions: null, is_running, error: null,
        alternatives, display_ranking_model, selectDisplayRankingModel: setDisplayRankingModel,
        selected_alternative_index: selected_index, selectAlternative: (index: number) => { onSelect?.(index); setSelectedIndex(index); }, recommended_index,
        pending_alternatives: empty, find_previews: empty, skipped_searches: empty, not_made: empty, searched_deeper: false, blueprint_string: null,
        fuel_view: null, shift_options: null, swing_backoff_report, logs: empty, clearLogs: () => {},
        stopped_early: false, pick_gone: null, ...simulation_fixture,
    };
    const props: Props = {
        active, simulation, onReviewInserter: undefined,
        install: { open: false, onOpen: () => {}, onClose: () => {} },
        copy: { label: 'Copy blueprint', copied: false, onCopy: () => {} },
        search: { kept_on: false, can_search_deeper: true, blocked_by: null, onSearchDeeper },
        stale: { stale_for: null, changes: empty, can_generate: true, onGenerate: () => {} },
        developer: { tools: false, stream_logs: false, onStreamLogsChange: () => {} },
    };
    return <ResultsProvider {...props}>{children}</ResultsProvider>;
}

/** With its one inserter wired, as the timeline reads it, and nothing else for the install dialog, closed */
const withInstall = (clock: ClockAlternativeView): ClockAlternativeView => ({
    ...clock, stateTransitionHistory: { total_duration_ticks: clock.simulationDurationTicks, entities: [], reasons: [] },
    clockWindows: { 'inserter:1': [{ start: 2, end: 4 }] }, install: { book: false, wiring: [[1]], drills: [], lines: {} } });

function results(alternatives: ClockAlternativeView[], recommended_index: number | null, initial_index: number,
    swing_backoff_report: Simulation['swing_backoff_report'] = null, judged_start?: 'cold', fixture?: FixtureProps) {
    const view = show(<Results alternatives={alternatives.map(withInstall)} recommended_index={recommended_index} initial_index={initial_index} swing_backoff_report={swing_backoff_report} judged_start={judged_start} fixture={fixture} />, { names: game_names });
    return view;
}

afterEach(() => pageWidth(1024));

const rowOf = (id: string) => document.querySelector<HTMLElement>(`[data-rail-clock="${id}"]`)!;
const diagnostics = async (user: ReturnType<typeof results>['user']) => {
    await user.click(screen.getByRole('button', { name: 'Diagnostics' }));
    return screen.getByRole('dialog');
};

describe('the shared timing workspace', () => {
    const views = viewsOf(AUTOMATION_240);
    const index = AUTOMATION_240.selected_index;

    it('updates selection and logs independently while keeping the same action reader', () => {
        const pick = vi.fn(), row = vi.fn(), log = vi.fn();
        function Pick() {
            const { selectAlternative } = useResultsActions();
            pick();
            return <button onClick={() => selectAlternative(1)}>Pick second</button>;
        }
        function Current() { row(useResultsState().selected_alternative_index); return null; }
        function Logs() { log(useResultsLog().logs.length); return null; }
        const readers = <><Pick /><Current /><Logs /></>;
        const view = (logs: Simulation['logs']) =>
            <Results alternatives={views} initial_index={0} recommended_index={null} fixture={{ logs }}>{readers}</Results>;
        const { rerender } = show(view(empty));
        fireEvent.click(screen.getByRole('button', { name: 'Pick second' }));
        rerender(view([{ level: 'log', message: 'running', timestamp: 1 }]));
        expect(row.mock.calls).toEqual([[0], [1]]);
        expect(log.mock.calls).toEqual([[0], [1]]);
        expect(pick).toHaveBeenCalledTimes(1);
    });

    it('keeps sampled limits beside Stable and puts the proof in Diagnostics', async () => {
        const stable = views[index];
        const evidence = { first_bin: 2, closing_bin: 7, repeat_ticks: 600, observed_repeats: 1,
            epsilon: 1e-10, drift_per_repeat: 0, ulp_per_repeat: 0, margin: null, margin_below: null, margin_above: null,
            safe_repeats: null, safe_ticks: null, safe_ticks_two_sided: null, safe_ticks_strict: null };
        const long_run = { part: 'long_run', status: 'proved', evidence } as const;
        const proved = { part: 'recovery', loss: 'none', plan_index: 0, status: 'proved', evidence } as const;
        const sampled = { part: 'recovery', loss: 'none', plan_index: 0, status: 'sampled', window_cycles: 40 } as const;
        const clocks: ClockAlternativeView[] = [
            { ...stable, assessment: { ...stable.assessment, proof_ledger: [long_run, proved] } },
            { ...stable, id: 'sampled', assessment: { ...stable.assessment, proof_ledger: [long_run, sampled] } },
            { ...stable, id: 'one-cycle', assessment: { ...stable.assessment, proof_ledger: [long_run, { ...sampled, window_cycles: 1 }] } },
            { ...stable, id: 'from-cache', assessment: { ...stable.assessment, proof_ledger: undefined } },
        ];

        const { user } = results(clocks, null, 0);
        const header = () => within(document.querySelector<HTMLElement>('[data-clock-header]')!);
        expect(header().queryByText(/Proved to repeat/)).toBeNull();
        const dialog = await diagnostics(user);
        expect(within(dialog).getByText('Proved to repeat. Safe for 10 hours and more.')).toBeTruthy();
        await user.click(within(dialog).getByRole('button', { name: 'Close' }));
        const verdict = () => within(document.querySelector<HTMLElement>('[data-clock-header] [data-fact="verdict"]')!);
        expect(verdict().getByTestId('CheckCircleIcon')).toBeTruthy();
        expect(rowOf('sampled').textContent).toContain('Sampled');
        expect(rowOf('sampled').getAttribute('aria-label')).toContain('Held in 40 sampled periods.');
        expect(rowOf('from-cache').textContent).not.toContain('Sampled');
        await user.click(rowOf('sampled'));
        expect(header().getByText('Stable')).toBeTruthy();
        expect(header().getByText('Held in 40 sampled periods. Not proved for longer.')).toBeTruthy();
        expect(verdict().getByTestId('CheckCircleOutlineIcon')).toBeTruthy();
        await user.click(rowOf('one-cycle'));
        expect(header().getByText('Held in 1 sampled period. Not proved for longer.')).toBeTruthy();
        await user.click(rowOf('from-cache'));
        expect(header().queryByText(/Proved to repeat|Not proved for longer/)).toBeNull();
    });

    it('shows Deadlock risk and its sentence for a build without a drill whose rocket silo keeps an item', async () => {
        const made = (await generate(siloWithoutDrill(20), core_assets)).results[0];
        vi.unstubAllGlobals();
        const { selected } = made.at(-1) as { selected: string }, clock = generatedClocks(made).find(it => it.id === selected)!;
        results([clock], null, 0);
        expect(within(document.querySelector<HTMLElement>('[data-clock-header]')!).getByText('Deadlock risk')).toBeTruthy();
        expect(rowOf(clock.id).textContent).toContain('Deadlock risk');
        expect(document.body.textContent).toContain('othing takes copper plate out of rocket silo 1, so it may fill the silo and stop the build.');
    }, 60_000);

    it('shows the same sentence under Underproduces in Diagnostics where every clock falls short', async () => {
        const made = (await generate(siloWithoutDrill(20, { source: { type: 'chest', id: 2 }, sink: { type: 'chest', id: 1 }, prototype: 'stack-inserter', quality: 'legendary', stack_size: 16 }), core_assets)).results[0];
        vi.unstubAllGlobals();
        const clocks = generatedClocks(made), { user } = results(clocks, null, 0);
        expect(clocks.some(clock => clock.assessment.holds)).toBe(false);
        expect(within(document.querySelector<HTMLElement>('[data-clock-header]')!).getByText('Underproduces')).toBeTruthy();
        const dialog = await diagnostics(user);
        expect(within(dialog).getByText('This clock underproduces')).toBeTruthy();
        expect(dialog.textContent).toContain('Deadlock risk: nothing takes copper plate out of rocket silo 1, so it may fill the silo and stop the build.');
    }, 60_000);

    it('shows the current generation total once under the clock list, outside clock details', async () => {
        const clocks = [
            { ...views[index], madeBy: [{ ticks: { prepare: 2, warm_up: 40, judged: 370 }, ms: 1000, clocks: 1 }] },
            { ...views[index], id: 'other', label: 'Other clock',
                madeBy: [{ ticks: { prepare: 0, warm_up: 0, judged: 50 }, ms: 100, clocks: 1 }] },
        ];
        const { user } = results(clocks, 0, 0, null, undefined, {
            run_stats: { ticks: { prepare: 9000, warm_up: 200_000, judged: 3_000_000 }, elapsed_ms: 2500, requests: 9 },
        });
        const line = 'Generation · 3,209,000 ticks in 2.5 s (≈ 1,280,000 UPS)';
        const rail = screen.getByRole('listbox', { name: 'Clocks' });
        expect(rail.nextElementSibling?.textContent).toBe(line);

        await user.click(rowOf('other'));
        expect(screen.getAllByText(line)).toHaveLength(1);
        const dialog = await diagnostics(user);
        await user.click(within(dialog).getByText('Stats for nerds'));
        expect(within(dialog).getByRole('table', { name: 'Clock statistics' }).textContent).toContain('Checking50');
        expect(within(dialog).queryByText(/3,209,000/)).toBeNull();
    });

    it('shows the generation total when counted work made no clocks', () => {
        results([], null, 0, null, undefined, {
            run_stats: { ticks: { prepare: 10, warm_up: 0, judged: 0 }, elapsed_ms: 100, requests: 1 },
        });
        expect(screen.getByRole('listbox', { name: 'Clocks' }).nextElementSibling?.textContent)
            .toBe('Generation · 10 ticks in 0.10 s (≈ 100 UPS)');
    });

    it('says beside the clocks why Backward Scheduling made none, and nothing where it has one', () => {
        const reason = 'Backward Scheduling made no clock: the calculation reached its limit before it found one.';
        const not_made = [{ id: 'backward-scheduling', label: 'Backward Scheduling', reason }];
        const clock = views[index];
        results([clock], null, 0, null, undefined, { not_made });
        expect(screen.getByText(reason)).toBeTruthy();
        cleanup();
        results([{ ...clock, strategy: { ...clock.strategy!, id: 'backward_scheduling' } }], null, 0, null, undefined, { not_made });
        expect(screen.queryByText(reason)).toBeNull();
    });

    it('says why a run made no clocks where no enable window of an inserter can open', () => {
        const none = 'This run made no clocks. Check the build or generate again.';
        const reason = (ticks: number) => `Inserter 1 cannot open in ${ticks} ticks.`;
        const entry = (ticks: number) => ({ id: `${ticks}`, label: 'Clock', reason: reason(ticks), closed_window_cycle_ticks: ticks });
        const other = { id: 'other', label: 'Clock', reason: 'Another reason.' };
        const fixture = { generation_assumptions: { startDependenceRequested: false, complete: true } as never };
        results([], null, 0, null, undefined, { ...fixture, not_made: [other] });
        expect(screen.getByText(none)).toBeTruthy();
        cleanup();
        results([], null, 0, null, undefined, { ...fixture, not_made: [entry(72), entry(216), other, entry(144)] });
        expect(screen.getByText(reason(216))).toBeTruthy();
        expect(screen.queryByText(none)).toBeNull();
    });

    it.each([['inserter', 'Inserter'], ['drill', 'Drill']] as const)('shows the refusal of windows that the rule editor accepts for an %s and no clock can open', (entity_type, name) => {
        const draft = { ...enableControlDraftOf(), mode: 'CLOCKED' as const, ranges: [{ start: '140', end: '150' }] };
        expect(ruleProblemsOf(draft, { entity_type, id_prefix: 'p' })).toEqual([]);
        const row = { id: 3, overrides: { enable_control: buildEnableControlOverride(draft) } };
        const config = { inserters: entity_type === 'inserter' ? [row] : [], drills: { configs: entity_type === 'drill' ? [row] : [] } };
        const { reason, window_cycle_ticks } = closedWindowsOfClock(config as unknown as Config, { ticks: 132 })!;
        results([], null, 0, null, undefined, { generation_assumptions: { startDependenceRequested: false, complete: true } as never,
            not_made: [{ id: 'one', label: 'Clock', reason, closed_window_cycle_ticks: window_cycle_ticks }] });
        expect(screen.getByText(`${name} 3 has its own enable windows, but none of them can open in the period of 132 ticks: `
            + 'set a window within ticks 0 to 131, or remove the enable windows.')).toBeTruthy();
    });

    it('starts on enable windows', () => {
        results(views, index, index);
        expect(screen.getByRole('button', { name: 'Enable windows' }).getAttribute('aria-pressed')).toBe('true');
        expect(document.querySelector('[data-diagnostics]')).toBeNull();
        expect(screen.queryByText('All checks passed')).toBeNull();
        expect(document.querySelector('[data-test-chip]')).toBeNull();
    });

    it('steps to inclusive window starts and the first disabled tick, and back', async () => {
        const { user } = results(views, index, index);
        const next = screen.getByRole('button', { name: 'Next enable change' });
        const prev = screen.getByRole('button', { name: 'Previous enable change' });
        const tick = () => screen.getByRole('slider').getAttribute('aria-valuenow');
        expect(prev.hasAttribute('disabled')).toBe(true);
        await user.click(next);
        expect(tick()).toBe('2');
        expect(document.querySelector('[data-on-now] [title]')?.getAttribute('title')).toContain('Inserters 1');
        await user.click(next);
        expect(tick()).toBe('5');
        expect(next.hasAttribute('disabled')).toBe(true);
        await user.click(prev);
        expect(tick()).toBe('2');
    });

    it('opens stable shared lanes from the header', async () => {
        const { user } = results(views, index, index);
        const dialog = await diagnostics(user);
        expect(within(dialog).getByRole('table', { name: 'Shared lanes' })).toBeTruthy();
        expect(dialog.textContent).not.toContain(views[index].checkedLanes!.line.sentence);
    });

    it('shows the selected lane cause once in the dialog', async () => {
        const at = views.findIndex(view => view.id === 'euclidean_swings');
        const { user } = results(views, index, at);
        const dialog = await diagnostics(user);
        expect(dialog.querySelectorAll('[data-cause-headline]')).toHaveLength(1);
        expect(dialog.querySelector('[data-cause-headline]')!.textContent).toBe(views[at].checkedLanes!.cause!.headline.text);
    });

    it('keeps shared-lane pictures behind diagnostics for an unstable recommendation', async () => {
        const result = ELECTROMAGNETIC_330_TWO_SWINGS;
        const clocks = viewsOf(result);
        const { user } = results(clocks, result.selected_index, result.selected_index);
        const cause = clocks[result.selected_index].checkedLanes!.cause!.headline.text;
        expect(screen.queryByText('All checks passed')).toBeNull();
        expect(document.querySelector('[data-failing-test="all-copies"]')!.textContent).toContain(cause);
        expect(document.querySelector('[data-picture]')).toBeNull();
        const dialog = await diagnostics(user);
        expect(dialog.textContent).toContain(cause);
        expect([...dialog.querySelectorAll('[data-picture]')].map(picture => picture.getAttribute('data-picture')))
            .toEqual(['copies', 'window-cycles']);
    });

    it('puts the unstable note after the pipeline and exposes the other notes separately', async () => {
        const clocks = viewsOf(MILITARY_240);
        const at = clocks.findIndex(view => view.id === 'takt_batches_observed_swings_4');
        const { user } = results(clocks, MILITARY_240.selected_index, at);
        const dialog = await diagnostics(user);
        const [tests, first] = dialog.querySelectorAll('[data-diagnostics] > *');
        expect(tests.hasAttribute('data-test-pipeline')).toBe(true);
        expect(first.getAttribute('data-insight')).toBe('unstable');
        expect(dialog.querySelectorAll('[data-insight="unstable"]')).toHaveLength(1);
        expect(dialog.querySelector('[data-insight="wake-ups"]')).not.toBeNull();
    });

    it('copies the plan difference from Diagnostics without duplicating it in Notes or covering the timeline', async () => {
        const at = views.findIndex(view => view.id === 'takt_batches_observed');
        const swings = views[at].insights.find(insight => insight.id === 'plan-versus-clock')!;
        const { user } = results(views, index, at);
        expect(screen.queryByRole('button', { name: 'Read this as text' })).toBeNull();
        const dialog = await diagnostics(user);
        await user.click(within(dialog).getByRole('button', { name: 'Copy report' }));
        const report = await navigator.clipboard.readText();
        expect(report).toContain(swings.what);
        expect(report).not.toContain('The Timeline tab shows both runs');
        expect(dialog.querySelectorAll('[data-insight="plan-versus-clock"]')).toHaveLength(1);
        const comparison = dialog.querySelector('[data-diagnostics] [data-insight="plan-versus-clock"]')!;
        expect(comparison.textContent).toBe('Some inserters drop items at different ticks than planned. See the report for details.');
        expect(dialog.textContent).not.toContain(swings.what);
    });

    it('keeps exact drop ticks in the report without adding a chart or table to Diagnostics', async () => {
        const clock = views.find(view => view.id === 'takt_batches_observed')!;
        const insights = clock.insights.map(note => note.id !== 'plan-versus-clock' ? note : {
            ...note,
            swing_comparison: { window_cycle_ticks: 72, inserters: [
                { label: 'Inserter 1', planned: [7, 18], clocked: [33, 51] },
                { label: 'Inserter 2', planned: [], clocked: [22] },
            ] },
            table: { columns: ['Inserter', 'Plan drops at', 'Blueprint clock drops at'], rows: [['Inserter 1', '7, 18', '33, 51']] },
        });
        const { user } = results([{ ...clock, insights }], null, 0);
        const dialog = await diagnostics(user);
        expect(dialog.querySelector('[data-insight="plan-versus-clock"]')!.querySelector('svg, table, button')).toBeNull();
        await user.click(within(dialog).getByRole('button', { name: 'Copy report' }));
        const report = await navigator.clipboard.readText();
        expect(report).toContain('Inserter 1 · Planned drops: 7, 18 · Simulated drops: 33, 51');
        expect(report).toContain('Inserter 2 · Planned drops: none · Simulated drops: 22');
        expect(report).not.toContain('The Timeline tab shows both runs');
    });
});

describe('the list of clocks in place of the workspace\'s clock selector', () => {
    const military = viewsOf(MILITARY_240);
    const recommended = MILITARY_240.selected_index;

    /** The military clocks with clock `at` made to have `status`, as statusOf reads it */
    const withStatus = (at: number, status: string): ClockAlternativeView[] => military.map((view, index) => {
        if (index !== at) return view;
        const off = (rate_off_target: number, verdict: string) => ({ ...view, verdict, ranking: { ...view.ranking, meets_target_rate: false, rate_off_target },
            assessment: { ...view.assessment, items_per_second: view.assessment.items_per_second + rate_off_target } });
        switch (status) {
            case 'Underproduces': return off(-48, 'unstable') as ClockAlternativeView;
            case 'Overproduces': return off(12, 'unstable') as ClockAlternativeView;
            case 'No recovery': return { ...view, verdict: 'no recovery', assessment: { ...view.assessment,
                disturbance_trial: { survives: false, broken_by: ['an input stops arriving'], recovered_after_window_cycles: null } } } as ClockAlternativeView;
            case 'Error': return { ...view, assessment: { ...view.assessment, disturbance_trial: null } } as ClockAlternativeView;
            case 'Start-dependent': return { ...view, verdict: 'unstable', assessment: { ...view.assessment,
                start_dependence: { verdict: 'start-dependent', expected_output_items: 240, starts: [] } } } as ClockAlternativeView;
            default: return view;
        }
    });
    it('separates clocks holding rate from off-target clocks and browses in visible order', async () => {
        const clocks = [military[0], { ...withStatus(0, 'Underproduces')[0], id: 'low' },
            { ...withStatus(0, 'No recovery')[0], id: 'holds' }];
        const { user } = results(clocks, 0, 0);
        const rail = screen.getByRole('listbox', { name: 'Clocks' });
        expect([...rail.querySelectorAll('[role="group"]')].map(group => group.getAttribute('aria-label')))
            .toEqual(['Stable', 'Holds rate · no recovery', 'Does not hold rate']);
        expect(within(rail).getAllByRole('option')).toEqual([rowOf(clocks[0].id), rowOf('holds'), rowOf('low')]);
        const order = rankOrderOf(clocks);
        for (const [index, clock] of clocks.entries()) {
            expect(rowOf(clock.id).getAttribute('aria-label')).toContain(`Rank ${order.indexOf(index) + 1}:`);
        }
        await user.click(rowOf(clocks[0].id));
        await user.keyboard('{ArrowDown}');
        expect(rowOf('holds').getAttribute('aria-selected')).toBe('true');
        await user.keyboard('{ArrowUp}');
        expect(rowOf(clocks[0].id).getAttribute('aria-selected')).toBe('true');
    });

    it('omits empty sections and groups mixed caveats together', () => {
        results([withStatus(0, 'No recovery')[0], { ...withStatus(0, 'Start-dependent')[0], id: 'start' }], 0, 0);
        const groups = within(screen.getByRole('listbox', { name: 'Clocks' })).getAllByRole('group');
        expect(groups.map(group => group.getAttribute('aria-label'))).toEqual(['Holds rate · caveats']);
    });

    it('shows the selected clock without a preview when browsing with the keyboard', async () => {
        const { user } = results(military, recommended, recommended);
        const rail = screen.getByRole('listbox', { name: 'Clocks' });
        const [first, second] = within(rail).getAllByRole('option');

        await user.tab();
        expect(document.activeElement).toBe(screen.getByRole('combobox', { name: 'Ranking model' }));
        await user.tab();
        expect(document.activeElement).toBe(first);
        const preview_on_focus = document.querySelector('[data-rail-preview]');
        await user.keyboard('{ArrowDown}');
        await waitFor(() => expect(document.activeElement).toBe(second));

        expect(within(rail).getByRole('option', { selected: true, name: /^Rank 2:/ })).toBe(second);
        const timing = screen.getByRole('region', { name: 'Selected clock timing' });
        expect(within(timing).getByRole('heading', { level: 2 }).textContent).toBe(second.querySelector('[data-rail-name]')!.textContent);
        expect(document.querySelector('[data-rail-preview]')).toBeNull();
        expect(preview_on_focus).toBeNull();
    });

    it('shows a preview on mouse hover and closes it on leave or arrow navigation', async () => {
        const { user } = results(military, recommended, recommended);
        const first = rowOf(military[recommended].id);
        const preview = () => document.querySelector('[data-rail-preview]');
        await user.tab();
        await user.tab();

        await user.hover(first);
        expect(preview()?.textContent).toContain(strategyNameOf(military[recommended]));
        await user.unhover(first);
        expect(preview()).toBeNull();

        await user.hover(first);
        expect(preview()).not.toBeNull();
        await user.keyboard('{ArrowUp}');
        expect(document.activeElement).toBe(first);
        expect(preview()).toBeNull();

        await user.unhover(first);
        await user.hover(first);
        expect(preview()).not.toBeNull();
        await user.keyboard('{ArrowDown}');
        await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('option', { selected: true })));
        expect(document.activeElement).not.toBe(first);
        expect(preview()).toBeNull();

        // Scrolling the rail with the keys can put a different card under a stationary pointer.
        const selected = screen.getByRole('option', { selected: true });
        fireEvent.pointerOut(first, { pointerType: 'mouse', relatedTarget: selected });
        expect(preview()).toBeNull();
    });

    it.each(['summary', 'a'])('leaves Space to the focused %s', tag => {
        const { container } = results(military, recommended, recommended);
        const target = document.createElement(tag);
        target.setAttribute('href', '#');
        container.appendChild(target);
        expect(target.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))).toBe(true);
    });

    it('selects the clock named in the rail and updates its heading', async () => {
        const { user, container } = results(military, recommended, recommended);
        const other = military.findIndex((_, at) => at !== recommended);
        await user.click(rowOf(military[other].id));
        expect(container.querySelector('[data-clock-name]')!.textContent).toBe(strategyNameOf(military[other]));
        expect(screen.getAllByRole('option', { selected: true })).toEqual([rowOf(military[other].id)]);
    });

    it('says the swings and wakeups of a clock made for a belt, and no belt word; the recommended clock is rank 1', () => {
        expect(military[recommended].beltLabel).toBe('backed-up');
        results(military, recommended, recommended);
        const row = rowOf(military[recommended].id);
        expect(row.querySelector('[data-rail-swings]')!.textContent).toMatch(/^2 in a row, every [\d.,]+t$/);
        expect(row.querySelector('[data-rail-counts]')!.textContent).toContain('634 wk');
        expect(row.getAttribute('aria-label')).toMatch(/^Rank 1:/);
        expect(document.querySelector('[data-clock-rail]')!.textContent).not.toMatch(/Backed up|Moving/);
    });

    it('shows the swings in a row and each period in the swings tile, and keeps window spacing in its tooltip', () => {
        const clock = withInstall(military[recommended]);
        const scheduled: ClockAlternativeView = {
            ...clock, cycleTicks: 108, simulationDurationTicks: 972, roundedWindowCycleTicks: 972,
            outputInserterIds: ['inserter:1'], install: { ...clock.install, wiring: [[1]] },
            clockWindows: { 'inserter:1': Array.from({ length: 18 }, (_, i) => ({ start: i * 54, end: i * 54 })) },
        };
        const { container } = show(<Results alternatives={[scheduled]} recommended_index={0} initial_index={0} />, { names: game_names });
        const card = container.querySelector('[data-clock-header]')!;
        const tile = card.querySelector('[data-header-swings]')!;
        expect(tile.querySelector('dt')!.textContent).toBe('Output swings');
        expect(tile.querySelector('dd')!.textContent).toBe('2 in a row · 18 a period');
        expect(tile.getAttribute('title')).toContain('Each output machine makes 18 output swings a period, 2 in a row. Each output inserter has 18 enable windows a period, one every 54 ticks.');
        expect(card.textContent).not.toContain('enable windows a period');
        const rail = rowOf(clock.id).querySelector('[data-rail-swings]')!;
        expect(rail.textContent).toBe('2 in a row, every 108t');
        expect(rail.parentElement!.textContent).toContain(strategyNameOf(clock));
    });

    it('shows no swing count where none is true of every output machine', () => {
        const { evenOutputSwings, ...uneven } = withInstall(military[recommended]);
        expect(evenOutputSwings).toBe(2);
        const { container } = show(<Results alternatives={[uneven]} recommended_index={0} initial_index={0} />, { names: game_names });
        expect(rowOf(uneven.id).querySelector('[data-rail-swings]')).toBeNull();
        expect(container.querySelector('[data-fact="swings"]')).toBeNull();
        expect(document.body.textContent).not.toMatch(/\d output swings?|in a row/);
    });

    it.each(['Underproduces', 'Overproduces', 'No recovery', 'Error', 'Start-dependent'])('%s: the row says the word once, out loud, and the mark of its status', status => {
        const clocks = withStatus(0, status);
        results(clocks, recommended, 0);
        const row = rowOf(clocks[0].id);
        const spoken = row.getAttribute('aria-label')!;
        expect(spoken.split(status)).toHaveLength(2);
        expect(row.querySelector('[data-status-mark]')!.getAttribute('data-status-mark')).toBe(statusOf(clocks[0]).kind);
        expect(row.querySelector('[data-rail-status]')!.textContent).toBe(status);
        expect(row.querySelector('[data-rail-rate]')!.textContent).not.toBe('');
    });

    it.each([0, 8])('shows fluid results and retains counted feeder activity (%i wakeups/min)', wakeups => {
        const item_clock = military[recommended];
        const fluid_clock: ClockAlternativeView = {
            ...item_clock,
            terminalSwingCount: 0,
            evenOutputSwings: undefined,
            strategy: item_clock.strategy && {
                ...item_clock.strategy, settings: { ...item_clock.strategy.settings, output_count: { kind: 'output_swings', count: 0 } },
            },
            assessment: { ...item_clock.assessment, product_kind: 'fluid', items_per_second: 75, wake_ups_per_minute: wakeups, signals_per_minute: 12 },
        };
        const { container } = results([fluid_clock], 0, 0);
        const card = container.querySelector('[data-clock-header]')!;
        const row = rowOf(fluid_clock.id);
        expect(card.querySelector('[data-fact="rate"]')!.textContent).toContain('75 fluid/s');
        expect(card.querySelector('[data-fact="signals"]')!.textContent).toContain('12/min');
        expect.soft(card.querySelector('[data-header-swings]')).toBeNull();
        expect.soft(row.querySelector('[data-rail-swings]')).toBeNull();
        expect.soft(row.getAttribute('aria-label')).not.toContain('output swings');
        expect.soft(card.querySelector('[data-fact="wakeups"] dd')?.textContent)
            .toBe(wakeups ? `${wakeups}/min` : undefined);
        expect.soft(row.querySelector('[data-rail-wakeups]')?.textContent).toBe(wakeups ? String(wakeups) : undefined);
    });

    it('announces stability without repeating the group label beside every rate', () => {
        results(military, recommended, 0);
        const row = rowOf(military[0].id);
        expect(row.querySelector('[data-rail-swings]')!.textContent).toMatch(/^2 in a row, every [\d.,]+t$/);
        expect(row.getAttribute('aria-label')).toContain('Stable');
        expect(row.querySelector('[data-status-mark]')).toBeNull();
        expect(row.querySelector('[data-rail-status]')).toBeNull();
        expect(row.querySelector('[data-rail-rate]')!.textContent).not.toBe('');
    });
});

describe('clocks that share a name', () => {
    const military = viewsOf(MILITARY_240);
    const byId = (id: string) => military.find(view => view.id === id)!;
    const shared = byId('round_robin_polling_shared');
    const clocks = [byId('round_robin_polling'), shared, { ...shared, id: 'again' }, byId('coordinated_sources')];
    const lineOf = (id: string) => rowOf(id).querySelector<HTMLElement>('[data-rail-distinction]');
    const SHARED = 'shared enable windows · version ';

    it.each([['full', 900], ['compact', 800]])('shows under the name what sets them apart in the %s list', (_, height) => {
        pageWidth(1024, height);
        results(clocks, 0, 0);
        for (const [id, version] of [[shared.id, 1], ['again', 2]] as const) {
            expect(rowOf(id).querySelector('[data-rail-name]')!.textContent).toBe('Round-Robin Polling');
            expect(lineOf(id)?.textContent).toBe(`${SHARED}${version}`);
            expect(lineOf(id)?.title).toBe(`${SHARED}${version}`);
            expect(getComputedStyle(lineOf(id)!).textOverflow).toBe('ellipsis');
        }
        expect(lineOf('round_robin_polling')).toBeNull();
        expect(lineOf('coordinated_sources')).toBeNull();
        expect(rowOf('coordinated_sources').getAttribute('aria-label')).toMatch(/^Rank \d: Coordinated Sources, Period: [\d.,]+ ticks\. Each output machine makes \d+ output swings a period, 2 in a row/);
    });

    it('says it after the name in the card, the large preview, the compare buttons and the Compare menu', async () => {
        const { user } = results(clocks, 0, 0);
        const name = `Round-Robin Polling · ${SHARED}2`;
        const row = rowOf('again');
        expect(row.getAttribute('aria-label')).toMatch(new RegExp(`^Rank \\d: ${name}, Period: [\\d.,]+ ticks\\. Each output machine makes \\d+ output swings a period, 2 in a row`));
        fireEvent.pointerMove(row, { pointerType: 'mouse' });
        await waitFor(() => expect(document.querySelector('[data-rail-preview]')?.textContent).toContain(`· ${name}`));
        await user.click(screen.getByRole('button', { name: 'Compare…' }));
        expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toContainEqual(expect.stringMatching(new RegExp(`^#\\d${name} · 2 output swings in a row$`)));
        await user.keyboard('{Escape}');
        await user.click(within(row).getByRole('button', { name: `Compare ${name} with the selected clock` }));
        expect(within(row).getByRole('button', { name: `Stop comparing ${name}` })).toBeTruthy();
    });
});

describe('the note of a picked clock that is no longer in the list', () => {
    const views = viewsOf(AUTOMATION_240);
    const note = () => document.querySelector('[data-run-notes]')?.textContent;
    const pick_gone = { label: 'Pitch Pickups' };

    it('says that the recommended clock is selected', () => {
        results(views, 0, 0, null, undefined, { pick_gone });
        expect(note()).toBe('Pitch Pickups, the clock you picked, is no longer in the list, so the recommended clock is selected.');
    });

    it('says the first clock is selected without claiming a recommendation when none is recommended', () => {
        results(views, null, 0, null, undefined, { pick_gone });
        expect(note()).toBe('Pitch Pickups, the clock you picked, is no longer in the list, so the first clock is selected.');
        expect(note()).not.toContain('recommended');
    });

    it('asks for another pick when no clock is selected', () => {
        results(views, null, -1, null, undefined, { pick_gone });
        expect(note()).toBe('Pitch Pickups, the clock you picked, is no longer in the list. Pick another clock.');
    });
});

describe('inline comparison', () => {
    const views = viewsOf(AUTOMATION_240);
    const index = AUTOMATION_240.selected_index;
    const other = views.find(view => view.id === 'euclidean_swings')!;
    it('keeps the current tick while replacing its text and steps one tick with the numeric input (22)', async () => {
        const { user } = results(views, index, index);
        const tick = screen.getByLabelText<HTMLInputElement>('Tick');
        await user.click(screen.getByRole('button', { name: 'Step forward one tick' }));
        expect(tick.value).toBe('1');
        await user.clear(tick);
        await user.tab();
        expect(tick.value).toBe('1');
        await user.click(tick);
        await user.keyboard('{ArrowUp}');
        expect(tick.value).toBe('2');
    });
    it('seeks to a five-digit tick and rejects a fractional tick', async () => {
        const { user } = results([{ ...views[index], simulationDurationTicks: 20_000 }], 0, 0);
        const tick = screen.getByLabelText<HTMLInputElement>('Tick');
        await user.clear(tick);
        await user.type(tick, '12345');
        expect(tick.value).toBe('12345');
        expect(screen.getByRole('slider').getAttribute('aria-valuenow')).toBe('12345');
        await user.type(tick, '.5');
        expect(tick.getAttribute('aria-invalid')).toBe('true');
        expect(screen.getByRole('slider').getAttribute('aria-valuenow')).toBe('12345');
    });
    it('overlays a second clock, then clears it from the tick field with Escape', async () => {
        const { user } = results(views, index, index);
        await user.click(rowOf(other.id).querySelector('[data-rail-compare]')!);
        expect(document.querySelector('[data-clock-heading=B]')!.textContent).toContain(strategyNameOf(other));
        expect(rowOf(views[index].id).getAttribute('aria-selected')).toBe('true');
        await user.click(document.querySelector('[data-tick-input]')!);
        await user.keyboard('{Escape}');
        expect(document.querySelector('[data-clock-heading=B]')).toBeNull();
    });
    it('returns focus to the Compare button after Escape and formats swing counts cleanly', async () => {
        const { user } = results(views, index, index);
        const compare = document.querySelector('[data-compare-button]')!;
        await user.click(compare);
        const items = screen.getAllByRole('menuitem');
        expect(items).toHaveLength(views.length - 1);
        for (const item of items) {
            expect(item.textContent).not.toContain('{count');
            expect(item.textContent).toMatch(/\b\d+ output swings? in a row\b/);
        }
        const one_swing = views.find((view, i) => i !== index && view.terminalSwingCount === 1);
        if (one_swing) {
            expect(items.some(item => item.textContent?.includes('1 output swing') && !item.textContent?.includes('1 output swings'))).toBe(true);
        }
        await user.keyboard('{Escape}');
        expect(document.activeElement).toBe(compare);
        expect(screen.queryByRole('menu')).toBeNull();
    });
    it('omits output-swing counts from Compare menu items for fluid builds', async () => {
        const fluid_views = views.slice(0, 2).map(view => ({
            ...view,
            evenOutputSwings: undefined,
            assessment: { ...view.assessment, product_kind: 'fluid' as const },
        }));
        const { user } = results(fluid_views, 0, 0);
        await user.click(document.querySelector('[data-compare-button]')!);
        const [item] = screen.getAllByRole('menuitem');
        expect(item.textContent).not.toMatch(/\bswings?\b/);
        expect(item.textContent).not.toContain('{count');
    });
    it('ends the comparison when the other clock becomes primary', async () => {
        const { user } = results(views, index, index);
        await user.click(rowOf(other.id).querySelector('[data-rail-compare]')!);
        await user.click(rowOf(other.id));
        expect(document.querySelector('[data-clock-heading=B]')).toBeNull();
        expect(rowOf(other.id).getAttribute('aria-selected')).toBe('true');
    });
});

describe('results layout', () => {
    it.each([2560, 1920, 1366, 1280, 900])('keeps one chart at %i and offers a toggle below 1600', width => {
        pageWidth(width);
        results(viewsOf(AUTOMATION_240), AUTOMATION_240.selected_index, AUTOMATION_240.selected_index);
        expect(document.querySelectorAll('[data-timing-chart]')).toHaveLength(1);
        expect(Boolean(document.querySelector('[data-build-toggle]'))).toBe(width < 1600);
        expect(screen.getByRole('button', { name: 'Diagnostics' })).toBeTruthy();
    });
    it('has no rail or chart before generation', () => {
        results([], 0, 0);
        expect(document.querySelector('[data-clock-rail], [data-timing-chart]')).toBeNull();
        expect(screen.getByText('Nothing generated yet. Press Generate to make clocks for your build.')).toBeTruthy();
    });
});

describe('model details in diagnostics', () => {
    const views = viewsOf(AUTOMATION_240);
    const index = AUTOMATION_240.selected_index;
    it('says a back-off that found a swing count that holds inside "Model and tested starts", in plain text, with its details', async () => {
        const report = { triggered: true, initial_terminal_swing_count: 4, stable_terminal_swing_count: 3, initial_attempt: { terminal_swing_count: 4, holds: false, actual_output_items: 320, expected_output_items: 336 }, attempts: [{ terminal_swing_count: 3, holds: true, actual_output_items: 336, expected_output_items: 336 }] };
        const { user } = results(views, index, index, report satisfies Simulation['swing_backoff_report']);
        const fold = (await diagnostics(user)).querySelector<HTMLDetailsElement>('[data-model-assumptions]')!;
        const backoff = fold.querySelector('[data-swing-backoff]')!;
        expect(backoff.textContent).toContain('Swing Backoff Triggered');
        expect(backoff.textContent).toContain('The rate holds at swing count 3, down from 4.');
        expect(backoff.closest('.MuiAlert-root')).toBeNull();
        expect(document.querySelectorAll('[data-swing-backoff]')).toHaveLength(1);
        expect(fold.open).toBe(false);
        fold.open = true;
        await user.click(within(backoff as HTMLElement).getByRole('button', { name: 'View Details' }));
        expect(await screen.findByRole('dialog', { name: 'Swing Backoff Report' })).toBeTruthy();
    });
});

describe('a clock the check of the selected clock did not pass', () => {
    const views = viewsOf(AUTOMATION_240);
    const index = AUTOMATION_240.selected_index;
    const showing = (longer_run: Parameters<typeof withLongerRun>[1]) => views.map((view, at) => at === index ? withLongerRun(view, longer_run) : view);

    it('says in Model and tested starts that the check gave no answer', async () => {
        const said = 'The longer run gave no answer, so this check says nothing about this clock.';
        const { user, unmount } = results(showing({ answer: 'none' }), index, index);
        expect((await diagnostics(user)).querySelector('[data-model-assumptions]')!.textContent).toContain(said);
        unmount();
        const plain = results(views, index, index);
        expect((await diagnostics(plain.user)).textContent).not.toContain(said);
    });

    it('says a refused clock underproduces, with the rate it fell to', async () => {
        const loss = { start: 'full' as const, clock_tick: 3, output_items_per_window_cycle: 9, expected_output_items: 10, items_per_second: 216, rate_off_target: -24 };
        const clocks = showing({ answer: 'falls_short', loss });
        expect(statusOf(clocks[index])).toMatchObject({ kind: 'underproduces', detail: 'makes 216/s of 240/s' });
        expect(cardWarningOf(clocks[index])).toBe('This clock’s output rate differs from the setpoint: it runs at 216/s; requested 240/s in the simulator. '
            + 'This clock does not hold its expected output in the modeled clock checks.');
        const { user } = results(clocks, index, index);
        const text = (await diagnostics(user)).textContent;
        expect(text).toContain('This clock underproduces');
        expect(text).toContain('moved 9 of 10 items a period on average over a long run. The run started with the build full and its output blocked.');
    });
});

describe('judged start', () => {
    it.each(['cold', 'backpressure'] as const)('names the %s start from the generation', async start => {
        const index = AUTOMATION_240.selected_index;
        const { user } = results(viewsOf(AUTOMATION_240), index, index, null, start === 'cold' ? 'cold' : undefined);
        const model = (await diagnostics(user)).querySelector('[data-model-assumptions]')!.textContent!;
        expect(model).toContain(start === 'cold' ? 'Tested from a cold start' : 'Tested from the backpressure start');
        expect(model).toContain('starting states');
    });
});

describe('the list while a run goes', () => {
    it('holds its rows while the run goes, and sorts them by rank when it ends', () => {
        const views = viewsOf(MILITARY_240).map(withInstall);
        const recommended = views[MILITARY_240.selected_index];
        const before = views.filter(view => view !== recommended);
        const at = (clocks: ClockAlternativeView[], is_running: boolean) => <Results alternatives={clocks} recommended_index={recommendedIndexOf(clocks)!}
            initial_index={0} is_running={is_running} />;
        const { rerender } = show(at(before, true), { names: game_names });
        const firstRow = () => document.querySelector<HTMLElement>('[data-clock-rail] [data-rail-clock]')!.dataset.railClock;
        const first = firstRow();
        rerender(at(views, true));
        expect(firstRow()).toBe(first);
        rerender(at(views, false));
        expect(firstRow()).toBe(views[rankOrderOf(views)[0]].id);
        expect(firstRow()).toBe(recommended.id);
    });
});

describe('timing and diagnostics with saved build data', () => {
    const views = viewsOf(AUTOMATION_240);
    const index = AUTOMATION_240.selected_index;

    it('keeps all 24 inserters in a scrollable route that can be expanded', async () => {
        const config: Config = {
            setpoint: { item: { name: "automation-science-pack", quality: "normal" }, items_per_second: 4, copies: 1 },
            machines: [], belts: [], chests: [],
            inserters: Array.from({ length: 24 }, (_, index) => ({
                id: index + 1, source: { type: 'chest', id: 1 }, sink: { type: 'chest', id: 2 }, filters: [{ name: "copper-plate", quality: "normal" }],
            })),
        };
        const clock = { ...views[index], id: 'dense-build' };
        const { user } = results([clock], 0, 0, null, undefined, {
            generated_for: { key: JSON.stringify(config), config, item: config.setpoint.item, itemsPerSecond: 4, generatedAt: 0 },
        });
        const rows = document.querySelector<HTMLElement>('[data-timing-rows]')!;
        expect(getComputedStyle(rows).overflowY).toBe('auto');
        const fold = [...rows.querySelectorAll<HTMLElement>('[data-fold]')].find(button => button.textContent?.includes('2–24'))!;
        expect(fold.getAttribute('aria-expanded')).toBe('false');
        await user.click(fold);
        expect(rows.querySelectorAll('[data-row^="inserter:"]')).toHaveLength(24);
        expect(within(rows).getByText('Inserter 24')).toBeTruthy();
    });

    it('includes the trial counts in the copied clock report', async () => {
        const clock = views.find(view => view.id === 'pitch_pickups')!;
        const trial = clock.assessment.disturbance_trial!;
        const counted = { ...clock, assessment: { ...clock.assessment, disturbance_trial: { ...trial, on_copies: { ...trial.on_copies!, trial_counts: [{
            loss: { kind: 'supply' as const, items: [fixtureItem('copper-plate')] }, planned: 16, run: 16, recovered: 14,
            first_not_recovered: { cut_at: 0, loss_ticks: 1371, until_stopped: false },
        }] } } } };
        const { user } = results([counted], 0, 0);
        await user.click(within(await diagnostics(user)).getByRole('button', { name: 'Copy report' }));
        expect(await navigator.clipboard.readText()).toMatch(/recovers from 14 of 16 copper plate supply stops/i);
    });

    it('reveals fuel and the shift range in Diagnostics and marks the Diagnostics button', async () => {
        const { user } = results(views, index, index, null, undefined, {
            fuel_view: {
                plan: { window_cycle_ticks: 120, merged_clock_ticks: 120, machines: [], inserters: [] },
                run: { window_cycles: 1, durationTicks: 120, fuelSwingsRecorded: false, ranOutOfFuel: false, levels: [], swings: {} },
            },
            shift_options: {
                moved: 'output-swing', chosenIndex: 1, chosenShiftTicks: 0, movedDescription: 'Inserter 1',
                plannedTicks: null, earliest: null, latest: null,
                rows: [{ index: 1, shifts: [{ shift_ticks: 0, holds: true }] }],
            },
        });
        const diag_button = screen.getByRole('button', { name: 'Diagnostics' });
        expect(diag_button.querySelector('[data-diagnostics-indicator]')).toBeTruthy();
        expect(diag_button.getAttribute('aria-description')).toBe('Additional findings');
        expect(diag_button.getAttribute('title')).toMatch(/fuel or swing-backoff/i);
        const dialog = await diagnostics(user);
        expect(within(dialog).getByText('Where the output swing can go')).toBeTruthy();
        await user.click(within(dialog).getByText('Fuel use', { exact: true }));
        expect(within(dialog).getByRole('heading', { name: 'Fuel timeline' })).toBeTruthy();
    });

    it.each([['made', 'Force Output Swings'], ['destroyed', 'Force Input Swings']] as const)('reveals a failed swing backoff and the oscillation chart in Diagnostics (items %s)', async (counts, forced) => {
        const clock = { ...oscillatingOf(views[index]), counts };
        const { user } = results([clock], 0, 0, {
            triggered: true, initial_terminal_swing_count: 3, stable_terminal_swing_count: null,
            initial_attempt: { terminal_swing_count: 3, holds: false, actual_output_items: 11, expected_output_items: 12 },
            attempts: [],
        });
        const diag_button = screen.getByRole('button', { name: 'Diagnostics' });
        expect(diag_button.querySelector('[data-diagnostics-indicator]')).toBeTruthy();
        expect(diag_button.getAttribute('aria-description')).toBe('Additional findings');
        expect(diag_button.getAttribute('title')).toMatch(/fuel or swing-backoff/i);
        const dialog = await diagnostics(user);
        expect(within(dialog).getByText('Swing Backoff Failed')).toBeTruthy();
        expect(dialog.querySelector('[data-oscillation]')).toBeTruthy();
        await user.click(within(within(dialog).getByText('Swing Backoff Failed').closest<HTMLElement>('.MuiAlert-root')!).getByRole('button', { name: 'View Details' }));
        expect((await screen.findByRole('dialog', { name: 'Swing Backoff Failed' })).textContent)
            .toContain(`Lower the setpoint, adjust your build, or set ${forced} in Advanced.`);
    });

    function switchableResults() {
        const alternatives = views.map(withInstall);
        const page = (active: boolean) => <>
            <main tabIndex={-1}>Configure</main>
            <div style={{ display: active ? 'block' : 'none' }}>
                <Results active={active} alternatives={alternatives} recommended_index={index} initial_index={index} />
            </div>
        </>;
        const { rerender } = show(page(true), { names: game_names });
        return {
            configure() {
                rerender(page(false));
                const editor = screen.getByText('Configure');
                editor.focus();
                return editor;
            },
            resume: () => rerender(page(true)),
        };
    }

    it('leaves Configure Escape alone after leaving the Compare menu without a pointer click', () => {
        const { configure, resume } = switchableResults();
        fireEvent.click(document.querySelector('[data-compare-button]')!);
        expect(screen.getByRole('menu')).toBeTruthy();
        const editor = configure();
        const handle = vi.fn();
        editor.addEventListener('keydown', handle);
        fireEvent.keyDown(editor, { key: 'Escape' });
        expect(handle).toHaveBeenCalledOnce();
        expect(document.activeElement).toBe(editor);
        resume();
        expect(screen.queryByRole('menu')).toBeNull();
    });

    it('leaves Configure keys alone while a paused comparison is hidden and restores shortcuts on return', () => {
        const { configure, resume } = switchableResults();
        fireEvent.click(rowOf('euclidean_swings').querySelector('[data-rail-compare]')!);
        const tick = () => document.querySelector<HTMLInputElement>('[data-tick-input]')!.value;
        const comparison = () => document.querySelector('[data-clock-heading=B]');
        expect(comparison()).toBeTruthy();
        fireEvent.keyDown(document.body, { key: 'ArrowRight' });
        expect(tick()).toBe('1');

        const editor = configure();
        for (const key of ['ArrowLeft', 'ArrowRight', ' ', 'Escape']) {
            expect(fireEvent.keyDown(editor, { key })).toBe(true);
            expect(tick()).toBe('1');
            expect(document.activeElement).toBe(editor);
        }

        resume();
        expect(comparison()).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
        fireEvent.keyDown(document.body, { key: ' ' });
        expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
        fireEvent.keyDown(document.body, { key: 'Escape' });
        expect(comparison()).toBeNull();
    });

    it('protects Compare from Escape while Diagnostics is open and the event starts at the body', async () => {
        const { user } = results(views, index, index);
        await user.click(rowOf(views.find(view => view.id === 'euclidean_swings')!.id).querySelector('[data-rail-compare]')!);
        const dialog = await diagnostics(user);
        fireEvent.keyDown(document.body, { key: 'Escape' });
        expect(document.querySelector('[data-clock-heading=B]')).toBeTruthy();
        await user.click(within(dialog).getByRole('button', { name: 'Close' }));
        await user.keyboard('{Escape}');
        expect(document.querySelector('[data-clock-heading=B]')).toBeNull();
    });
});

describe('enable changes and deeper search', () => {
    it('disables both jumps when there are no changes', () => {
        show(<ChangeButtons overview={{ changes: [], current: undefined }} tick={0} onSeek={() => {}} />);
        expect(screen.getByText('Changes')).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Previous enable change' }).hasAttribute('disabled')).toBe(true);
        expect(screen.getByRole('button', { name: 'Next enable change' }).hasAttribute('disabled')).toBe(true);
    });

    it('can jump to the first change when the current tick is earlier', async () => {
        const onSeek = vi.fn();
        const { user } = show(<NextChanges changes={[{ tick: 2, on: ['inserter:1'], changed: true }]} tick={0} onSeek={onSeek} />);
        await user.click(screen.getByRole('button', { name: /2t.*On · 1/ }));
        expect(onSeek).toHaveBeenCalledWith(2);
    });

    it('labels upcoming changes with the primary clock’s rank in Compare', async () => {
        pageWidth(1920);
        const views = viewsOf(AUTOMATION_240);
        const index = AUTOMATION_240.selected_index;
        const { user } = results(views, index, index);
        await user.click(rowOf(views.find(view => view.id === 'euclidean_swings')!.id).querySelector('[data-rail-compare]')!);
        expect(screen.getByText('#1 · Enable changes')).toBeTruthy();
    });

    it('keeps the search offer in the rail and lets Space open it without starting playback', async () => {
        const views = viewsOf(AUTOMATION_240);
        const index = AUTOMATION_240.selected_index;
        const onSearchDeeper = vi.fn();
        const { user } = results(views, index, index, null, undefined, { skipped_searches: ['pitch_pickups'], onSearchDeeper });
        const summary = screen.getByText('Deeper search', { selector: 'summary' });
        expect(summary.closest('details')?.open).toBe(false);
        summary.focus();
        await user.keyboard(' ');
        expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
        await user.click(summary);
        expect(summary.closest('details')?.open).toBe(true);
        await user.click(screen.getByRole('button', { name: 'Search deeper' }));
        expect(onSearchDeeper).toHaveBeenCalledWith(false);
    });

    it('names the recommended clock after a deeper search by its strategy, without the count in its label', () => {
        const base = viewsOf(AUTOMATION_240)[AUTOMATION_240.selected_index];
        results([{ ...base, label: 'Takt Batches: 7 output swings in a row' }], 0, 0, null, undefined, { searched_deeper: true });
        const note = [...document.querySelectorAll('[role=note]')].map(it => it.textContent).find(text => text!.includes('Recommended is now'));
        expect(note).toContain(`Recommended is now ${strategyNameOf(base)}.`);
    });

    it('shows the pending rows and the search progress while waiting for the first clock', async () => {
        const { user } = results([], 0, 0, null, undefined, { pending_alternatives: ['Time-Study Windows'], is_running: true, searched_deeper: true });
        expect(within(screen.getByRole('listbox', { name: 'Clocks' })).getByText('Time-Study Windows · Computing…')).toBeTruthy();
        await user.click(screen.getByText('Deeper search', { selector: 'summary' }));
        expect(screen.getByRole('note')).toBeTruthy();
    });

    it('describes unavailable recovery for the unclocked run in the header and the clock report', async () => {
        const base = viewsOf(AUTOMATION_240)[AUTOMATION_240.selected_index];
        const clock: ClockAlternativeView = {
            ...base, verdict: 'unstable', ranking: { ...base.ranking, no_enable_windows: true },
            assessment: { ...base.assessment, disturbance_trial: null },
        };
        const { user } = results([clock], 0, 0);
        expect(screen.getByTitle(UNCLOCKED_RECOVERY_UNAVAILABLE)).toBeTruthy();
        await user.click(within(await diagnostics(user)).getByRole('button', { name: 'Copy report' }));
        expect(await navigator.clipboard.readText()).toContain(UNCLOCKED_RECOVERY_UNAVAILABLE);
    });
});

it('shows Input swings for a destroyed-item clock', () => {
    const clock = { ...viewsOf(MILITARY_240)[0], counts: 'destroyed' as const };
    const { container } = results([clock], 0, 0);
    expect(container.querySelector('[data-header-swings] dt')?.textContent).toBe('Input swings');
});

it('opens the rail swing details on keyboard focus', async () => {
    const clock = viewsOf(MILITARY_240)[0];
    const { user } = results([clock], 0, 0);
    const rail = rowOf(clock.id);
    expect(rail.tabIndex).toBe(0);
    expect(rail.querySelector('[data-rail-swings]')!.hasAttribute('tabindex')).toBe(false);
    for (let i = 0; i < 12 && document.activeElement !== rail; i++) await user.tab();
    expect(document.activeElement).toBe(rail);
    expect((await screen.findByRole('tooltip')).textContent).toContain('Each output machine makes');
});

it('shows the rounded window cycle once in the rail preview and in the timing tile', async () => {
    const clock = { ...viewsOf(MILITARY_240)[0], simulationDurationTicks: 973.25, roundedWindowCycleTicks: 972 };
    const { container } = results([clock], 0, 0);
    fireEvent.pointerMove(rowOf(clock.id), { pointerType: 'mouse' });
    await waitFor(() => expect(container.querySelector('[data-fact="period"] dd')?.textContent).toContain('972 ticks'));
    await waitFor(() => {
        const preview = document.querySelector('[data-rail-preview]')?.textContent;
        expect(preview).toContain('972 ticks');
        expect(preview).toContain('Enable windows over one period · one row per inserter');
        expect(preview).not.toContain('973.25');
    });
});

describe('ranking model selector, uncertainty causes and workspace check slot', () => {
    const base = withInstall(viewsOf(AUTOMATION_240)[AUTOMATION_240.selected_index]);
    const countsFor = (
        priced_overrides: Partial<Record<PrismPartId, number>> = {},
        unpriced_overrides: Partial<Record<PrismUnpricedItemId, number>> = {},
    ): PrismClockCounts => ({
        priced: Object.fromEntries(PRISM_1_0_PRICES.map(rule => [rule.id, priced_overrides[rule.id] ?? 0])) as Record<PrismPartId, number>,
        unpriced: Object.fromEntries(PRISM_1_0_UNPRICED_ITEMS.map(rule => [rule.id, unpriced_overrides[rule.id] ?? 0])) as Record<PrismUnpricedItemId, number>,
        borrowed: [],
        start_count: 1,
    });
    const pricedClock = (id: string, wake_ups: number, counts: PrismClockCounts | null, longer_check?: ClockAlternativeView['longer_check']): ClockAlternativeView => ({
        ...base,
        id,
        strategy: undefined,
        label: id,
        ranking: { ...base.ranking, meets_target_rate: true, rate_off_target: 0, holds_expected_output: true, wake_ups_per_minute: wake_ups },
        assessment: { ...base.assessment, holds: true, wake_ups_per_minute: wake_ups, longer_run: undefined },
        prism_counts: counts,
        prism_estimate: counts === null ? null : estimatePrismClock(counts),
        longer_check,
    });

    it('renders the workspace-supplied check action inside the timing header controls and links the UPS limitation to the selector', () => {
        show(
            <Results alternatives={[pricedClock('a', 100, countsFor({ counters: 1 }), { answer: 'unchecked' })]} recommended_index={null} initial_index={0} initial_model={PRISM_RANKING_MODEL.short_name}>
                <ResultsWorkspace longer_check_action={<button type="button">Run longer check</button>} />
            </Results>,
            { names: game_names },
        );
        const header_controls = document.querySelector<HTMLElement>('[data-clock-header] [data-clock-controls]')!;
        expect(within(header_controls).getByRole('button', { name: 'Run longer check' })).toBeTruthy();

        const selector = screen.getByRole('combobox', { name: 'Ranking model' });
        const note = document.querySelector<HTMLElement>('[data-ranking-model-note]')!;
        expect(note.textContent).toContain('does not predict your UPS');
        expect(selector.getAttribute('aria-describedby')).toContain(note.id);
    });

    it.each([
        {
            name: 'price readings alone',
            cause: 'prices',
            reason: 'price readings',
            first_counts: countsFor({ input_wake_ups: 0, deciders: 5, counters: 1 }),
            second_counts: countsFor({ input_wake_ups: 720, deciders: 4, counters: 1 }),
        },
        {
            name: 'unpriced work alone',
            cause: 'unpriced',
            reason: 'unpriced work',
            first_counts: countsFor({ input_wake_ups: 180, deciders: 1, counters: 1 }, { part_hand_wait_ticks: 30 }),
            second_counts: countsFor({ input_wake_ups: 900, deciders: 1, counters: 1 }),
        },
        {
            name: 'both price readings and unpriced work',
            cause: 'both',
            reason: 'price readings and unpriced work',
            first_counts: countsFor({ input_wake_ups: 0, deciders: 5, counters: 1 }, { belt_wait_ticks: 60 }),
            second_counts: countsFor({ input_wake_ups: 720, deciders: 4, counters: 1 }),
        },
    ])('keeps $name in Diagnostics at phone width', async ({ cause, reason, first_counts, second_counts }) => {
        pageWidth(390, 844);
        const first = pricedClock('prism-first', 200, first_counts, { answer: 'unchecked' });
        const second = pricedClock('axiom-first', 50, second_counts, { answer: 'holds' });
        const missing = pricedClock('missing-est', 150, null, { answer: 'none' });
        const { user } = show(<Results alternatives={[second, first, missing]} recommended_index={null} initial_index={1} initial_model={PRISM_RANKING_MODEL.short_name} />, { names: game_names });

        expect(rowOf('prism-first').textContent).not.toMatch(/uncertain/i);
        expect(document.querySelector('[data-clock-header]')?.textContent).not.toMatch(/uncertain/i);
        expect(rowOf('prism-first').getAttribute('aria-label')).toContain('uncertain because');
        expect(rowOf('missing-est').textContent).toContain('No estimate');
        expect(rowOf('missing-est').textContent).toContain('Longer check: no answer');

        expect(document.querySelector('[data-clock-header] [data-fact="estimate"] dd')?.textContent).toContain('ns/tick');
        expect(screen.queryByText('Top pick uncertain')).toBeNull();
        expect(screen.queryByText('Estimated cost')).toBeNull();
        expect(screen.queryByText('What Prism does not know')).toBeNull();
        const dialog = await diagnostics(user);
        const costs = within(dialog).getByRole('region', { name: 'Estimated cost details' });
        const reasons = within(costs).getByRole('note', { name: /Why Prism/ });
        expect(reasons.dataset.prismUncertaintyReasons).toBe(cause);
        expect(reasons.textContent).toContain(reason);
        expect(within(dialog).getByRole('heading', { name: 'What Prism does not know' })).toBeTruthy();
        await user.click(within(dialog).getByRole('button', { name: 'Copy report' }));
        const report = await navigator.clipboard.readText();
        expect(report).toContain('Wakeups, one copy · 200 a minute');
        expect(report).toContain('Signals, one copy');
        expect(report).toContain('Prism estimate, one copy · ' + rowOf('prism-first').querySelector('[data-rail-estimate]')!.textContent);
        expect(report).toContain(reason);
    });

    it.each(['{Enter}', ' '])('activates the focused implicit first clock with %s without moving rows first', async key => {
        const first = pricedClock('axiom-first', 50, countsFor({ deciders: 6, counters: 1 }));
        const second = pricedClock('prism-first', 200, countsFor({ deciders: 1, counters: 1 }));
        const onSelect = vi.fn();
        const { user } = show(
            <Results alternatives={[first, second]} recommended_index={0} initial_index={0} onSelect={onSelect} />,
            { names: game_names },
        );
        const option = rowOf('axiom-first');
        expect(option.getAttribute('aria-label')).toContain('Recommended');
        expect(rowOf('prism-first').getAttribute('aria-label')).not.toContain('Recommended');
        option.focus();
        expect(document.activeElement).toBe(option);
        await user.keyboard(key);
        expect(onSelect).toHaveBeenCalledWith(0);
    });
});
