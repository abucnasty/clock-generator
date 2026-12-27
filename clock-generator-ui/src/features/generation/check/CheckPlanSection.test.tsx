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
const config = { setpoint: { items_per_second: 120, copies: 2 } } as Config;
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
    it('says of a fluid its period and the amount made in it, and of an item its swings', () => {
        const said = (fields: Partial<ConfigValidation>, copies = 2) => {
            show({ validation: { status: 'valid', config: { setpoint: { ...config.setpoint, copies } } as Config, validation: { ...result, ...fields } } });
            return document.querySelector('.MuiAlert-message')!.textContent;
        };
        expect(said({ output_swings_per_cycle: 0, cycle_ticks: 1800, used_lcm: 4, window_cycle_ticks: 7200 }))
            .toBe('Period: 7200 ticks. The output is a fluid, so no output inserter swings. Each copy makes 7200 of it in a period.');
        expect(said({ output_swings_per_cycle: 0, cycle_ticks: 1800, used_lcm: 4, window_cycle_ticks: 7200 }, 1))
            .toContain('The build makes 14400 of it in a period.');
        expect(said({})).toBe('Period: 60 ticks. Each output machine makes 2 output swings a period, 2 in a row, shared equally across its output inserters. '
            + 'Generating may still use fewer swings in a row if this count does not hold the rate.');
        expect(said({ output_swings_per_cycle: 1, cycle_ticks: 32, used_lcm: 4, window_cycle_ticks: 128 }))
            .toContain('Period: 128 ticks. Each output machine makes 4 output swings a period, 1 in a row, shared');
        // machines of unequal speed: 7 is their mean
        expect(said({ output_swings_per_cycle: 7, machine_output_swings: [4, 10], cycle_ticks: 10_080, window_cycle_ticks: 10_080 }))
            .toContain('Each output machine makes 4–10 output swings a period, 4–10 in a row, shared');
        expect(said({ machine_output_swings: [2], shared_output_container: true }))
            .toContain('Each output machine, or group of output machines that fill one container, makes 2 output swings a period, 2 in a row, shared');
        expect(said({ counts: 'destroyed' }))
            .toContain('Each machine that destroys the item gets 2 input swings a period, 2 in a row, shared equally across the inserters that bring the item in.');
    });
    it('is gone when the build is replaced, and when the check fails', () => {
        expect(show({ validation: { status: 'none' }, check_status: 'none' })).toBe(false);
        expect(show({ validation: { status: 'invalid', config, message: 'Cannot check' }, check_status: 'invalid' })).toBe(false);
        expect(screen.getByText(CHECK_TEXT.planFailed)).toBeDefined();
    });
});
