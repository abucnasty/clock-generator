import { type PlanningOverrides } from "../config/planning-period";
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../config';
import { config_paths } from '../config/config-paths';
import { loadConfigFromFile } from '../config/loader';
import { ClockWindowCycleLimitError } from './plan/clock-window-cycle-limit';
import type { BlueprintGenerationResult, GenerateClockOptions } from './plan/unclocked-run-types';
import type { UnclockedRun } from './plan/unclocked-run-build';
import { generateClockWithSwingBackoff } from './generate/generate-clock';
import { primitiveRoundRobinPollingOptionsSupported } from './candidates/round-robin-polling-primitive-verified';
import type { PrimitiveRoundRobinPollingAttemptReport } from './candidates/round-robin-polling-primitive-policy';

const mocks = vi.hoisted(() => ({
    unclockedRun: vi.fn(),
    clockOfPlan: vi.fn(),
    checkedClock: vi.fn(),
    roundRobinPollingClock: vi.fn(),
    timeStudyWindowsClock: vi.fn(),
    exhaustClockOfPlan: vi.fn(),
    verifiedPrimitiveRoundRobinPollingClock: vi.fn(),
}));

vi.mock('./plan/unclocked-run', async importOriginal => {
    const actual = await importOriginal<typeof import('./plan/unclocked-run')>();
    return { ...actual, clockOfPlan: mocks.clockOfPlan, checkedClock: mocks.checkedClock };
});

vi.mock('./plan/unclocked-run-build', async importOriginal => {
    const actual = await importOriginal<typeof import('./plan/unclocked-run-build')>();
    return { ...actual, unclockedRun: mocks.unclockedRun };
});

vi.mock('./candidates/round-robin-polling-primitive-verified', async importOriginal => {
    const actual = await importOriginal<typeof import('./candidates/round-robin-polling-primitive-verified')>();
    return { ...actual, verifiedPrimitiveRoundRobinPollingClock: mocks.verifiedPrimitiveRoundRobinPollingClock };
});

vi.mock('./candidates/round-robin-polling', async importOriginal => {
    const actual = await importOriginal<typeof import('./candidates/round-robin-polling')>();
    return { ...actual, roundRobinPollingClock: mocks.roundRobinPollingClock };
});

vi.mock('./candidates/time-study-windows', async importOriginal => {
    const actual = await importOriginal<typeof import('./candidates/time-study-windows')>();
    return { ...actual, timeStudyWindowsClock: mocks.timeStudyWindowsClock };
});

// the plans here are mocks, with no build for the windows by arithmetic to be made from: the arithmetic refuses them
vi.mock('./plan/batched-arithmetic', async importOriginal => {
    const actual = await importOriginal<typeof import('./plan/batched-arithmetic')>();
    return { ...actual, batchedSwingsWindowsByArithmetic: () => { throw new actual.ArithmeticWindowsNotApplicable('a mocked plan'); } };
});

vi.mock('./candidates/exhaust-clock', async importOriginal => {
    const actual = await importOriginal<typeof import('./candidates/exhaust-clock')>();
    return { ...actual, exhaustClockOfPlan: mocks.exhaustClockOfPlan };
});

const quiet = { log() {}, warn() {}, error() {}, debug() {} };
const accepted_report: PrimitiveRoundRobinPollingAttemptReport = {
    strategy: 'primitive-grouped', eligibility: 'separate-windows-only', outcome: 'accepted', attempts: [],
};

let original: Config;

function config(overrides?: PlanningOverrides, counts: Config['setpoint']['counts'] = original.setpoint.counts): Config {
    return { ...original, setpoint: { ...original.setpoint, counts }, overrides,
        inserters: original.inserters.map(inserter => ({ ...inserter, overrides: undefined })) };
}

function result(count: number, holds: boolean, primitive = false): BlueprintGenerationResult {
    return {
        used_terminal_swing_count: primitive ? 2 : count,
        ...(primitive && { primitive_round_robin_polling: {
            strategy: 'primitive-grouped', trigger: 'initial-period-limit', requested_terminal_swing_count: 602,
            terminal_swing_count: 1, grouped_cycles: 1, construction_key: 'test-construction',
            options: { share_windows: false, feeder_offset: 16, surplus_guard: false }, loop_refinement: false,
        } }),
        stability_check: { holds, actual_output_items: primitive ? 16 : holds ? 32 : 16, expected_output_items: 32, used_lcm: 1,
            as_built: { holds, actual_output_items: primitive ? 32 : holds ? 32 : 16, start_phases_checked: 12, long_run_proven: false } },
    } as unknown as BlueprintGenerationResult;
}

function refusalFor(candidate: Config): ClockWindowCycleLimitError {
    return new ClockWindowCycleLimitError({ terminal_swing_count: 602, base_cycle_ticks: 24080,
        computed_lcm: 605, effective_lcm: 605, window_cycle_ticks: 14568400, limit_ticks: 500000 },
    { config_json: JSON.stringify(candidate), terminal_swing_count: 602 });
}

