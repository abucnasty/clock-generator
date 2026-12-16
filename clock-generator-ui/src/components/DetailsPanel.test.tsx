// @vitest-environment happy-dom
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DetailsPanel } from './DetailsPanel';

const empty = { insights: [], shiftOptions: null, swingBackoffReport: null, fuelView: null };

describe('Stats for nerds', () => {
    it('is a folded section of the clock\'s details with its numbers and the run\'s', () => {
        const { container } = render(<DetailsPanel {...empty}
            madeBy={[{ ticks: { prepare: 2000, warm_up: 40_000, judged: 370_000 }, ms: 1000, clocks: 1 }]}
            runStats={{ ticks: { prepare: 9000, warm_up: 200_000, judged: 3_000_000 }, worker_ms: 8000, elapsed_ms: 2500, requests: 9 }} />);
        const section = container.querySelector('details[data-nerd-stats]')!;
        expect(section.hasAttribute('open')).toBe(false);
        expect(screen.getByText('Stats for nerds')).toBeTruthy();
        expect(screen.getByText('Time: 1.0 s on a worker, ≈ 412,000 UPS.')).toBeTruthy();
        expect(section.textContent).toContain('All clocks of this run: 3,209,000 ticks from 9 requests');
    });

    it('is left out for results kept before the ticks were counted', () => {
        const { container } = render(<DetailsPanel {...empty} />);
        expect(container.querySelector('[data-nerd-stats]')).toBeNull();
    });
});
