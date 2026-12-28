import { phaseCrossings } from '../plan/phase-crossings';
import type { SubtickWindowCycle } from '../../common/subtick-window-cycle';
import { targetInsertersOf, targetItemOf, targetMachinesOf } from '../sequence/cycle/target-ends';
import { ownWindowClocks } from '../sequence/unplanned-inserter-clock';
import type { Config } from '../../config';
import type { OpenRange } from '../../data-types';
import type { Logger } from '../../common/logger';
import { withMembersUnread, SimulatorExecutionError } from '../plan/run-backend';
import { wholeCounterOf } from '../plan/clock-window-cycle-limit';
import { assessTargetProduction, TargetProduction } from '../assessment';
import { LCM_STABILITY_TOLERANCE, type FractionalSwings } from '../plan/unclocked-run-types';
import { provenRepeatBin } from '../plan/unclocked-run-helpers';
import { runBuild, type TrialRun } from '../plan/unclocked-run-build';
import { exportShortfallOfBins, exportedItemsOf } from './export-delivery';
import { beginTickLoop } from '../run-log/tick-ledger';
import { buildAsBuiltConfig, clockBuildRun, quietLogger } from './trial-core';
import { measuredAmountOf } from './trial-long-run';

/** Crossings a phase run of the exhaustive check may take to resolve before it is judged on its last bin instead */
const PHASE_PROOF_CAP_CROSSINGS = 48;




/** What checking every start phase of the window cycle found (see exhaustiveStartPhases) */
export interface ExhaustiveStartPhasesOutcome {
    /** The eternal cycle every phase settles into holds the expected output; false as soon as one does not */
    holds: boolean;
    /** Phases simulated; the whole window cycle, or fewer when one failed */
    phases_checked: number;
    /** First failing phase, as the windows are rotated for it */
    failed_start_offset?: number;
    /** Items a window cycle of the failing phase's cycle moved */
    failed_output_items?: number;
    /** Under the strict target amount: the amount and evidence of the failing phase's cycle, or of its last bin at the cap */
    failed_target_production?: TargetProduction;
    failed_output_basis?: "long-run mean" | "one period";
    /** Every checked phase was resolved by proof: its own repeating cycle, or a merge into a proven orbit */
    proven: boolean;
    /** Phases that hit the cap unresolved and were judged on their last bin as a sample */
    unresolved_phases: number;
    /** Phases resolved by meeting a state of another phase's proven orbit */
    merged_phases: number;
    /** Ticks simulated over all phases */
    ticks: number;
}




/**
 * Checks every clock start phase of the window cycle, not a sample of them: in game a blueprint's machines can meet the
 * clock at any of its `period` ticks, and each meeting is a start phase. Exhausting them is affordable because a
 * phase's run is not run to a verdict of its own: it stops at the first crossing of the clock's phase 0 whose
 * simulation state was seen on a phase already resolved, and inherits that phase's eternal cycle — most phases fall
 * into the orbit of an earlier one within a few window cycles. A phase no earlier orbit catches runs until a crossing
 * repeats a state of its own run, which proves its cycle: every bin of it (a window cycle, or the merge with own fuel
 * clocks) has to be within the stability tolerance of the expected output. States of different phases compare at
 * these crossings because every clock of the build stands at the same place there; with fuel clocks of their own
 * moduli they do not, so those builds resolve each phase by its own repeat alone. Null when the check does not
 * apply: a window cycle without a finite whole-tick counter, or a build not on fixed clocks throughout, keeps the sampled check.
 *
 * What stays sampled here: moving-lane phases (varied one pickup at a time elsewhere), and the competing-takers
 * order, which is the one the game was observed to use.
 */
