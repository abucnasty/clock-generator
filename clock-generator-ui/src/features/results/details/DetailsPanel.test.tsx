// @vitest-environment happy-dom
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DetailsPanel } from './DetailsPanel';

const empty = { insights: [], shift_options: null, swing_backoff_report: null, fuel_view: null };

describe('Stats for nerds', () => {
    it('shows clock metrics as six rows and keeps the clock notes below them', () => {
        const { container } = render(<DetailsPanel {...empty}
            made_by={[{ ticks: { prepare: 2000, warm_up: 40_000, judged: 370_000 }, ms: 1000, clocks: 2, planning: true }]} />);
        const section = container.querySelector('details[data-nerd-stats]')!;
        expect(section.hasAttribute('open')).toBe(false);
        fireEvent.click(screen.getByText('Stats for nerds'));
        const table = within(section as HTMLElement).getByRole('table', { name: 'Clock statistics' });
        expect(within(table).getAllByRole('rowheader').map(cell => cell.textContent))
            .toEqual(['Preparation', 'Warm-up', 'Checking', 'Total ticks', 'Time', 'Speed (UPS)']);
        expect(within(table).getAllByRole('cell').map(cell => cell.textContent))
            .toEqual(['2,000', '40,000', '370,000', '412,000', '1.0 s', '≈ 412,000']);
        for (const line of ['Includes the planning simulation.', 'The original ticks and time were shared by 2 clocks.']) {
            const note = within(section as HTMLElement).getByText(line);
            expect(table.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        }
    });

    it('is left out for results kept before the ticks were counted', () => {
        const { container } = render(<DetailsPanel {...empty} />);
        expect(container.querySelector('[data-nerd-stats]')).toBeNull();
    });
});
