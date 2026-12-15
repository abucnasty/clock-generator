// @vitest-environment happy-dom
import { screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { show } from '../test/fixtures';
import { SwingComparison } from './SwingComparison';

it('names grouped inserters with the same compact plural range as the Build view', () => {
    show(<SwingComparison data={{ window_cycle_ticks: 108, inserters: [5, 2, 3, 4].map(id =>
        ({ label: `Inserter ${id}`, planned: [12], clocked: [13] })) }} />);
    expect(screen.getByText('Inserters 2–5')).toBeTruthy();
});