export function exhaustiveStartPhases(
    config: Config,
    decider_windows: Map<string, OpenRange[]>,
    window_cycle_ticks: number,
    logger: Logger,
    report?: (checked: number, total: number) => void,
    /** How the clock's runs plan, as the clock was planned (`fractionalSwingsOf`) */
    swings: FractionalSwings = {},
): ExhaustiveStartPhasesOutcome | null {
    // under whole-counter checks a p/q-tick window cycle's phases are those of its counter's p ticks
    const counter_ticks = wholeCounterOf(window_cycle_ticks, swings.exact_window_cycle)?.window_cycle_ticks ?? window_cycle_ticks;
    if (!Number.isInteger(counter_ticks)) {
        return null;
    }
    const as_built = buildAsBuiltConfig(config, decider_windows, window_cycle_ticks);
    const proof_bin = provenRepeatBin(as_built, window_cycle_ticks, swings.exact_window_cycle);
    if (proof_bin === null) {
        return null;
    }
    const quiet = quietLogger(logger);
    // one run with the full machinery gives the crafting cycle plan, the expected output and the output inserters,
    // which rotating the windows changes nothing of; every phase's cold build reuses them
    const base = runBuild(as_built, { ...swings, logger: quiet, cold_start: true, output_belt: true, factorio_states: false });
    if (base.stability_check.fluid_balance !== undefined) {
        return exhaustiveFluidStartPhases(config, decider_windows, window_cycle_ticks, counter_ticks, quiet, report, swings);
    }
    const stride_window_cycles = proof_bin.ticks / window_cycle_ticks;
    // the belts with a consumption rate are held to what their consumers take, in the bins the output is
    const registry = base.entity_registry, target = targetItemOf(config.setpoint);
    const output_ids = new Set(targetMachinesOf(target, registry)
        .flatMap(machine => targetInsertersOf(machine, target, registry).map(inserter => inserter.entity_id.id)));
    const exported = exportedItemsOf(registry, output_ids, target.item);
    // at a crossing of one phase's run a fuel clock of its own modulus stands elsewhere than at another's, so only
    // a build whose clocks all share the window cycle merges phases into one another's orbits
    // (the build as built gives every window as the config's, so those of the user are read off the config itself)
    const own_clocks = Array.from(base.inserter_clocks.values()).filter(clock => clock.kind !== "own-windows").concat(...ownWindowClocks(config, window_cycle_ticks).values());
    const can_merge = stride_window_cycles === 1 && !own_clocks.some(clock => clock.own_clock);
    const expected_per_bin = base.total_expected_output * stride_window_cycles;
    const tolerance = LCM_STABILITY_TOLERANCE * stride_window_cycles;

    const orbit_of = new Map<string, number>();
    const orbit_holds: boolean[] = [];
    const outcome: ExhaustiveStartPhasesOutcome = {
        holds: true, phases_checked: 0, proven: true, unresolved_phases: 0, merged_phases: 0, ticks: 0,
    };

    for (let offset = 0; offset < counter_ticks && outcome.holds; offset++) {
        const rotated_config = offset === 0 ? as_built : buildAsBuiltConfig(config, decider_windows, window_cycle_ticks, undefined, "built", offset);
        const rows = phaseCrossings(rotated_config, swings, offset, proof_bin.ticks, PHASE_PROOF_CAP_CROSSINGS,
            output_ids, exported, can_merge ? orbit_of.keys() : []);
        let current = rows[0];
        const now = () => current.tick;
        const dropped = () => current.dropped;
        const exportedDrops = () => current.exports;
        const exports_at: number[][] = [];
        // the exports that fell short in the bins `from` on (a cumulative count at each crossing, ending with `last`)
        const exportsShort = (from: number, last: number[], proven: boolean) => exported.some((it, at) => {
            const counts = exports_at.slice(from).map(counted => counted[at]).concat(last[at]);
            const delivered = counts.slice(1).map((count, index) => count - counts[index]);
            return delivered.length > 0 && exportShortfallOfBins(it, delivered, proof_bin.ticks, proven) !== null;
        });
        // the phase's run, from the cold build's tick 0
        const ledger = beginTickLoop("phase_proof", now);

        // the rotated windows enable at tick t what the unrotated enable at t - offset, so the unrotated clock's
        // phase 0 falls on the local ticks offset, offset + bin, ...: the crossings every phase's states compare at
        const own_crossing = new Map<string, number>();
        const keys_of_run: string[] = [];
        const drops_at: number[] = [];
        let run_holds: boolean | null = null;
        let run_output: number | null = null;
        let run_target: TargetProduction | undefined;
        let run_proven = true;
        for (let crossing = 0; run_holds === null; crossing++) {
            current = rows[crossing];
            if (!current) throw new SimulatorExecutionError("The simulator stopped before a phase crossing was resolved.");
            const key = current.key;
            const earlier = own_crossing.get(key);
            if (earlier !== undefined) {
                // the run's own cycle: the bins from `earlier` repeat forever
                const cycle = drops_at.slice(earlier + 1).concat(dropped()).map((drops, index, all) =>
                    drops - (index === 0 ? drops_at[earlier] : all[index - 1]));
                // under the strict amount the cycle's total must not fall short either, and its mean is not rounded
                const total = dropped() - drops_at[earlier];
                const mean = total / (cycle.length * stride_window_cycles);
                run_target = assessTargetProduction({ total, expected_total: expected_per_bin * cycle.length,
                    output_items_per_window_cycle: mean }, true);
                run_holds = cycle.every(items => Math.abs(items - expected_per_bin) <= tolerance)
                    && run_target.valid
                    && !exportsShort(earlier, exportedDrops(), true);
                run_output = mean;
                break;
            }
            const orbit = can_merge ? orbit_of.get(key) : undefined;
            if (orbit !== undefined) {
                run_holds = orbit_holds[orbit];
                outcome.merged_phases++;
                break;
            }
            if (crossing >= PHASE_PROOF_CAP_CROSSINGS) {
                // unresolved: judged on its last bin, a sample as the shifted runs of the sampled check are
                const last_bin = dropped() - drops_at[drops_at.length - 1];
                run_target = assessTargetProduction({ total: last_bin, expected_total: expected_per_bin,
                    output_items_per_window_cycle: last_bin / stride_window_cycles }, false);
                run_holds = run_target.valid && Math.abs(last_bin - expected_per_bin) <= tolerance
                    && !exportsShort(exports_at.length - 1, exportedDrops(), false);
                run_output = last_bin / stride_window_cycles;
                run_proven = false;
                outcome.unresolved_phases++;
                break;
            }
            own_crossing.set(key, crossing);
            keys_of_run.push(key);
            drops_at.push(dropped());
            exports_at.push(exportedDrops());
        }
        // only an orbit that held is one a later phase may inherit (a failed one ends the check in any case)
        if (can_merge && run_proven && run_holds) {
            const orbit_id = orbit_holds.push(run_holds!) - 1;
            for (const key of keys_of_run) {
                orbit_of.set(key, orbit_id);
            }
        }
        outcome.ticks += now();
        ledger?.close();
        outcome.phases_checked++;
        outcome.proven &&= run_proven;
        report?.(outcome.phases_checked, counter_ticks);
        if (run_holds === false) {
            outcome.holds = false;
            outcome.failed_start_offset = offset;
            if (run_output !== null) {
                outcome.failed_output_items = run_output;
            }
            if (run_target !== undefined) {
                outcome.failed_target_production = run_target;
                outcome.failed_output_basis = run_proven || stride_window_cycles > 1 ? "long-run mean" : "one period";
            }
        }
    }
    logger.log(`Exhaustive start phases: ${outcome.phases_checked} of ${counter_ticks} checked, ${outcome.merged_phases} merged into earlier orbits, `
        + `${outcome.unresolved_phases} unresolved, ${outcome.ticks} ticks${outcome.holds ? "" : `, failed at offset ${outcome.failed_start_offset}`}`);
    return outcome;
}