function report(outcome: 'inapplicable' | 'failed', reason: string): PrimitiveRoundRobinPollingAttemptReport {
    return { strategy: 'primitive-grouped', eligibility: 'separate-windows-only', outcome, reason,
        attempts: outcome === 'failed' ? [{ construction_key: 'one', stage: 'as-built', reason }] : [] };
}

function preparedPlan(candidate: Config): UnclockedRun {
    return { config: candidate, logger: quiet, run: { output_cycle_plan: { exhaust: undefined }, entity_registry: {}, duration: {} } } as unknown as UnclockedRun;
}

function prepareOrdinaryRun(candidate: Config): void {
    const refusal = refusalFor(candidate);
    mocks.unclockedRun.mockImplementation((next: Config) => {
        if (next.overrides?.terminal_swing_count === undefined) throw refusal;
        return preparedPlan(next);
    });
    mocks.clockOfPlan.mockReturnValue({ windows: new Map() });
    mocks.checkedClock.mockImplementation((plan: UnclockedRun) => {
        const count = plan.config.overrides?.terminal_swing_count ?? 602;
        return result(count, count !== 550);
    });
    mocks.roundRobinPollingClock.mockReturnValue(null);
    mocks.timeStudyWindowsClock.mockReturnValue(result(1, true));
    mocks.exhaustClockOfPlan.mockReturnValue(result(1, true));
}

