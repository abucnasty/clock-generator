import type { ClockAlternative } from "../../alternatives-types";
import type { DisturbanceTrialReport, LossOutcome } from "../../disturbance-trial";
import { clockProofOf } from "../../proof-ledger";
import type { observedAsBuiltCheck } from "../../trial-as-built";
import { belongsToJudgment } from "./provenance";
import type { ClockAssessment } from "../../trial-core";

/** Report order includes the undisturbed control. Counts describe logical trials, never simulator calls. */
export function lossFactsOf(report: DisturbanceTrialReport) {
    const tried = (row: LossOutcome) => ({
        loss: row.loss, planned: row.planned_trials, run: row.every_trial?.run ?? row.trials.length,
        recovered: row.every_trial?.recovered ?? row.trials.filter(t => t.recovers).length,
        outcome: row,
    });
    return [
        tried(report.undisturbed), ...report.losses.map(tried),
        ...report.not_tried.map(loss => ({ loss, planned: null, run: 0, recovered: null, outcome: null })),
    ];
}

function recoveryOf(a: ClockAssessment) {
    const result = a.disturbance_trial;
    if (result === null) {
        if (a.disturbance_trial_not_tried !== undefined) {
            return { status: "not_tried" as const, reason: a.disturbance_trial_not_tried };
        }
        return { status: a.holds ? "missing" as const : "skipped" as const };
    }
    const incomplete = result.not_tried !== undefined || a.disturbance_trial_not_tried !== undefined
        || result.on_copies?.not_tried !== undefined || (result.on_copies?.copies_not_judged?.length ?? 0) > 0;
    const status = !result.survives || result.on_copies?.survives === false ? "failed" : incomplete ? "partial" : "complete";
    return { status, result, reason: a.disturbance_trial_not_tried ?? result.on_copies?.not_tried,
        copies_not_judged_reasons: result.on_copies?.copies_not_judged_reasons };
}

/**
 * Read-only view of one occurrence. Keep raw proof, copy, lane and start records for the
 * protocol checker. The ordinary ledger summary alone never establishes plan completeness.
 */
export function trialFactsOf(clock: Omit<ClockAlternative, "ranking">, observation?: ReturnType<typeof observedAsBuiltCheck>) {
    const { assessment: a, result, return_witnesses } = clock;
    const check = result.stability_check.as_built;
    const trace = check && observation?.run && belongsToJudgment(check, observation.trace)
        && belongsToJudgment(observation.run.check, observation.trace) ? observation.trace : null;
    const coverage = check?.long_run_proven === undefined ? "unknown" : check.long_run_proven ? "proved" : "sampled";
    // The rate interval can be a replay after the first repeat. Never infer it from first_judged_tick.
    function event<T>(value: T, unit: string, ticks: number) {
        const interval = trace?.interval;
        const first_tick = interval && interval.end_tick - interval.first_tick === ticks ? interval.first_tick : null;
        return { trial: "cold_long_run", version: 1, coverage, first_tick, ticks, unit, value } as const;
    }
    const wakes = check?.wake_ups;
    const counters = check?.counters;
    return {
        verdict: clock.verdict, holds: a.holds, rounded: clock.rounded, deadlock_risks: clock.deadlock_risks,
        rates: { items_per_second: a.items_per_second, wake_ups_per_minute: a.wake_ups_per_minute,
            signals_per_minute: a.signals_per_minute ?? null, from_starts: a.wake_ups_from_starts ?? null },
        starts: check === undefined ? null : {
            status: !check.holds ? "failed" : check.start_phases_proven === true ? "proved" : "sampled",
            checked: check.start_phases_checked, failed_start_offset: check.failed_start_offset,
            trace, check,
        },
        start_dependence: a.start_dependence, output_wait: clock.judged_output_wait ?? null,
        checked_lanes: clock.checked_lanes ?? null, shared_lane_losses: a.shared_lane_losses ?? null,
        recovery: recoveryOf(a),
        proof: a.proof_ledger === undefined ? null : {
            rows: a.proof_ledger, witnesses: return_witnesses ?? null, summary: clockProofOf(a),
        },
        events: {
            wake_ups: wakes === undefined ? null : event(wakes.wake_ups_per_minute, "wakeups/minute", wakes.ticks),
            counters: counters === undefined ? null : event(counters.inserters, "per-minute by inserter", counters.ticks),
            // signalsPerMinuteOf combines measured inserter switch-ons with static chest-drill
            // windows per period. The interval describes the counters, never observed drill edges.
            signals: counters === undefined || a.signals_per_minute == null ? null
                : { ...event(a.signals_per_minute, "derived decider openings/minute", counters.ticks),
                    basis: "inserter counters and static drill schedule" as const },
        },
    };
}