/** Fluid phases use the native verdict so a repeating denial cannot be hidden by the output count. */
function exhaustiveFluidStartPhases(
    config: Config, windows: Map<string, OpenRange[]>, period: number, counter_ticks: number,
    logger: Logger, report: ((checked: number, total: number) => void) | undefined, swings: FractionalSwings,
): ExhaustiveStartPhasesOutcome {
    const result: ExhaustiveStartPhasesOutcome = {
        holds: true, phases_checked: 0, proven: true, unresolved_phases: 0, merged_phases: 0, ticks: 0,
    };
    for (let offset = 0; offset < counter_ticks; offset++) {
        const run = withMembersUnread(() => clockBuildRun(config, windows, period, logger,
            { ...swings, main_clock_shift: offset, warmup_window_cycles: 0, factorio_states: false }));
        const check = run.stability_check;
        const amount = measuredAmountOf(check);
        const settling = check.fluid_balance?.settling;
        result.ticks += run.ticks_simulated + (settling === undefined ? 0 : settling.first_repeat_tick + check.fluid_balance!.period_ticks);
        result.phases_checked++;
        report?.(result.phases_checked, counter_ticks);
        if (settling === undefined) {
            result.proven = false;
            result.unresolved_phases++;
        }
        if (!check.holds || !amount.target_production.valid) {
            result.holds = false;
            result.failed_start_offset = offset;
            result.failed_output_items = check.actual_output_items;
            result.failed_target_production = amount.target_production;
            result.failed_output_basis = amount.output_basis;
            break;
        }
    }
    return result;
}




