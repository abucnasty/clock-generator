import type { Config } from '../../config';
import type { WindowCycle } from '../../common/subtick-window-cycle';
import type { Logger } from '../../common/logger';
import { copiesRecoveryProofRows, type DisturbanceTrialVerdict } from './disturbance-trial';
import { materializeReturnWitnesses, withCopiesTrial, type ProofLedgerRow, type ReturnWitness } from '../assessment';
import { verificationPlanningConfigOf } from '../candidates/round-robin-polling-primitive-policy';
import type { SerializableClockWindows } from '../clock/clock';
import { withInternalTerminalSwingCount } from '../generate/output-swing-pass';
import { withTrialWiring, type BlueprintGenerationResult } from '../plan/unclocked-run-types';
import { copiesTrialOf } from '../shared-lanes/copies-verdict';
import { lossRunsOf, tryLossesOn, type LossRuns } from './trial';

/**
 * The losses of one finished clock, tried on their own (docs/stability.md). A search tries them only on the clock it is about to
 * select: the other clocks of its list are not tried, and say so (`ClockAlternative.untried_losses`).
 */

/** A finished clock as plain data, with what its loss trials read of it: the same for a run in this process and for a worker */
export interface UntriedLosses extends LossRuns {
    clock_windows: SerializableClockWindows;
    wired_inserters: number[];
    /** The output swings and crafting cycles the trials on one copy are planned with (`verificationPlanningConfigOf`) */
    planned: { terminal_swing_count?: number; lcm?: number };
    /** What the trials on the copies read beside it; absent where they are not made: switched off, or a copy loses swings on a lane */
    on_copies?: { terminal_swing_count: number; window_cycle: WindowCycle };
}

/** What the loss trials of one clock found */
export interface LossesTried {
    /** With what the copies found (`on_copies`); null where the trials could not be made */
    disturbance_trial: DisturbanceTrialVerdict | null;
    disturbance_trial_not_tried?: string;
    /** The recovery rows of the clock's proof ledger, and the return witnesses of those rows by their place among them */
    proof_rows: ProofLedgerRow[];
    return_witnesses?: ReturnWitness[];
}

export function untriedLossesOf(result: BlueprintGenerationResult, on_copies: boolean): UntriedLosses {
    const { terminal_swing_count, lcm } = verificationPlanningConfigOf({} as Config, result).overrides ?? {};
    return {
        ...lossRunsOf(result),
        wired_inserters: (result.subtick ?? result).schedule.inserter_combinators.flatMap(decider => decider.inserter_ids),
        planned: { ...(terminal_swing_count !== undefined && { terminal_swing_count }), ...(lcm !== undefined && { lcm }) },
        ...(on_copies && { on_copies: { terminal_swing_count: result.used_terminal_swing_count,
            window_cycle: result.simulation_duration.exact_ticks ?? result.simulation_duration.ticks } }),
    };
}

/** The recovery part of a clock's proof ledger, which says where a part of it was not tried */
export function recoveryRowsOf(one_copy: readonly ProofLedgerRow[], copies_trial: Parameters<typeof copiesRecoveryProofRows>[0], judged = true): ProofLedgerRow[] {
    const copies = copiesRecoveryProofRows(copies_trial);
    const missing = !judged || one_copy.length === 0
        || (copies_trial !== null && (copies_trial.not_tried !== undefined || copies.length === 0));
    return [...one_copy, ...copies, ...(missing ? [{ part: "recovery" as const, status: "not_tried" as const }] : [])];
}

/**
 * Tries the losses of one finished clock on its build: on one copy, then, where it gets back from each, on the copies that share a
 * lane. `config` is the build that is clocked, without its outside supply. It reads nothing of the other clocks.
 */
export function tryLossesOfClock(config: Config, clock: UntriedLosses, logger: Logger, report?: (detail: string) => void): LossesTried {
    const { wired_inserters, planned, on_copies, ...runs } = clock;
    const wired = new Set(wired_inserters.map(id => `inserter:${id}`));
    const wire = (build: Config) => withTrialWiring(build, () => wired);
    const one_copy = tryLossesOn(wire({ ...config, overrides: { ...config.overrides, ...planned } }), runs, logger, report);
    const copies = on_copies === undefined || one_copy.disturbance_trial?.survives !== true ? null
        : copiesTrialOf({ config: wire(withInternalTerminalSwingCount(config, on_copies.terminal_swing_count)), windows: runs.clock_windows,
            window_cycle_ticks: on_copies.window_cycle, expected_output_items: runs.expected_output_items }, "the selected clock", logger);
    const proof_rows = recoveryRowsOf(one_copy.recovery_proof_rows ?? [], copies);
    const return_witnesses = materializeReturnWitnesses("", proof_rows);
    return {
        disturbance_trial: withCopiesTrial(one_copy.disturbance_trial, copies), proof_rows,
        ...(one_copy.disturbance_trial_not_tried !== undefined && { disturbance_trial_not_tried: one_copy.disturbance_trial_not_tried }),
        ...(return_witnesses !== undefined && { return_witnesses }),
    };
}

let left_out = false;

/** Runs `make`, whose clocks leave out their loss trials where `leave` is set: only the clock that is selected is tried */
export function withLossesLeftOut<T>(leave: boolean, make: () => T): T {
    const before = left_out;
    left_out = leave;
    try {
        return make();
    } finally {
        left_out = before;
    }
}

export const lossesLeftOut = (): boolean => left_out;
