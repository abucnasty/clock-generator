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
    it('is gone when the build is replaced, and when the check fails', () => {
        expect(show({ validation: { status: 'none' }, check_status: 'none' })).toBe(false);
        expect(show({ validation: { status: 'invalid', config, message: 'Cannot check' }, check_status: 'invalid' })).toBe(false);
        expect(screen.getByText(CHECK_TEXT.planFailed)).toBeDefined();
    });
});
