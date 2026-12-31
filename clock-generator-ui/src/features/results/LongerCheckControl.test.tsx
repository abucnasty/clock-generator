// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Config } from 'clock-generator/browser';
import { itemRef, PRISM_RANKING_MODEL, type RankingModelId } from 'clock-generator/light';
import { AUTOMATION_240, viewsOf } from '@/test/checkedLanesFixtures';
import { names, show } from '@/test/fixtures';
import { MessageHost, MessageProvider } from '@/components/Messages';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import type { LongerCheckRun } from '@/features/generation';
import { occurrenceOf, outputIdentity } from './selection';
import { ResultsProvider } from './ResultsProvider';
import { ResultsWorkspace } from './ResultsWorkspace';
import type { ResultsProviderProps } from './useResults';

const game_names = names({
    'iron-gear-wheel': 'Iron gear wheel',
    'copper-plate': 'Copper plate',
    'automation-science-pack': 'Automation science pack',
});

const empty: never[] = [];
const sample_config: Config = {
    setpoint: { item: itemRef('automation-science-pack'), items_per_second: 4, copies: 1 },
    machines: [],
    inserters: [],
    belts: [],
    chests: [],
};
const build_key = JSON.stringify(sample_config);

function makeClock(base: ClockAlternativeView, id: string, longer_check: ClockAlternativeView['longer_check']): ClockAlternativeView {
    return {
        ...base,
        id,
        label: id,
        strategy: undefined,
        stateTransitionHistory: { total_duration_ticks: base.simulationDurationTicks, entities: [], reasons: [] },
        clockWindows: { 'inserter:1': [{ start: 2, end: 4 }] },
        install: { book: false, wiring: [[1]], drills: [], lines: {} },
        finished: {
            clock_windows: { 'inserter:1': [{ start: 2, end: 4 }] },
            window_cycle_ticks: 60,
            counter: { ticks: 60, scale: 1 },
            expected_output_items: 4,
            swings: {},
            wired_inserters: [1],
            planned: {},
        },
        longer_check,
    };
}

function Harness({
    clocks,
    initial_index = 0,
    is_running = false,
    initial_run = null,
    onRun = vi.fn(),
    onStop = vi.fn(),
}: {
    clocks: ClockAlternativeView[];
    initial_index?: number;
    is_running?: boolean;
    initial_run?: LongerCheckRun | null;
    onRun?: (index: number) => void;
    onStop?: () => void;
}) {
    const [selected_index, setSelectedIndex] = useState(initial_index);
    const [model, setModel] = useState<RankingModelId>(PRISM_RANKING_MODEL.short_name);
    const [run, setRun] = useState<LongerCheckRun | null>(initial_run);
    const simulation: ResultsProviderProps['simulation'] = {
        generated_for: { key: build_key, config: sample_config, item: sample_config.setpoint.item, itemsPerSecond: 4, generatedAt: 10 },
        run_stats: undefined,
        generation_assumptions: { startDependenceRequested: false, complete: !is_running },
        is_running,
        error: null,
        alternatives: clocks,
        display_ranking_model: model,
        selectDisplayRankingModel: setModel,
        selected_alternative_index: selected_index,
        selectAlternative: setSelectedIndex,
        recommended_index: null,
        pending_alternatives: empty,
        find_previews: empty,
        skipped_searches: empty,
        not_made: empty,
        searched_deeper: false,
        blueprint_string: clocks[selected_index]?.blueprintString ?? null,
        fuel_view: null,
        shift_options: null,
        swing_backoff_report: null,
        logs: empty,
        clearLogs: () => {},
        stopped_early: false,
        pick_gone: null,
        longer_check_run: run,
        runLongerCheck: (index: number) => {
            onRun(index);
            const clock = clocks[index];
            setRun({
                status: 'running',
                build_key,
                clock_id: clock.id,
                occurrence: occurrenceOf(clock),
                output: outputIdentity(clock),
                clock_label: clock.label,
            });
        },
        stopLongerCheck: () => {
            onStop();
            setRun(null);
        },
    };
    return (
        <MessageProvider>
            <MessageHost />
            <ResultsProvider
                active
                simulation={simulation}
                install={{ open: false, onOpen: () => {}, onClose: () => {} }}
                copy={{ label: 'Copy blueprint', copied: false, onCopy: () => {} }}
                search={{ kept_on: false, can_search_deeper: true, blocked_by: null, onSearchDeeper: () => {} }}
                stale={{ stale_for: null, changes: empty, can_generate: true, onGenerate: () => {} }}
                developer={{ tools: false, stream_logs: false, onStreamLogsChange: () => {} }}
            >
                <ResultsWorkspace />
            </ResultsProvider>
        </MessageProvider>
    );
}

