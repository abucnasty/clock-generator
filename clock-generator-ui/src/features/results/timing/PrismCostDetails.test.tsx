// @vitest-environment happy-dom
import { screen, waitFor, within } from '@testing-library/react';
import type { Config } from 'clock-generator/browser';
import {
    estimatePrismClock,
    itemRef as fixtureItem,
    PRISM_1_0_PRICES,
    PRISM_1_0_UNPRICED_ITEMS,
    PRISM_RANKING_MODEL,
    RANKING_MODEL,
    type PrismBorrowedCount,
    type PrismClockCounts,
    type PrismPartId,
    type PrismUnpricedItemId,
    type RankingModelId,
} from 'clock-generator/light';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTOMATION_240, viewOf } from '@/test/checkedLanesFixtures';
import { names, pageWidth, show } from '@/test/fixtures';
import * as timelineClient from '@/worker/timelineClient';
import type { ClockAlternativeView, LongerCheckOutcome } from '@/worker/resultTypes';
import { ResultsProvider, ResultsWorkspace } from '../index';
import { defaultSelectionIndexOf, displayedRecommendedIndexOf } from '../recommendedClock';
import type { ResultsProviderProps } from '../useResults';
import { PrismCostDetails } from './PrismCostDetails';
import { TimingResults } from './TimingResults';

const ore = fixtureItem('iron-ore');
const build: Config = {
    setpoint: { item: ore, items_per_second: 1, copies: 1 },
    machines: [],
    belts: [],
    chests: [5.5, 7.5].map((x, index) => ({ id: index + 1, type: 'buffer-chest', storage_size: 48, item_filter: ore, position: { x, y: 2.5 } })),
    inserters: [{ id: 1, source: { type: 'chest', id: 1 }, sink: { type: 'chest', id: 2 }, position: { x: 6.5, y: 2.5 } }],
};
const game_names = names({
    'iron-ore': 'Iron ore',
    'assembling-machine-2': 'Assembling machine 2',
    'chemical-plant': 'Chemical plant',
});

function countsOf(
    priced_overrides: Partial<Record<PrismPartId, number>> = {},
    unpriced_overrides: Partial<Record<PrismUnpricedItemId, number>> = {},
    borrowed: readonly PrismBorrowedCount[] = [],
): PrismClockCounts {
    return {
        priced: Object.fromEntries(PRISM_1_0_PRICES.map(rule => [rule.id, priced_overrides[rule.id] ?? 0])) as Record<PrismPartId, number>,
        unpriced: Object.fromEntries(PRISM_1_0_UNPRICED_ITEMS.map(rule => [rule.id, unpriced_overrides[rule.id] ?? 0])) as Record<PrismUnpricedItemId, number>,
        borrowed,
        start_count: 1,
    };
}

function makeClock(fields: {
    id: string;
    wake_ups: number;
    counts: PrismClockCounts | null;
    longer_check?: LongerCheckOutcome;
    blueprint?: string;
    strategy?: ClockAlternativeView['strategy'];
    occurrence?: string;
}): ClockAlternativeView & { occurrence: string } {
    const base = viewOf(AUTOMATION_240, 'time_study_windows');
    const estimate = fields.counts ? estimatePrismClock(fields.counts) : null;
    return {
        ...base,
        id: fields.id,
        occurrence: fields.occurrence ?? fields.id,
        blueprintString: fields.blueprint ?? `bp-${fields.id}`,
        strategy: fields.strategy ?? base.strategy,
        simulationDurationTicks: 120,
        roundedWindowCycleTicks: undefined,
        cycleTicks: 120,
        inserterClocks: undefined,
        fuelView: null,
        stateTransitionHistory: { total_duration_ticks: 120, entities: [], reasons: [] },
        install: { book: false, wiring: [[1]], drills: [], lines: {} },
        clockWindows: { 'inserter:1': [{ start: 0, end: 9 }] },
        assessment: { ...base.assessment, wake_ups_per_minute: fields.wake_ups },
        ranking: { ...base.ranking, meets_target_rate: true, rate_off_target: 0, holds_expected_output: true, wake_ups_per_minute: fields.wake_ups },
        prism_counts: fields.counts,
        prism_estimate: estimate,
        longer_check: fields.longer_check ?? { answer: 'unchecked' },
    };
}

// Worked example from docs/maintainer/ranking-model.md (verified by hand):
// Clock A: 360*85/3600 (8.5) + 270*308/3600 (23.1) + 3600*19.7/3600 (19.7) + 1800*108.4/3600 (54.2) + 6*3.2 (19.2) + 4*8.4 (33.6) + 1*10.8 (10.8) = 169.10 ns/tick
// Clock B: 720*85/3600 (17) + 900*68/3600 (17) + 1800*19.7/3600 (9.85) + 900*108.4/3600 (27.1) + 6*3.2 (19.2) + 5*8.4 (42) + 1*10.8 (10.8) = 142.95 ns/tick
// Difference (B - A): -26.15 ns/tick.
// Price reversal requires BOTH deciders (8.4 -> 31, +22.6) AND extra pickups (68 -> 155, +21.75) together.
// Unpriced differences: belt_wake_ups (12 vs 0) and belt_wait_ticks (180 vs 0).
const WORKED_A_COUNTS = countsOf({
    input_wake_ups: 360,
    output_wake_ups_assembling_machine: 270,
    switches: 3600,
    switch_ons_at_rest: 1800,
    wired_inserters: 6,
    deciders: 4,
    counters: 1,
});
const WORKED_B_COUNTS = countsOf(
    {
        input_wake_ups: 720,
        extra_pickups: 900,
        switches: 1800,
        switch_ons_at_rest: 900,
        wired_inserters: 6,
        deciders: 5,
        counters: 1,
    },
    {
        belt_wake_ups: 12,
        belt_wait_ticks: 180,
    },
);

