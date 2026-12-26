// @vitest-environment happy-dom
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config, ConfigValidation } from 'clock-generator/browser';
import type { ValidationState } from '../simulationWorkerState';
import { CHECK_TEXT } from '@/utils/checkThenGenerate';
import { CheckPlanSection } from './CheckPlanSection';

// The plan itself is under test in TransferPlanPanel.test.tsx; here, when the section shows it
vi.mock('@/components/TransferPlanPanel', () => ({
    TransferPlanPanel: () => <div role="table" aria-label="Swing Plan" />,
}));

type Props = Parameters<typeof CheckPlanSection>[0];
const config = {} as Config;
const result = { output_swings_per_cycle: 2, cycle_ticks: 60, used_lcm: 1, window_cycle_ticks: 60, transfer_plan: { entities: [], computed_lcm: 1 } } as unknown as ConfigValidation;
const valid = (): ValidationState => ({ status: 'valid', config, validation: result });
let props: Props, rerender: ReturnType<typeof render>['rerender'];
function show(changes: Partial<Props> = {}) {
    props = { ...props, ...changes };
    rerender(<CheckPlanSection {...props} />);
    return screen.queryByRole('table', { name: 'Swing Plan' }) !== null;
}
beforeEach(() => {
    props = { validation: valid(), check_status: 'valid', busy: false, onCheckOnly: vi.fn(), note: null };
    ({ rerender } = render(<CheckPlanSection {...props} />));
});
describe('the swing plan of the last check', () => {
    it('is shown after a check, and stays while the next check runs', () => {
        expect(show()).toBe(true);
        expect(show({ validation: { status: 'running', config }, check_status: 'running', busy: true })).toBe(true);
        expect(screen.getByText(CHECK_TEXT.checking)).toBeDefined();
        expect(show({ validation: valid(), check_status: 'valid', busy: false })).toBe(true);
    });
    it('is marked out of date after an edit', () => {
        expect(show({ check_status: 'out-of-date' })).toBe(true);
        expect(screen.getByText(CHECK_TEXT.planOutOfDate)).toBeDefined();
    });
    it('says of a fluid only how long the cycles are, and of an item its swings', () => {
        const said = (fields: Partial<ConfigValidation>) => {
            show({ validation: { status: 'valid', config, validation: { ...result, ...fields } } });
            return document.querySelector('.MuiAlert-message')!.textContent;
        };
        expect(said({ output_swings_per_cycle: 0, cycle_ticks: 1800, used_lcm: 4, window_cycle_ticks: 7200 }))
            .toBe('The output is a fluid, so no output inserter swings. An output cycle has 1800 ticks, and the clock repeats every 7200 ticks (4 output cycles).');
        expect(said({})).toBe('Each output machine has 2 output swings per 60-tick output cycle, shared equally across its output inserters, '
            + 'and the window cycle time is 60 ticks (1 output cycle). Generating may still use fewer swings if this count does not hold the rate.');
    });
    it('is gone when the build is replaced, and when the check fails', () => {
        expect(show({ validation: { status: 'none' }, check_status: 'none' })).toBe(false);
        expect(show({ validation: { status: 'invalid', config, message: 'Cannot check' }, check_status: 'invalid' })).toBe(false);
        expect(screen.getByText(CHECK_TEXT.planFailed)).toBeDefined();
    });
});