afterEach(cleanup);

describe('workspace-supplied longer check control', () => {
    const base = viewsOf(AUTOMATION_240)[AUTOMATION_240.selected_index];

    it('renders Run longer check in the header slot, moves keyboard focus to Stop while checking, and restores focus on Stop', async () => {
        const onRun = vi.fn();
        const onStop = vi.fn();
        const clocks = [
            makeClock(base, 'unchecked-a', { answer: 'unchecked' }),
            makeClock(base, 'unchecked-b', { answer: 'unchecked' }),
        ];
        const { user } = show(<Harness clocks={clocks} onRun={onRun} onStop={onStop} />, { names: game_names });

        const header_controls = document.querySelector<HTMLElement>('[data-clock-header] [data-clock-controls]')!;
        const run_button = within(header_controls).getByRole('button', { name: 'Run longer check' });
        run_button.focus();
        await user.keyboard('{Enter}');

        expect(onRun).toHaveBeenCalledWith(0);
        const stop_button = within(header_controls).getByRole('button', { name: /Stop/i });
        expect(document.activeElement).toBe(stop_button);
        expect(within(header_controls).getByRole('status').textContent).toContain('Checking');

        // Selecting another unchecked clock keeps Run longer check disabled while the first check runs.
        await user.click(document.querySelector<HTMLElement>('[data-rail-clock="unchecked-b"]')!);
        expect(within(header_controls).getByRole('button', { name: 'Run longer check' }).hasAttribute('disabled')).toBe(true);
        expect(within(header_controls).getByRole('button', { name: /Stop/i })).toBeTruthy();

        // Switch back and press Stop via keyboard: focus returns to Run longer check and stop is announced.
        await user.click(document.querySelector<HTMLElement>('[data-rail-clock="unchecked-a"]')!);
        const stop_again = within(header_controls).getByRole('button', { name: /Stop/i });
        stop_again.focus();
        await user.keyboard(' ');
        expect(onStop).toHaveBeenCalledTimes(1);
        expect(document.activeElement).toBe(within(header_controls).getByRole('button', { name: 'Run longer check' }));
        await waitFor(() => expect(document.querySelector('[data-message-announcer]')?.textContent).toBe('Stopped the longer stability check.'));
    });

    it('shows a failure notice while keeping Run longer check available when a check fails to finish', () => {
        const unchecked = makeClock(base, 'unchecked-a', { answer: 'unchecked' });
        const failed_run: LongerCheckRun = {
            status: 'failed',
            build_key,
            clock_id: unchecked.id,
            occurrence: occurrenceOf(unchecked),
            output: outputIdentity(unchecked),
            clock_label: unchecked.label,
            message: 'The simulator stopped before the longer check finished.',
        };
        show(<Harness clocks={[unchecked]} initial_run={failed_run} />, { names: game_names });
        const header_controls = document.querySelector<HTMLElement>('[data-clock-header] [data-clock-controls]')!;
        expect(within(header_controls).getByRole('status').textContent).toContain('Check did not finish');
        expect(within(header_controls).getByRole('button', { name: 'Run longer check' }).hasAttribute('disabled')).toBe(false);
    });

    it('hides the button while generating and for clocks that already have an outcome', () => {
        const unchecked = makeClock(base, 'unchecked-a', { answer: 'unchecked' });
        show(<Harness clocks={[unchecked]} is_running />, { names: game_names });
        expect(screen.queryByRole('button', { name: 'Run longer check' })).toBeNull();
        cleanup();

        for (const outcome of [
            { answer: 'holds' as const },
            { answer: 'none' as const },
            {
                answer: 'falls_short' as const,
                loss: { start: 'full' as const, clock_tick: 1, output_items_per_window_cycle: 2, expected_output_items: 4, items_per_second: 2, rate_off_target: -2 },
            },
        ]) {
            show(<Harness clocks={[makeClock(base, `clock-${outcome.answer}`, outcome)]} />, { names: game_names });
            expect(screen.queryByRole('button', { name: 'Run longer check' })).toBeNull();
            cleanup();
        }
    });
});