describe('verified primitive bootstrap orchestration', () => {
    const options: GenerateClockOptions = { logger: quiet, verify_as_built: true };

    beforeAll(async () => {
        const loaded = await loadConfigFromFile(config_paths.ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED);
        original = { ...loaded, overrides: undefined,
            inserters: loaded.inserters.map(inserter => ({ ...inserter, overrides: undefined })) };
    });

    beforeEach(() => vi.clearAllMocks());

    it('tries the primitive once only for the initial typed period refusal and preserves its planner count', () => {
        const candidate = config();
        prepareOrdinaryRun(candidate);
        const constructed = result(1, true, true);
        mocks.verifiedPrimitiveRoundRobinPollingClock.mockReturnValue({ clock: constructed, report: accepted_report });

        const generated = generateClockWithSwingBackoff(candidate, options);

        expect(mocks.verifiedPrimitiveRoundRobinPollingClock).toHaveBeenCalledTimes(1);
        expect(mocks.verifiedPrimitiveRoundRobinPollingClock).toHaveBeenCalledWith(candidate, options, 602);
        expect(mocks.unclockedRun).toHaveBeenCalledTimes(1); // 602 was refused arithmetically; no simulation was invented.
        expect(mocks.checkedClock).not.toHaveBeenCalled();
        expect(generated.used_terminal_swing_count).toBe(2); // Preserve the legacy aggregate report.
        expect(generated.primitive_round_robin_polling?.terminal_swing_count).toBe(1);
        expect(generated.stability_check.actual_output_items).toBe(16); // Planner output is diagnostic, not as-built verdict.
        expect(generated.swing_backoff_report).toMatchObject({ triggered: false, initial_terminal_swing_count: 1,
            initial_attempt: { terminal_swing_count: 1, holds: true, actual_output_items: 32 }, attempts: [],
            primitive_grouped_attempt: accepted_report,
            window_cycle_limit_pruning: { requested_terminal_swing_count: 602 } });
    });

    it.each([
        ['inapplicable/refused', report('inapplicable', 'not supported')],
        ['failed/incomplete', report('failed', 'the as-built check did not hold')],
        ['incomplete recovery', { ...report('failed', 'recovery was incomplete'), attempts: [{ construction_key: 'one', stage: 'recovery', reason: 'recovery was incomplete' }] }],
    ] as const)('falls back unchanged after one primitive %s result', (_name, primitive_report) => {
        const candidate = config();
        prepareOrdinaryRun(candidate);
        mocks.verifiedPrimitiveRoundRobinPollingClock.mockReturnValue({ clock: null, report: primitive_report });

        const generated = generateClockWithSwingBackoff(candidate, options);

        expect(mocks.verifiedPrimitiveRoundRobinPollingClock).toHaveBeenCalledTimes(1);
        expect(mocks.verifiedPrimitiveRoundRobinPollingClock).toHaveBeenCalledWith(candidate, options, 602);
        expect(mocks.unclockedRun.mock.calls.map(([next]) => next.overrides?.terminal_swing_count)).toEqual([undefined, 550, 495]);
        expect(mocks.checkedClock.mock.calls.map(([plan]) => plan.config.overrides?.terminal_swing_count)).toEqual([550, 495]);
        expect(generated.used_terminal_swing_count).toBe(495);
        expect(generated.swing_backoff_report).toMatchObject({ triggered: true, initial_terminal_swing_count: 550,
            initial_attempt: { terminal_swing_count: 550, holds: false },
            attempts: [{ terminal_swing_count: 495, holds: true }], primitive_grouped_attempt: primitive_report,
            window_cycle_limit_pruning: { requested_terminal_swing_count: 602 } });
    });

    it('propagates unexpected primitive adapter errors without starting arithmetic fallback', () => {
        const candidate = config();
        prepareOrdinaryRun(candidate);
        const unexpected = new Error('unexpected adapter failure');
        mocks.verifiedPrimitiveRoundRobinPollingClock.mockImplementation(() => { throw unexpected; });

        expect(() => generateClockWithSwingBackoff(candidate, options)).toThrow(unexpected);
        expect(mocks.verifiedPrimitiveRoundRobinPollingClock).toHaveBeenCalledTimes(1);
        expect(mocks.unclockedRun).toHaveBeenCalledTimes(1);
        expect(mocks.checkedClock).not.toHaveBeenCalled();
    });

    it('does not invoke primitive bootstrap for an in-budget first result', () => {
        const candidate = config();
        mocks.unclockedRun.mockImplementation((next: Config) => preparedPlan(next));
        mocks.clockOfPlan.mockReturnValue({ windows: new Map() });
        mocks.checkedClock.mockImplementation((plan: UnclockedRun) => result(plan.config.overrides?.terminal_swing_count ?? 3, true));

        const generated = generateClockWithSwingBackoff(candidate, options);

        expect(generated.stability_check.holds).toBe(true);
        expect(mocks.verifiedPrimitiveRoundRobinPollingClock).not.toHaveBeenCalled();
    });

    it('does not invoke primitive bootstrap from a custom generator', () => {
        const candidate = config();
        const refusal = refusalFor(candidate);
        const custom = vi.fn((next: Config) => {
            if (next.overrides?.terminal_swing_count === undefined) throw refusal;
            return result(next.overrides.terminal_swing_count, true);
        });

        expect(generateClockWithSwingBackoff(candidate, options, custom).stability_check.holds).toBe(true);
        expect(custom.mock.calls.map(([next]) => next.overrides?.terminal_swing_count)).toEqual([undefined, 550]);
        expect(mocks.verifiedPrimitiveRoundRobinPollingClock).not.toHaveBeenCalled();
    });

    it.each([
        ['explicit count', () => config({ terminal_swing_count: 602 }), options],
        ['fractional swings', () => config(), { ...options, fractional_swings: true as const }],
        ['destroyed target', () => config(undefined, 'destroyed'), options],
    ] as const)('does not bootstrap the %s path', (_name, makeConfig, asked) => {
        const candidate = makeConfig();
        const refusal = refusalFor(candidate);
        mocks.unclockedRun.mockImplementation(() => { throw refusal; });

        expect(() => generateClockWithSwingBackoff(candidate, asked)).toThrow(refusal);
        expect(mocks.verifiedPrimitiveRoundRobinPollingClock).not.toHaveBeenCalled();
        expect(mocks.unclockedRun).toHaveBeenCalledTimes(1);
    });

    it('does not bootstrap with a manual LCM', () => {
        const candidate = config({ lcm: 11 });
        prepareOrdinaryRun(candidate);
        mocks.checkedClock.mockImplementation((plan: UnclockedRun) => result(plan.config.overrides?.terminal_swing_count ?? 602, true));
        expect(primitiveRoundRobinPollingOptionsSupported(candidate, options)).toBe(false);

        try { generateClockWithSwingBackoff(candidate, options); }
        catch (error) { expect(error).toBeInstanceOf(ClockWindowCycleLimitError); }

        expect(mocks.verifiedPrimitiveRoundRobinPollingClock).not.toHaveBeenCalled();
    });

    it.each([
        ['shared-only request', () => config(), { ...options, shared_windows: true }],
        ['derived windows', () => config({ derive_clock_windows: true }), options],
        ['fuel hand room', () => config(), { ...options, fuel_hand_room: true }],
    ] as const)('does not bootstrap with %s', (_name, makeConfig, actual_options) => {
        const candidate = makeConfig();
        prepareOrdinaryRun(candidate);
        mocks.checkedClock.mockImplementation((plan: UnclockedRun) => result(plan.config.overrides?.terminal_swing_count ?? 602, true));
        expect(primitiveRoundRobinPollingOptionsSupported(candidate, actual_options)).toBe(false);
        if (actual_options.shared_windows === true) mocks.roundRobinPollingClock.mockReturnValue(result(550, true));

        const generated = generateClockWithSwingBackoff(candidate, actual_options);

        expect(generated.stability_check.holds).toBe(true);
        expect(mocks.verifiedPrimitiveRoundRobinPollingClock).not.toHaveBeenCalled();
        if (candidate.overrides?.derive_clock_windows === true) {
            expect(mocks.timeStudyWindowsClock).toHaveBeenCalledTimes(1);
            expect(mocks.unclockedRun).not.toHaveBeenCalled();
        } else {
            expect(mocks.unclockedRun.mock.calls[0][0]).toBe(candidate);
            expect(mocks.unclockedRun).toHaveBeenCalledTimes(2);
        }
    });
});