const empty: never[] = [];

function ResultsHarness({
    initial_alternatives,
    initial_model = RANKING_MODEL.short_name,
    onWorkerRequest,
    onCopied,
}: {
    initial_alternatives: ClockAlternativeView[];
    initial_model?: RankingModelId;
    onWorkerRequest?: () => void;
    onCopied?: (blueprint: string | null) => void;
}) {
    const [display_ranking_model, setModel] = useState<RankingModelId>(initial_model);
    const [selected_index, setSelectedIndex] = useState(() => defaultSelectionIndexOf(initial_alternatives, initial_model) ?? 0);
    const [has_explicit_pick, setHasExplicitPick] = useState(false);
    const recommended_index = displayedRecommendedIndexOf(initial_alternatives, display_ranking_model, { is_running: false });
    const selected = initial_alternatives[selected_index];
    const blueprint_string = selected?.blueprintString ?? null;
    const simulation: ResultsProviderProps['simulation'] = {
        generated_for: { key: 'k', config: build, item: ore, itemsPerSecond: 1, generatedAt: 0 },
        run_stats: undefined,
        generation_assumptions: null,
        is_running: false,
        error: null,
        alternatives: initial_alternatives,
        display_ranking_model,
        selectDisplayRankingModel: next => {
            onWorkerRequest?.();
            setModel(next);
            if (!has_explicit_pick) {
                setSelectedIndex(defaultSelectionIndexOf(initial_alternatives, next) ?? 0);
            }
        },
        selected_alternative_index: selected_index,
        selectAlternative: index => {
            setHasExplicitPick(true);
            setSelectedIndex(index);
        },
        recommended_index,
        pending_alternatives: empty,
        find_previews: empty,
        skipped_searches: empty,
        not_made: empty,
        searched_deeper: false,
        blueprint_string,
        fuel_view: null,
        shift_options: null,
        swing_backoff_report: null,
        logs: empty,
        clearLogs: () => {},
        stopped_early: false,
        pick_gone: null,
    };
    const props: ResultsProviderProps = {
        active: true,
        simulation,
        onReviewInserter: undefined,
        install: { open: false, onOpen: () => {}, onClose: () => {} },
        copy: { label: 'Copy blueprint', copied: false, onCopy: () => onCopied?.(blueprint_string) },
        search: { kept_on: false, can_search_deeper: true, blocked_by: null, onSearchDeeper: () => onWorkerRequest?.() },
        stale: { stale_for: null, changes: empty, can_generate: true, onGenerate: () => onWorkerRequest?.() },
        developer: { tools: false, stream_logs: false, onStreamLogsChange: () => {} },
    };
    return (
        <ResultsProvider {...props}>
            <button type="button" onClick={() => onCopied?.(blueprint_string)}>Copy current</button>
            <ResultsWorkspace />
        </ResultsProvider>
    );
}

beforeEach(() => {
    vi.spyOn(timelineClient, 'requestTimelineRecording').mockReturnValue(new Promise(() => {}));
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    pageWidth(1024);
});

