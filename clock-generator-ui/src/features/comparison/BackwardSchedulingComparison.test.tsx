// @vitest-environment happy-dom
import { act, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Config } from 'clock-generator/browser';
import { BackwardSchedulingComparison } from '@/features/comparison';
import type { ComparedRun, Comparison } from './useComparison';

let comparison: Comparison;
vi.mock('./useComparison', () => ({ useComparison: () => ({ comparison, compare: vi.fn(), cancel: vi.fn(), clear: vi.fn(), runner: null }) }));

const WAITING: ComparedRun = { state: 'waiting', started_at: null, first_stable_ms: null, total_ms: null, best: null, reason: null };
const BEST: NonNullable<ComparedRun['best']> = {
    status: { kind: 'stable', text: 'Stable' }, recovery: { kind: 'yes', value: 'Yes', detail: '' }, wake_ups_per_minute: 20.4, signals_per_minute: 61,
};
const done = (first_stable_ms: number | null, total_ms: number, best: Partial<typeof BEST> | null = {}, reason: string | null = null): ComparedRun =>
    ({ state: 'done', started_at: 0, first_stable_ms, total_ms, best: best && { ...BEST, ...best }, reason });

/** Renders the card in a state; gives its text above the figures, and the figures of each row */
function show(state: Comparison['state'], generator: ComparedRun, backward_scheduling: ComparedRun, more: Partial<Comparison> = {}, setpoint = {}) {
    comparison = { state, generator, backward_scheduling, better: null, error: null, ...more };
    render(<BackwardSchedulingComparison config={{ setpoint } as Config} build_key="a" page_is_busy={false} blocked_by={null} onRunningChange={() => {}} />);
    const card = within(screen.getByRole('region', { name: 'Comparison with Backward Scheduling' }));
    const rows = card.queryAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell').map(cell => cell.textContent));
    return { card, rows };
}

beforeEach(() => { vi.spyOn(performance, 'now').mockReturnValue(10_000); });

it('shows the better clock and the six figures of both runs', () => {
    const { card, rows } = show('done', done(450, 2600), done(1600, 3600, { wake_ups_per_minute: 0, signals_per_minute: null }), { better: 'backward_scheduling' });
    card.getByText('Better clock: Backward Scheduling. Its run was 1.0 s longer.');
    card.getByRole('button', { name: 'Compare again' });
    expect(rows).toEqual([
        ['after 0.45 s', 'after 1.6 s'], ['2.6 s', '3.6 s'], ['Stable', 'Stable'], ['20 a minute', '0 a minute'], ['61 a minute', 'Not counted'], ['Yes', 'Yes'],
    ]);
});

it('shows why Backward Scheduling made no clock', () => {
    const { card, rows } = show('done', done(8200, 32_800), done(null, 350, null, 'The reason.'), { better: 'generator' });
    card.getByText('Better clock: Generator. The other run made no stable clock.');
    card.getByText('The reason.');
    expect(rows.map(([, value]) => value)).toEqual(['None', '0.35 s', 'No clock', '—', '—', '—']);
});

it.each([['none', 'Neither run made a stable clock.'], ['tie', 'The two clocks rank the same.']] as const)('names no better clock for %s', (better, text) => {
    show('done', done(null, 1900), done(null, 250), { better }).card.getByText(text);
});

it('shows the time so far of the run that goes on', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { card, rows } = show('running', done(1600, 15_900), { ...WAITING, state: 'running', started_at: 600 });
    card.getByText('Run 2 of 2: Backward Scheduling');
    card.getByRole('button', { name: 'Cancel' });
    expect(rows.map(([, value]) => value)).toEqual(['None yet', '9.4 s so far', '…', '…', '…', '…']);
    vi.mocked(performance.now).mockReturnValue(11_000);
    act(() => { vi.advanceTimersByTime(100); });
    card.getByText('10.4 s so far');
    vi.useRealTimers();
});

it('keeps the figures of a finished run after a cancel', () => {
    const { card, rows } = show('cancelled', done(1600, 15_900), { ...WAITING, state: 'cancelled', started_at: 600, total_ms: 9400 });
    card.getByText('Comparison cancelled.');
    expect(rows.map(([, value]) => value)).toEqual(['—', 'Cancelled after 9.4 s', '—', '—', '—', '—']);
    expect(rows[0][0]).toBe('after 1.6 s');
});

it('shows the error of a failed run in place of a better clock, and none of its figures', () => {
    const failed = show('failed', done(1600, 15_900), { ...WAITING, state: 'failed', started_at: 600, first_stable_ms: 100, total_ms: 9400 }, { error: 'The run stopped.' });
    expect(failed.card.getByRole('alert').textContent).toBe('The run stopped.');
    expect(failed.card.queryByText(/Better clock/)).toBeNull();
    expect(failed.rows.map(([value]) => value)).toEqual(['after 1.6 s', '15.9 s', 'Stable', '20 a minute', '61 a minute', 'Yes']);
    expect(failed.rows.map(([, value]) => value)).toEqual(Array(6).fill('—'));
});

it('shows what the check says of a refused build, and no figures', () => {
    const { card } = show('refused', WAITING, WAITING, { error: 'Machine 1 has no input.' });
    expect(card.getByRole('alert').textContent).toContain('Machine 1 has no input.');
    expect(card.queryByRole('table')).toBeNull();
});

it('says "destroy" of a refused build whose setpoint counts the item destroyed', () => {
    const error = 'The current configuration cannot meet the setpoint. Total output capacity is 200 items/second, but the setpoint is 240 items/second.';
    const { card } = show('refused', WAITING, WAITING, { error }, { counts: 'destroyed' });
    expect(card.getByRole('alert').textContent).toContain("The build's machines can destroy at most 200/s");
});