/**
 * The stability check of a lane-phase start's run, judged over its repeating cycle where the run went on with nothing
 * cut (see `pickup_phase_cycles` of runAsBuiltCheck): a run that holds its first window cycle but does not stay at the
 * expected output does not hold, and reports the lowest window cycle of the cycle it ends in.
 */
export function overItsCycle(run: TrialRun): TrialRun["stability_check"] {
    const cycle = run.disturbance_trial;
    if (!run.stability_check.holds || cycle === undefined || cycle.recovers) {
        return run.stability_check;
    }
    const ends = cycle.trials[0]?.ends_in ?? [];
    const export_shortfalls = cycle.trials[0]?.export_shortfalls;
    return {
        ...run.stability_check,
        holds: false,
        actual_output_items: ends.length > 0 ? Math.min(...ends) : run.stability_check.expected_output_items - 1,
        repeat_window_cycles: ends.length || undefined,
        repeat_output_items: ends.length > 1 ? ends.reduce((sum, items) => sum + items, 0) : undefined,
        ...(export_shortfalls !== undefined && { export_shortfalls }),
    };
}




/**
 * The shifts of the main clock (in ticks of its window cycle) the shifted starts of a clock-only check run from, besides the
 * unshifted start: `phases` - 1 of them, `step` = floor(window cycle / phases) whole ticks apart from `step` on and within
 * the window cycle, as they always have been.
 *
 * Under whole-counter checks (`counter`, a p/q-tick window cycle) a start is a position u/q (u < p) of the clock in its window cycle:
 * the p starts of the counter are the p distinct rotations of the windows, no two of them the same start, and nothing in
 * the clock's arithmetic tells which of them a build fails from (that is the cold build's doing), so they are sampled:
 * the same whole-tick positions, each at another of the q sub-tick fractions, `m * q / phases` for the m-th, spread
 * evenly over them (every fraction where q < phases). Every start's judged counter holds each of the q fractions once,
 * so the fraction differs between starts only in the order the window cycles come in after the start. A failing start that
 * is none of these can be missed, as one between the whole-tick positions could be before.
 */
export function startShiftsOf(window_cycle_ticks: number, counter: SubtickWindowCycle | null, phases: number): number[] {
    const step = Math.max(1, Math.floor(window_cycle_ticks / phases));
    const shifts: number[] = [];
    for (let m = 1, offset = step; offset < window_cycle_ticks && m < phases; m++, offset += step) {
        if (counter === null) {
            shifts.push(offset);
            continue;
        }
        const { window_cycle_ticks: p, scale: q } = counter;
        const position = offset * q + Math.floor(m * q / phases) % q;
        // one division, so the shift stays inside the window cycle as it is (see buildAsBuiltConfig)
        shifts.push((position < p ? position : offset * q) / q);
    }
    return shifts;
}