describe('Prism cost details and uncertainty explanation', () => {
    it('starts both disclosures collapsed under Prism, hides them under Axiom, and sends no worker request when opened', async () => {
        const timelineSpy = vi.spyOn(timelineClient, 'requestTimelineRecording').mockReturnValue(new Promise(() => {}));
        const workerCtorSpy = vi.fn(() => {
            throw new Error('Unexpected Worker construction');
        });
        vi.stubGlobal('Worker', workerCtorSpy);
        const clock_a = makeClock({ id: 'clock-a', wake_ups: 630, counts: WORKED_A_COUNTS });
        const clock_b = makeClock({ id: 'clock-b', wake_ups: 732, counts: WORKED_B_COUNTS });

        const { user, rerender } = show(
            <TimingResults
                active
                alternatives={[clock_a, clock_b]}
                selected_index={0}
                onSelect={() => {}}
                recommended_index={0}
                ranking_model={RANKING_MODEL.short_name}
                config={build}
                running={false}
                details={null}
                search={null}
                pending={[]}
            />,
            { names: game_names },
        );

        expect(document.querySelector('[data-prism-cost-disclosure]')).toBeNull();
        expect(document.querySelector('[data-prism-limits-disclosure]')).toBeNull();

        rerender(
            <TimingResults
                active
                alternatives={[clock_a, clock_b]}
                selected_index={1}
                onSelect={() => {}}
                recommended_index={null}
                ranking_model={PRISM_RANKING_MODEL.short_name}
                config={build}
                running={false}
                details={null}
                search={null}
                pending={[]}
            />,
        );

        const cost_details = document.querySelector<HTMLDetailsElement>('[data-prism-cost-disclosure]')!;
        const limits_details = document.querySelector<HTMLDetailsElement>('[data-prism-limits-disclosure]')!;
        expect(cost_details).not.toBeNull();
        expect(limits_details).not.toBeNull();
        expect(cost_details.open).toBe(false);
        expect(limits_details.open).toBe(false);

        timelineSpy.mockClear();
        workerCtorSpy.mockClear();
        await user.click(within(cost_details).getByText('Estimated cost'));
        await user.click(within(limits_details).getByText('What Prism does not know'));
        expect(cost_details.open).toBe(true);
        expect(limits_details.open).toBe(true);
        expect(timelineSpy).not.toHaveBeenCalled();
        expect(workerCtorSpy).not.toHaveBeenCalled();
    });

    it('shows hand-verified ns/tick parts, totals and side-by-side differences for the worked example', async () => {
        const clock_a = makeClock({ id: 'clock-a', wake_ups: 630, counts: WORKED_A_COUNTS });
        const clock_b = makeClock({ id: 'clock-b', wake_ups: 732, counts: WORKED_B_COUNTS });

        const { user } = show(
            <TimingResults
                active
                alternatives={[clock_a, clock_b]}
                selected_index={1}
                onSelect={() => {}}
                recommended_index={null}
                ranking_model={PRISM_RANKING_MODEL.short_name}
                config={build}
                running={false}
                details={null}
                search={null}
                pending={[]}
            />,
            { names: game_names },
        );

        await user.click(screen.getByText('Estimated cost'));
        const cost_details = document.querySelector<HTMLElement>('[data-prism-cost-disclosure]')!;
        const table = within(cost_details).getByRole('table', { name: /estimated cost breakdown/i });
        expect(within(table).getAllByRole('columnheader').map(th => th.textContent)).toEqual(
            expect.arrayContaining(['Part', expect.stringContaining('#1'), expect.stringContaining('#2'), expect.stringContaining('Difference')]),
        );

        const rowFor = (label: RegExp) => within(table).getByRole('rowheader', { name: label }).closest('tr')!;
        expect(rowFor(/Input wakeup/).textContent).toContain('17');
        expect(rowFor(/Input wakeup/).textContent).toContain('8.5');
        expect(rowFor(/Input wakeup/).textContent).toContain('+8.5');

        expect(rowFor(/Output wakeup \(assembling machine\)/).textContent).toContain('0');
        expect(rowFor(/Output wakeup \(assembling machine\)/).textContent).toContain('23.1');
        expect(rowFor(/Output wakeup \(assembling machine\)/).textContent).toContain('−23.1');

        expect(rowFor(/Extra pickup/).textContent).toContain('17');
        expect(rowFor(/Extra pickup/).textContent).toContain('+17');

        expect(rowFor(/Inserter switch/).textContent).toContain('9.85');
        expect(rowFor(/Inserter switch/).textContent).toContain('19.7');
        expect(rowFor(/Inserter switch/).textContent).toContain('−9.85');

        expect(rowFor(/Switch-on at rest/).textContent).toContain('27.1');
        expect(rowFor(/Switch-on at rest/).textContent).toContain('54.2');
        expect(rowFor(/Switch-on at rest/).textContent).toContain('−27.1');

        expect(rowFor(/Wired inserter/).textContent).toContain('19.2');
        expect(rowFor(/Wired inserter/).textContent).toContain('same');

        expect(rowFor(/Decider or other combinator/).textContent).toContain('42');
        expect(rowFor(/Decider or other combinator/).textContent).toContain('33.6');
        expect(rowFor(/Decider or other combinator/).textContent).toContain('+8.4');

        expect(rowFor(/Counter of the clock/).textContent).toContain('10.8');

        const total_row = rowFor(/Total of priced costs/);
        expect(total_row.textContent).toContain('142.95');
        expect(total_row.textContent).toContain('169.1');
        expect(total_row.textContent).toContain('−26.15');
    });

    it('shows both combined price-reversal readings and differing unpriced items together', async () => {
        const clock_a = makeClock({ id: 'clock-a', wake_ups: 630, counts: WORKED_A_COUNTS });
        const clock_b = makeClock({ id: 'clock-b', wake_ups: 732, counts: WORKED_B_COUNTS });

        const { user } = show(
            <TimingResults
                active
                alternatives={[clock_a, clock_b]}
                selected_index={1}
                onSelect={() => {}}
                recommended_index={null}
                ranking_model={PRISM_RANKING_MODEL.short_name}
                config={build}
                running={false}
                details={null}
                search={null}
                pending={[]}
            />,
            { names: game_names },
        );

        await user.click(screen.getByText('Estimated cost'));
        const reasons = document.querySelector<HTMLElement>('[data-prism-uncertainty-reasons]')!;
        expect(reasons.dataset.prismUncertaintyReasons).toBe('both');
        expect(reasons.getAttribute('role')).toBe('note');
        expect(reasons.textContent).toContain('together');
        expect(reasons.textContent).toContain('Extra pickup at a machine or chest (68 → 155 ns)');
        expect(reasons.textContent).toContain('Decider or other combinator (8.4 → 31 ns)');
        expect(reasons.textContent).toContain('Wakeups at a belt');
        expect(reasons.textContent).toContain('12/min');
        expect(reasons.textContent).toContain('Ticks waiting at a belt');
        expect(reasons.textContent).toContain('180 ticks/min');
    });

    it('labels a single-reading price reversal as turning the pick alone', async () => {
        const axiom_first = makeClock({
            id: 'axiom-first',
            wake_ups: 50,
            counts: countsOf({ input_wake_ups: 720, deciders: 4, counters: 1 }),
        });
        const prism_first = makeClock({
            id: 'prism-first',
            wake_ups: 200,
            counts: countsOf({ deciders: 5, counters: 1 }),
        });

        const { user } = show(
            <TimingResults
                active
                alternatives={[axiom_first, prism_first]}
                selected_index={1}
                onSelect={() => {}}
                recommended_index={null}
                ranking_model={PRISM_RANKING_MODEL.short_name}
                config={build}
                running={false}
                details={null}
                search={null}
                pending={[]}
            />,
            { names: game_names },
        );

        await user.click(screen.getByText('Estimated cost'));
        const reasons = document.querySelector<HTMLElement>('[data-prism-uncertainty-reasons]')!;
        expect(reasons.dataset.prismUncertaintyReasons).toBe('prices');
        expect(reasons.textContent).toContain('Decider or other combinator (8.4 → 31 ns)');
        expect(reasons.textContent).not.toContain('together');
    });

    it('labels borrowed prices, unpriced items and missing estimates distinctly with no inferred zero', async () => {
        const borrowed_clock = makeClock({
            id: 'borrowed',
            wake_ups: 420,
            counts: countsOf(
                {
                    output_wake_ups_assembling_machine: 180,
                    output_wake_ups_other_machine: 240,
                    deciders: 1,
                    counters: 1,
                },
                {
                    container_wake_ups: 15,
                    belt_wake_ups: 24,
                    belt_pickups: 30,
                    belt_wait_ticks: 120,
                    part_hand_wait_ticks: 45,
                    clocked_drills: 2,
                    drill_openings: 12,
                },
                [
                    { part: 'output_wake_ups_assembling_machine', prototype: 'assembling-machine-2', count_per_minute: 180 },
                    { part: 'output_wake_ups_other_machine', prototype: 'chemical-plant', count_per_minute: 240 },
                ],
            ),
        });
        const missing_clock = makeClock({ id: 'missing', wake_ups: 100, counts: null });

        const { user, rerender } = show(
            <TimingResults
                active
                alternatives={[borrowed_clock, missing_clock]}
                selected_index={0}
                onSelect={() => {}}
                recommended_index={null}
                ranking_model={PRISM_RANKING_MODEL.short_name}
                config={build}
                running={false}
                details={null}
                search={null}
                pending={[]}
            />,
            { names: game_names },
        );

        await user.click(screen.getByText('Estimated cost'));
        const cost_details = document.querySelector<HTMLElement>('[data-prism-cost-disclosure]')!;
        const borrowed_badges = cost_details.querySelectorAll('[data-cost-badge="borrowed"]');
        expect(borrowed_badges.length).toBe(2);
        expect(cost_details.textContent).toContain('assembling-machine-2');
        expect(cost_details.textContent).toContain('chemical-plant');
        expect(cost_details.textContent).toContain('other reading: 140 ns');
        expect(cost_details.textContent).toContain('Missing estimate');

        const unpriced = within(cost_details).getByRole('table', { name: /unpriced items/i });
        expect(unpriced.querySelectorAll('[data-cost-badge="unpriced"]').length).toBe(7);
        for (const text of [
            'Wakeups at a container',
            'Wakeups at a belt',
            'Pickups from a belt',
            'Ticks waiting at a belt',
            'Ticks waiting at source with items in hand',
            'Clocked mining drills',
            'Clocked drill openings',
            'Distinct from decider signals',
            'Separate from belt waits and partial swings',
        ]) {
            expect(unpriced.textContent).toContain(text);
        }
        expect(cost_details.textContent).not.toMatch(/Clocked mining drills[^0-9]*0\s*ns/);

        // When the selected clock itself has a missing estimate beside an estimated reference,
        // keep both identified, show the reference's real parts/unpriced work/total, mark selected cells Missing, and show no signed diff.
        rerender(
            <TimingResults
                active
                alternatives={[borrowed_clock, missing_clock]}
                selected_index={1}
                onSelect={() => {}}
                recommended_index={null}
                ranking_model={PRISM_RANKING_MODEL.short_name}
                config={build}
                running={false}
                details={null}
                search={null}
                pending={[]}
            />,
        );
        const missing_panel = document.querySelector<HTMLElement>('[data-prism-cost-disclosure]')!;
        expect(missing_panel.textContent).toContain('Missing estimate');
        expect(missing_panel.textContent).toContain('never treated as zero');
        expect(missing_panel.textContent).toContain('no difference is shown');
        const ref_only_table = within(missing_panel).getByRole('table', { name: /estimated cost breakdown/i });
        expect(ref_only_table.textContent).not.toContain('Difference');
        expect(ref_only_table.textContent).toContain('Missing');
        expect(ref_only_table.textContent).toContain('assembling-machine-2');
        expect(ref_only_table.textContent).toContain('chemical-plant');
        expect(within(missing_panel).getByRole('table', { name: /unpriced items/i }).textContent).not.toContain('Difference');

        // When both clocks lack an estimate and are compared, identify both clocks and render no table.
        const missing_other = makeClock({ id: 'missing-other', wake_ups: 120, counts: null });
        rerender(
            <TimingResults
                active
                alternatives={[missing_clock, missing_other]}
                selected_index={0}
                onSelect={() => {}}
                recommended_index={null}
                ranking_model={PRISM_RANKING_MODEL.short_name}
                config={build}
                running={false}
                details={null}
                search={null}
                pending={[]}
            />,
        );
        await user.click(screen.getByRole('button', { name: 'Compare…' }));
        await user.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: /#2/ }));
        const both_missing_panel = document.querySelector<HTMLElement>('[data-prism-cost-disclosure]')!;
        expect(both_missing_panel.textContent).toContain('both #1');
        expect(both_missing_panel.textContent).toContain('#2');
        expect(both_missing_panel.textContent).toContain('(compared clock)');
        expect(within(both_missing_panel).queryByRole('table', { name: /estimated cost breakdown/i })).toBeNull();
    });

    it('preserves selection, Copy, comparison and check status across sorting and reopened structured clones', async () => {
        const axiom_first = makeClock({
            id: 'axiom-first',
            wake_ups: 630,
            counts: WORKED_A_COUNTS,
            longer_check: { answer: 'holds' },
            blueprint: 'bp-axiom-first',
        });
        const prism_first = makeClock({
            id: 'prism-first',
            wake_ups: 732,
            counts: WORKED_B_COUNTS,
            longer_check: { answer: 'unchecked' },
            blueprint: 'bp-prism-first',
        });
        const reopened = structuredClone([axiom_first, prism_first]);
        const copied: (string | null)[] = [];
        const onWorkerRequest = vi.fn();

        const { user } = show(
            <ResultsHarness
                initial_alternatives={reopened}
                initial_model={RANKING_MODEL.short_name}
                onWorkerRequest={onWorkerRequest}
                onCopied={bp => copied.push(bp)}
            />,
            { names: game_names },
        );

        // Explicitly select Prism's pick under Axiom, then switch to Prism: selection, Copy and check status stay aligned.
        await user.click(document.querySelector<HTMLElement>('[data-rail-clock="prism-first"]')!);
        await user.click(screen.getByRole('button', { name: 'Copy current' }));
        expect(copied.at(-1)).toBe('bp-prism-first');

        await user.click(screen.getByRole('combobox', { name: 'Ranking model' }));
        await user.click(screen.getByRole('option', { name: /Prism 1\.0 \(experimental\)/ }));

        expect(document.querySelector('[data-longer-check-status="unchecked"]')?.textContent).toContain('Longer check: not checked');
        await user.click(screen.getByRole('button', { name: 'Copy current' }));
        expect(copied.at(-1)).toBe('bp-prism-first');
        await user.click(screen.getByText('Estimated cost'));
        expect(document.querySelector('[data-prism-uncertainty-reasons]')?.textContent).toContain('Wakeups at a belt');
        expect(document.querySelector('[data-prism-cost-disclosure]')?.textContent).toContain('142.95');
        expect(document.querySelector('[data-prism-cost-disclosure]')?.textContent).toContain('169.1');
        expect(document.querySelector('[data-prism-cost-disclosure]')?.textContent).toContain('−26.15');

        // Select Axiom's pick explicitly: comparison flips cleanly to +26.15 and keeps its passed check status.
        await user.click(document.querySelector<HTMLElement>('[data-rail-clock="axiom-first"]')!);
        expect(screen.getByRole('option', { selected: true }).getAttribute('aria-label')).toContain('passed longer stability check');
        await user.click(screen.getByRole('button', { name: 'Copy current' }));
        expect(copied.at(-1)).toBe('bp-axiom-first');
        expect(document.querySelector('[data-prism-cost-disclosure]')?.textContent).toContain('+26.15');

        expect(screen.queryByText('Top pick uncertain')).toBeNull();
        expect(screen.queryByRole('note', { name: /Why Prism/ })).toBeNull();
        const compare_pick = document.querySelector<HTMLElement>('[data-rail-clock="prism-first"] [data-rail-compare]')!;
        await user.click(compare_pick);
        expect(screen.getAllByText('Top pick uncertain')).toHaveLength(1);
        expect(screen.getByRole('note', { name: /Why Prism/ }).textContent).toContain('#1');
        await user.click(compare_pick);
        expect(screen.queryByText('Top pick uncertain')).toBeNull();

        // Only the explicit ranking-model switch callback fired; no generation/worker calls.
        expect(onWorkerRequest).toHaveBeenCalledTimes(1);
    });

    it('switches side-by-side comparison to an explicitly compared third clock and reverts on Stop comparing', async () => {
        const clock_a = makeClock({ id: 'clock-a', wake_ups: 630, counts: WORKED_A_COUNTS });
        const clock_b = makeClock({ id: 'clock-b', wake_ups: 732, counts: WORKED_B_COUNTS });
        const clock_c_costly = makeClock({
            id: 'clock-c',
            wake_ups: 900,
            counts: countsOf({ input_wake_ups: 3600, deciders: 10, counters: 1 }), // 85 + 84 + 10.8 = 179.80 ns/tick
        });

        const { user } = show(
            <TimingResults
                active
                alternatives={[clock_a, clock_b, clock_c_costly]}
                selected_index={1}
                onSelect={() => {}}
                recommended_index={null}
                ranking_model={PRISM_RANKING_MODEL.short_name}
                config={build}
                running={false}
                details={null}
                search={null}
                pending={[]}
            />,
            { names: game_names },
        );

        await user.click(screen.getByText('Estimated cost'));
        const cost_details = document.querySelector<HTMLElement>('[data-prism-cost-disclosure]')!;
        // Default comparison against Axiom #1 (clock_a = 169.1 ns/tick).
        expect(cost_details.textContent).toContain('169.1');
        expect(cost_details.textContent).toContain('−26.15');

        // Compare explicitly with clock_c (#3 = 179.8 ns/tick): B - C = 142.95 - 179.8 = -36.85.
        await user.click(screen.getByRole('button', { name: 'Compare…' }));
        const menu = screen.getByRole('menu');
        await user.click(within(menu).getByRole('menuitem', { name: /#3/ }));
        expect(cost_details.textContent).toContain('179.8');
        expect(cost_details.textContent).toContain('−36.85');
        expect(cost_details.textContent).toContain('compared clock');

        // Clear explicit comparison: reverts cleanly to Axiom #1 (clock_a).
        await user.click(screen.getByLabelText('Stop comparing (Esc)'));
        expect(cost_details.textContent).toContain('169.1');
        expect(cost_details.textContent).toContain('−26.15');
    });

    it('keeps Space on disclosure summaries from starting playback and exposes approved limits', async () => {
        const clock_a = makeClock({ id: 'clock-a', wake_ups: 630, counts: WORKED_A_COUNTS });
        const clock_b = makeClock({ id: 'clock-b', wake_ups: 732, counts: WORKED_B_COUNTS });

        const { user } = show(
            <TimingResults
                active
                alternatives={[clock_a, clock_b]}
                selected_index={1}
                onSelect={() => {}}
                recommended_index={null}
                ranking_model={PRISM_RANKING_MODEL.short_name}
                config={build}
                running={false}
                details={null}
                search={null}
                pending={[]}
            />,
            { names: game_names },
        );

        const cost_summary = screen.getByText('Estimated cost');
        const limits_summary = screen.getByText('What Prism does not know');
        const cost_details = cost_summary.closest('details')!;
        const limits_details = limits_summary.closest('details')!;

        cost_summary.focus();
        await user.keyboard(' ');
        // Space on summary must never hijack focus to start timeline playback.
        expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();

        limits_summary.focus();
        await user.keyboard(' ');
        expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();

        await user.click(cost_summary);
        await user.click(limits_summary);
        expect(cost_details.open).toBe(true);
        expect(limits_details.open).toBe(true);
        for (const snippet of [
            'Factorio 2.1.21',
            'does not predict your UPS',
            'clocked mining drills',
            'items in hand',
            'belt wakeups',
            'belt waits',
            'Axiom 1.0',
            'not fully benchmarked',
        ]) {
            expect(limits_details.textContent).toContain(snippet);
        }
        // Glossary rule: never use "wake-up" or "player".
        expect(limits_details.textContent).not.toMatch(/wake-up|player/i);
        expect(cost_details.textContent).not.toMatch(/wake-up|player/i);
    });

    it('exposes keyboard-focusable table scrollers and keeps timeline shortcuts from hijacking table scrolling', async () => {
        const clock_a = makeClock({ id: 'clock-a', wake_ups: 630, counts: WORKED_A_COUNTS });
        const clock_b = makeClock({ id: 'clock-b', wake_ups: 732, counts: WORKED_B_COUNTS });

        const { user } = show(
            <TimingResults
                active
                alternatives={[clock_a, clock_b]}
                selected_index={1}
                onSelect={() => {}}
                recommended_index={null}
                ranking_model={PRISM_RANKING_MODEL.short_name}
                config={build}
                running={false}
                details={null}
                search={null}
                pending={[]}
            />,
            { names: game_names },
        );

        await user.click(screen.getByText('Estimated cost'));
        const priced_scroller = screen.getByRole('region', { name: 'Estimated cost comparison table' });
        const unpriced_scroller = screen.getByRole('region', { name: 'Unpriced work comparison table' });
        const tickInput = () => Number(document.querySelector<HTMLInputElement>('[data-tick-input]')!.value);

        for (const scroller of [priced_scroller, unpriced_scroller]) {
            expect(scroller.getAttribute('tabindex')).toBe('0');
            scroller.focus();
            await user.keyboard('{ArrowRight}');
            expect(tickInput()).toBe(0);
            await user.keyboard('{ArrowLeft}');
            expect(tickInput()).toBe(0);
            await user.keyboard(' ');
            expect(tickInput()).toBe(0);
            expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
        }
    });

    it('shows the estimated cost expanded in Diagnostics for the selected and compared clock, and only under Prism', async () => {
        const results = (ranking_model: RankingModelId) => <TimingResults
            active
            alternatives={[
                makeClock({ id: 'clock-a', wake_ups: 630, counts: WORKED_A_COUNTS }),
                makeClock({ id: 'clock-b', wake_ups: 732, counts: WORKED_B_COUNTS }),
                makeClock({ id: 'clock-c', wake_ups: 900, counts: countsOf({ input_wake_ups: 3600, deciders: 10, counters: 1 }) }), // 179.80 ns/tick
            ]}
            selected_index={1}
            onSelect={() => {}}
            recommended_index={null}
            ranking_model={ranking_model}
            config={build}
            running={false}
            details={<p>Other diagnostics</p>}
            search={null}
            pending={[]}
        />;
        const { user, rerender } = show(results(PRISM_RANKING_MODEL.short_name), { names: game_names });
        const openDiagnostics = async () => {
            await user.click(screen.getByRole('button', { name: 'Diagnostics' }));
            return screen.getByRole('dialog', { name: /Diagnostics/ });
        };
        const totalOf = (dialog: HTMLElement) => within(within(dialog).getByRole('table', { name: /estimated cost breakdown/i }))
            .getByRole('rowheader', { name: /Total of priced costs/ }).closest('tr')!.textContent;

        // readable at once: no disclosure to open, and the reasons and limits stand beside the numbers
        let dialog = await openDiagnostics();
        expect(within(dialog).getByRole('heading', { name: 'Estimated cost' })).toBeTruthy();
        expect(dialog.querySelector('details[data-prism-cost-disclosure], details[data-prism-limits-disclosure]')).toBeNull();
        expect(totalOf(dialog)).toContain('142.95169.1−26.15');
        expect(within(dialog).getByRole('note', { name: 'Why Prism marks this pick uncertain' })).toBeTruthy();
        expect(within(dialog).getByRole('table', { name: /Unpriced items/ })).toBeTruthy();
        expect(within(dialog).getByText(/does not predict your UPS/)).toBeTruthy();
        // a hidden caption as large as the dialog lets its title and a blank page scroll
        for (const caption of dialog.querySelectorAll('caption')) expect(getComputedStyle(caption)).toMatchObject({ width: '1px', height: '1px' });
        expect(within(dialog).getByText('Other diagnostics')).toBeTruthy();
        // the folded section of Results stays folded
        expect(document.querySelector<HTMLDetailsElement>('details[data-prism-cost-disclosure]')!.open).toBe(false);

        await user.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        await user.click(screen.getByRole('button', { name: 'Compare…' }));
        await user.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: /#3/ }));
        dialog = await openDiagnostics();
        expect(totalOf(dialog)).toContain('142.95179.8−36.85');

        rerender(results(RANKING_MODEL.short_name));
        expect(within(dialog).queryByRole('heading', { name: 'Estimated cost' })).toBeNull();
        expect(within(dialog).getByText('Other diagnostics')).toBeTruthy();
    });

    it('does not mislabel a qualifying Axiom winner as Prism #2 when plain table rank #1 fails the output wait', async () => {
        // Same eligible group:
        // - Ineligible I has plain published ordinary.rank 1, fails output wait, costlier under Prism.
        // - Qualifiers X, Y, Z pass output wait, increasing Axiom wakeups (X < Y < Z),
        //   but decreasing Prism cost (Z < Y < X), so Prism ranks: #1 Z, #2 Y, #3 X, #4 I.
        // Engine sets unpriced_comparison_index to X (qualifying Axiom winner), NOT Y (Prism #2).
        const base_strategy = viewOf(AUTOMATION_240, 'time_study_windows').strategy!;
        const strategyOf = (id: string) => ({ ...base_strategy, id, settings: { ...base_strategy.settings } }) as ClockAlternativeView['strategy'];
        const clock_i = {
            ...makeClock({
                id: 'ineligible-i',
                wake_ups: 100,
                counts: countsOf({ input_wake_ups: 0, deciders: 12, counters: 1 }), // 111.6 ns/tick
                strategy: strategyOf('takt_batches'),
                occurrence: 'occ-i',
            }),
            outputSwingQualified: false,
            ordinary: { occurrence: 'occ-i', rank: 1, recommended: false, recommendation: false },
        };
        const clock_x = {
            ...makeClock({
                id: 'qual-x',
                wake_ups: 200,
                counts: countsOf({ input_wake_ups: 0, deciders: 10, counters: 1 }), // 94.8 ns/tick
                strategy: strategyOf('time_study_windows'),
                occurrence: 'occ-x',
            }),
            outputSwingQualified: true,
            ordinary: { occurrence: 'occ-x', rank: 2, recommended: false, recommendation: false },
        };
        const clock_y = {
            ...makeClock({
                id: 'qual-y',
                wake_ups: 300,
                counts: countsOf({ input_wake_ups: 0, deciders: 8, counters: 1 }), // 78.0 ns/tick
                strategy: strategyOf('euclidean_swings'),
                occurrence: 'occ-y',
            }),
            outputSwingQualified: true,
            ordinary: { occurrence: 'occ-y', rank: 3, recommended: false, recommendation: false },
        };
        const clock_z = {
            ...makeClock({
                id: 'qual-z',
                wake_ups: 400,
                counts: countsOf({ input_wake_ups: 0, deciders: 6, counters: 1 }, { belt_wait_ticks: 60 }), // 61.2 ns/tick
                strategy: strategyOf('pitch_pickups'),
                occurrence: 'occ-z',
            }),
            outputSwingQualified: true,
            ordinary: { occurrence: 'occ-z', rank: 4, recommended: false, recommendation: false },
        };
        const alternatives = [clock_i, clock_x, clock_y, clock_z];

        const { user } = show(
            <TimingResults
                active
                alternatives={alternatives}
                selected_index={3}
                onSelect={() => {}}
                recommended_index={null}
                ranking_model={PRISM_RANKING_MODEL.short_name}
                config={build}
                running={false}
                details={null}
                search={null}
                pending={[]}
            />,
            { names: game_names },
        );

        await user.click(screen.getByText('Estimated cost'));
        const cost_details = document.querySelector<HTMLElement>('[data-prism-cost-disclosure]')!;
        // Must keep comparing Z (61.2) with engine reference #3 X (94.8), diff -33.6,
        // and label #3 X neutrally as (unpriced comparison), never (Prism #2) or (Axiom #1).
        expect(cost_details.textContent).toContain('#3 · Time-Study Windows (unpriced comparison)');
        expect(cost_details.textContent).not.toContain('(Prism #2)');
        expect(cost_details.textContent).not.toContain('(Axiom #1)');
        expect(cost_details.textContent).toContain('61.2');
        expect(cost_details.textContent).toContain('94.8');
        expect(cost_details.textContent).toContain('−33.6');

        // Explicit comparison with #2 Y (78.0) still overrides and keeps the "compared clock" label.
        await user.click(screen.getByRole('button', { name: 'Compare…' }));
        await user.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: /#2/ }));
        expect(cost_details.textContent).toContain('#2 · Euclidean Swings (compared clock)');
        expect(cost_details.textContent).toContain('78');
        expect(cost_details.textContent).toContain('−16.8');
    });

    it('distinguishes individually sufficient readings from 2-item and 3+-item combined reading sets', async () => {
        const pick = makeClock({ id: 'pick', wake_ups: 200, counts: WORKED_B_COUNTS });
        const rival = makeClock({ id: 'rival', wake_ups: 100, counts: WORKED_A_COUNTS });
        const table_rows = [
            { alternative: pick, index: 0, rank: 1, key: 'pick', status: { kind: 'stable', text: 'Stable' }, distinction: null, listed_name: 'Pick Clock' },
            { alternative: rival, index: 1, rank: 2, key: 'rival', status: { kind: 'stable', text: 'Stable' }, distinction: null, listed_name: 'Rival Clock' },
        ] as unknown as Parameters<typeof PrismCostDetails>[0]['table_rows'];

        // Mixed: 1 alone_enough + 2 combined_only — must not imply the pair needs the first reading.
        const { user, rerender } = show(
            <PrismCostDetails
                selected={pick}
                selected_index={0}
                alternatives={[pick, rival]}
                table_rows={table_rows}
                uncertainty={{
                    pick_index: 0,
                    has_estimate: true,
                    uncertain: true,
                    price_uncertain: true,
                    disputed_prices: ['extra_pickups', 'deciders', 'counters'],
                    turning_rivals: [{
                        rival_index: 1,
                        lead_ns: 10,
                        worst_case_lead_ns: -5,
                        parts: ['extra_pickups', 'deciders', 'counters'],
                        alone_enough: ['counters'],
                    }],
                    unpriced_comparison_index: null,
                    unpriced_differences: [],
                }}
            />,
            { names: game_names },
        );
        await user.click(screen.getByText('Estimated cost'));
        const mixed_text = document.querySelector('[data-prism-uncertainty-reasons]')!.textContent!;
        expect(mixed_text).toContain('Counter of the clock (10.8 → 31 ns) changes alone, or if these two readings change together:');
        expect(mixed_text).toContain('Extra pickup at a machine or chest (68 → 155 ns)');
        expect(mixed_text).toContain('Decider or other combinator (8.4 → 31 ns)');

        // 3+ combined_only with none alone — must say "some combination", never claim all 3 are required.
        rerender(
            <PrismCostDetails
                selected={pick}
                selected_index={0}
                alternatives={[pick, rival]}
                table_rows={table_rows}
                uncertainty={{
                    pick_index: 0,
                    has_estimate: true,
                    uncertain: true,
                    price_uncertain: true,
                    disputed_prices: ['extra_pickups', 'wired_inserters', 'deciders'],
                    turning_rivals: [{
                        rival_index: 1,
                        lead_ns: 10,
                        worst_case_lead_ns: -5,
                        parts: ['extra_pickups', 'wired_inserters', 'deciders'],
                        alone_enough: [],
                    }],
                    unpriced_comparison_index: null,
                    unpriced_differences: [],
                }}
            />,
        );
        const triple_text = document.querySelector('[data-prism-uncertainty-reasons]')!.textContent!;
        expect(triple_text).toContain('if some combination of these readings changes:');
        expect(triple_text).not.toContain('together');
    });

    it('shows distinct precision when unpriced counts round to the same 2-decimal text and keeps scroll regions safe for keyboard use', async () => {
        const axiom_first = makeClock({
            id: 'axiom-precise',
            wake_ups: 100,
            counts: countsOf({ input_wake_ups: 360, deciders: 5, counters: 1 }, { belt_wait_ticks: 10.001 }),
        });
        const prism_first = makeClock({
            id: 'prism-precise',
            wake_ups: 200,
            counts: countsOf({ deciders: 5, counters: 1 }, { belt_wait_ticks: 10.004 }),
        });

        const { user } = show(
            <TimingResults
                active
                alternatives={[axiom_first, prism_first]}
                selected_index={1}
                onSelect={() => {}}
                recommended_index={null}
                ranking_model={PRISM_RANKING_MODEL.short_name}
                config={build}
                running={false}
                details={null}
                search={null}
                pending={[]}
            />,
            { names: game_names },
        );

        await user.click(screen.getByText('Estimated cost'));
        const reasons = screen.getByRole('note', { name: /Why Prism/ });
        expect(reasons.textContent).toContain('10.004 ticks/min vs 10.001 ticks/min');
        expect(reasons.hasAttribute('tabindex')).toBe(false);
        await user.click(screen.getByText('What Prism does not know'));
        const unpriced = within(document.querySelector<HTMLElement>('[data-prism-cost-disclosure]')!)
            .getByRole('table', { name: /unpriced items/i });
        expect(unpriced.textContent).toContain('10.004 ticks/min');
        expect(unpriced.textContent).toContain('10.001 ticks/min');
        expect(unpriced.textContent).toContain('+0.003 ticks/min');

        const limits_region = screen.getByRole('region', { name: 'What Prism does not know' });
        const limits_list = within(limits_region).getByRole('list');
        expect(within(limits_list).getAllByRole('listitem')).toHaveLength(6);
        const cost_region = screen.getByRole('region', { name: 'Estimated cost details' });
        const tickInput = () => Number(document.querySelector<HTMLInputElement>('[data-tick-input]')!.value);
        expect(cost_region.contains(reasons)).toBe(true);
        for (const region of [cost_region, limits_region]) {
            expect(region.getAttribute('tabindex')).toBe('0');
            region.focus();
            await user.keyboard('{ArrowRight}');
            expect(tickInput()).toBe(0);
            await user.keyboard('{ArrowLeft}');
            expect(tickInput()).toBe(0);
            await user.keyboard(' ');
            expect(tickInput()).toBe(0);
            expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
        }
    });
});
