// @vitest-environment happy-dom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { KeplerComparison } from './KeplerComparison';
import type { KeplerCard } from '../hooks/useKepler';

it('keeps keyboard focus on cancel, announces verification and gates the separate export', async () => {
    const user = userEvent.setup();
    const actions = { compare: vi.fn(), cancel: vi.fn(), ordinary: {
        rate: 2, periodTicks: 960, wakesPerMinute: 60, signalsPerMinute: 67.5, recoveryTicks: 960,
    } };
    const view = render(<KeplerComparison card={{ ...actions, status: 'ready' }} />);
    await user.tab();
    await user.keyboard('{Enter}');
    expect(actions.compare).toHaveBeenCalledOnce();
    view.rerender(<KeplerComparison card={{ ...actions, status: 'pending' }} />);
    expect(screen.getByRole('button', { name: 'Compare Kepler' }).hasAttribute('disabled')).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel comparison' }));
    await user.keyboard('{Enter}');
    expect(actions.cancel).toHaveBeenCalledOnce();
    const verified: KeplerCard = { ...actions, status: 'verified', result: {
        kind: 'verified', ref: { rule: 'kepler_chest_v1', variant: 'plain', controlsKey: 'c',
            runId: 1, requestId: 'a', ordinaryRevision: 'b', inputKey: 'k' },
        delivered: 16, periodTicks: 480, recoveryTicks: 480, wakesPerMinute: 45,
        signalsPerMinute: 60, comparison: 'better', exportKey: 'e',
    } };
    view.rerender(<KeplerComparison card={verified} />);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Compare Kepler' }));
    const status = screen.getByRole('status').textContent;
    expect(status).toContain('Ordinary · 2 items/s · 960 ticks');
    expect(status).toContain('Kepler · 2 items/s · 480 ticks');
    expect(status).toContain('short bins');
    expect(screen.queryByText('Export Kepler clock')).toBeNull();
    const exportClock = vi.fn(() => true);
    view.rerender(<KeplerComparison card={{ ...verified, exportClock }} />);
    await user.click(screen.getByRole('button', { name: 'Export Kepler clock' }));
    expect(screen.getByRole('status').textContent).toContain('Download requested');
    expect(exportClock).toHaveBeenCalledOnce();
});
