import { windowCycleTicks, type WindowCycle } from "../../../common/subtick-window-cycle";
import type { Ratio } from "../../../entities/traits/ratio";
import { lossId, type DisturbanceTrial } from "../../trial/disturbance-trial";
import type { MovingPickupPhases } from "../../trial/moving-pickup-phase-starts";
import { qualifiesAtOutputWait, type JudgedOutputWait } from "../../generate/output-swing-pass";
import { wholeCounterOf } from "../../plan/clock-window-cycle-limit";
import { clockProofOf, recoveryLayoutOf, type AsBuiltStabilityCheck, type ProofLedgerRow, type RecoveryProof } from "../../assessment";
import { belongsToJudgment } from "./provenance";
import { AS_BUILT_START_PHASES, FULL_CHECK_START_PHASES } from "../../trial/trial-core";
import { FREE_RUNNING_CHECK_TICKS } from "../../trial/trial-long-run";
import { sampledOffsetsOf, type StartTrace } from "./coverage";

type Stage = "default" | "find" | "improve" | "full" | "optimize";
export interface Request {
    readonly prove_start_phases: boolean;
    readonly prove_selected_clock: boolean;
    readonly search_for_fewer_wake_ups?: boolean;
    readonly confirmation_cut: boolean;
}

// One actual invocation. Specialized callers keep their existing argument calculations.
export type OrdinaryPass = { readonly wait?: number; readonly suppress_cut?: boolean;
    readonly discard_after_long_run?: boolean } & (
    | { readonly kind: "quick" | "planned" | "confirm" }
    | { readonly kind: "screen" | "loop" | "merge" | "continue" | "capture" | "check";
        readonly phases: number; readonly ticks: number }
);

// The complete immutable proposal is also an attempt-local identity. Never reconstruct it from an ID.
export interface Proposal {
    readonly cycle: WindowCycle;
    readonly exact_window_cycle?: Ratio;
    readonly pickup_phase_cycles: boolean;
    readonly recovery?: () => Iterable<LossGroup>;
    readonly pickups?: () => Iterable<MovingPickupPhases>;
}

export interface OrdinaryObservation {
    readonly plan: OrdinaryPlan;
    readonly trace: StartTrace;
    readonly run: { readonly check: AsBuiltStabilityCheck };
    readonly reused?: object;
}

export type OrdinaryPlan = ReturnType<typeof ordinaryPlan>;

export function ordinaryPlan(request: Request, stage: Stage, pass: OrdinaryPass, proposal: Proposal, prior?: OrdinaryObservation) {
    const period = windowCycleTicks(proposal.cycle);
    const counter = wholeCounterOf(period, typeof proposal.cycle === "number" ? proposal.exact_window_cycle : proposal.cycle);
    const phases = "phases" in pass ? pass.phases : pass.kind === "confirm" ? FULL_CHECK_START_PHASES : AS_BUILT_START_PHASES;
    const ticks = "ticks" in pass ? pass.ticks : pass.kind === "quick" ? 0 : FREE_RUNNING_CHECK_TICKS;
    // withSelectedProof applies to the selected occurrence with a ledger only.
    const price_selected = stage !== "find"
        && (request.prove_selected_clock || (stage !== "improve" && request.search_for_fewer_wake_ups === true));
    return {
        request, stage, pass, proposal, period, counter, phases, ticks, prior, price_selected,
        offsets: sampledOffsetsOf(period, counter, phases),
        strict: ticks > 0,
        can_cut: request.confirmation_cut && !pass.suppress_cut && phases === FULL_CHECK_START_PHASES && ticks > 0
            && pass.kind !== "continue" && pass.kind !== "capture" && pass.kind !== "merge",
    } as const;
}

function same(a: readonly number[], b: readonly number[]) {
    return a.length === b.length && a.every((value, index) => value === b[index]);
}

function comparePickups(plan: OrdinaryPlan, trace: StartTrace, failed?: AsBuiltStabilityCheck["failed_pickup_phases"]) {
    const reused = !!plan.prior && (!plan.strict || plan.prior.plan.strict) && plan.pass.kind !== "continue";
    if ((failed && (reused || !trace.pickups.length)) || trace.pickups.some(p => p.reused !== reused)) return "different";
    if (!plan.proposal.pickups) return "unknown";
    let index = 0;
    for (const expected of plan.proposal.pickups()) {
        const pickup = trace.pickups[index++];
        if (!pickup) return "different";
        if (!pickup.phases) return "unknown";
        const matches = (actual: NonNullable<typeof failed>) => Object.keys(actual).length === expected.size
            && [...expected].every(([arm, pair]) => actual[arm] && same(pair, actual[arm]));
        if (!matches(pickup.phases)) return "different";
        if (failed && index === trace.pickups.length) return matches(failed) ? "matched" : "different";
    }
    return !failed && index === trace.pickups.length ? "matched" : "different";
}

type Coverage = "unknown" | "different" | "failed" | "discarded" | "long_run_only" | "retained" | "cut" | "sampled" | "proved";
type Discard = Omit<OrdinaryObservation, "run"> & { run: null };

// A different proposal can explain work but cannot supply coverage to this one.
export function startDiagnostics(plan: OrdinaryPlan, observation?: OrdinaryObservation | Discard) {
    let cross_proposal = false;
    if (plan.prior) {
        const seen = new Set<OrdinaryPlan>([plan]);
        for (let prior: OrdinaryObservation | undefined = plan.prior; prior; prior = prior.plan.prior) {
            if (seen.has(prior.plan)) return { cross_proposal, observed: "different", coverage: "different" } as const;
            seen.add(prior.plan);
            if (prior.plan.proposal !== plan.proposal) cross_proposal = true;
        }
    }
    const observed = observation ? observedStarts(plan, observation) : "unknown";
    return { cross_proposal, observed, coverage: cross_proposal ? "different" : observed } as const;
}


function observedStarts(plan: OrdinaryPlan, observation: OrdinaryObservation | Discard): Coverage {
    const { trace, run, reused } = observation;
    const { period, counter, phases, ticks, prior, proposal, pass } = plan;
    const continuing = pass.kind === "continue";
    if (observation.plan !== plan || trace.period !== period || trace.counter?.scale !== counter?.scale
        || trace.counter?.window_cycle_ticks !== counter?.window_cycle_ticks
        || trace.long_run_ticks !== ticks || trace.pickup_phase_cycles !== proposal.pickup_phase_cycles
        || trace.requested_phases !== phases || !same(trace.requested_offsets, plan.offsets)
        || reused !== prior?.run || trace.reused_first_span !== !!prior
        || (!plan.strict && trace.interval !== undefined)) return "different";
    if (!run) {
        if (trace.mode !== "discarded" || prior || !plan.strict || !pass.discard_after_long_run
            || !["screen", "merge", "check", "loop"].includes(pass.kind) || !onlyZero(trace) || trace.reused_long_run
            || trace.pickups.length !== 0) return "different";
        return trace.interval ? "discarded" : "unknown";
    }
    const check = run.check;
    if (!belongsToJudgment(check, trace) || trace.mode === "discarded"
        || (check.pickup_phase_starts_checked ?? 0) !== trace.pickups.length) return "different";
    if (continuing && !prior) return "different";
    let source_status: Coverage | undefined;
    if (prior) {
        const source = prior.plan;
        if (prior.run === run || prior.run.check === check || !prior.run.check.holds
            || source.request !== plan.request || source.stage !== plan.stage || source.pass.wait !== pass.wait
            || (continuing && (source.ticks !== ticks || !source.strict || source.proposal !== proposal))) return "different";
        // Validate what ran at the source. startDiagnostics checks proof ownership over the entire chain.
        source_status = observedStarts(source, prior);
        if (source_status === "unknown") return "unknown";
        if (source_status === "different" || source_status === "failed" || source_status === "discarded"
            || continuing !== (source_status === "long_run_only")) return "different";
    }
    const inherited = continuing || phases !== FULL_CHECK_START_PHASES ? prior?.run.check.confirmation_cut : undefined;
    const cut = check.confirmation_cut;
    const reduced = !!cut && !inherited;
    if ((inherited && cut !== inherited) || (reduced && (!plan.can_cut || cut?.phases_not_run !== phases
        || trace.effective_phases !== AS_BUILT_START_PHASES))) return "different";

    const first = check.first_check_failed === true;
    const pickup = check.failed_pickup_phases;
    const reuse = !first && prior?.plan.ticks === ticks;
    if (trace.reused_long_run !== reuse || (first && (prior || trace.pickups.length || pickup))
        || (first && (reduced || trace.interval || trace.mode !== "initial"))
        || (check.holds && (first || !!pickup || check.failed_start_offset !== undefined))) return "different";
    if (trace.mode !== "exhaustive" && trace.mode !== "retained"
        && (trace.exhaustive || check.start_phases_proven !== undefined || check.unresolved_start_phases !== undefined)) return "different";

    if (trace.mode === "long_run_only") {
        if (!["capture", "planned", "loop"].includes(pass.kind) || !plan.strict || !check.holds || !onlyZero(trace)
            || check.start_phases_checked !== 1 || trace.pickups.length !== 0) return "different";
        return "long_run_only";
    }
    if (pass.kind === "capture" && (check.holds || trace.mode !== "initial")) return "different";
    if (trace.effective_phases !== (reduced ? AS_BUILT_START_PHASES : phases)) return "different";
    const expected = reduced ? sampledOffsetsOf(period, counter, AS_BUILT_START_PHASES) : plan.offsets;
    const should_retain = reduced && prior?.plan.ticks === ticks && prior.run.check.start_phases_checked === expected.length;
    if (should_retain !== (trace.mode === "retained")) return "different";
    if (trace.mode !== "retained" && trace.exhaustive_requested !== plan.request.prove_start_phases) return "different";
    // Even a failed capture enters afterTheLongRun. Only a holding capture returns before it.
    if (trace.mode === "initial") {
        if (check.holds || !same(trace.judged_offsets, [0]) || check.start_phases_checked !== 1
            || (!first && !pickup && (!plan.strict || reuse || reduced))) return "different";
        if (pickup) {
            if (check.failed_start_offset !== undefined) return "different";
            const pickups = comparePickups(plan, trace, pickup);
            return pickups === "matched" ? "failed" : pickups;
        }
        if (check.failed_start_offset !== 0 || (first && trace.pickups.length !== 0)
            || (!first && trace.pickups.length !== 0 && comparePickups(plan, trace) !== "matched")) return "different";
        return "failed";
    }
    if (trace.mode === "retained") {
        const pickups = comparePickups(plan, trace);
        if (pickups !== "matched") return pickups;
        if (!check.holds || !prior || !reuse || !onlyZero(trace, AS_BUILT_START_PHASES)
            || check.start_phases_checked !== expected.length
            || check.start_phases_proven !== prior.run.check.start_phases_proven
            || check.unresolved_start_phases !== prior.run.check.unresolved_start_phases) return "different";
        // A retained trace records only zero. Its source has already been validated above.
        if (prior.trace.mode === "retained" || prior.trace.mode === "exhaustive") return source_status ?? "unknown";
        return same(prior.trace.judged_offsets, expected) ? "retained" : "different";
    }
    const offsets = trace.judged_offsets;
    const n = offsets.length;
    if (pickup) {
        if (check.holds || check.start_phases_checked !== 1 || check.failed_start_offset !== undefined
            || check.start_phases_proven !== undefined || check.unresolved_start_phases !== undefined) return "different";
        if (trace.mode === "sampled" && !same(offsets, expected)) return "different";
        const pickups = comparePickups(plan, trace, pickup);
        return pickups === "matched" ? "failed" : pickups;
    }
    if (!n || check.start_phases_checked !== n || (!check.holds && check.failed_start_offset !== offsets[n - 1])) return "different";
    if (trace.mode === "exhaustive") {
        const length = counter?.window_cycle_ticks ?? period;
        if (!plan.request.prove_start_phases || !Number.isInteger(length) || n > length || (check.holds && n !== length)
            || !offsets.every((offset, i) => offset === i)) return "different";
        const proof = trace.exhaustive;
        if (!proof) return "unknown";
        if (proof.holds !== check.holds || proof.failed_start_offset !== check.failed_start_offset || proof.phases_checked !== n
            || !Number.isInteger(proof.unresolved_phases) || proof.unresolved_phases < 0 || proof.unresolved_phases > n
            || proof.proven !== (proof.unresolved_phases === 0) || check.start_phases_proven !== proof.proven
            || (check.unresolved_start_phases ?? 0) !== proof.unresolved_phases) return "different";
        if (!check.holds) return trace.pickups.length === 0 ? "failed" : "different";
        const pickups = comparePickups(plan, trace);
        if (pickups !== "matched") return pickups;
        return proof.proven ? "proved" : "sampled";
    }
    if (!check.holds) return n > 1 && same(offsets, expected.slice(0, n)) && trace.pickups.length === 0 ? "failed" : "different";
    if (!same(offsets, expected)) return "different";
    const pickups = comparePickups(plan, trace);
    if (pickups !== "matched") return pickups;
    return reduced ? "cut" : "sampled";
}

function onlyZero(trace: StartTrace, phases?: number) {
    return same(trace.judged_offsets, [0]) && trace.effective_phases === phases
        && trace.exhaustive_requested === undefined && trace.exhaustive === undefined;
}

interface Layout { copies_run: number; reading: number; layout_index: number }
type LossGroup = { loss: string; indices?: readonly number[] } & (Layout | { copies_run?: undefined });

// The engine knows the sequence before it knows every native index set.
export function* ordinaryLossGroups(losses: Iterable<DisturbanceTrial>,
    indices?: (trial: DisturbanceTrial) => readonly number[] | undefined, layout?: Layout): Generator<LossGroup> {
    const group = (trial: DisturbanceTrial) => ({ loss: lossId(trial), indices: indices?.(trial) });
    const none = group({ kind: "none" });
    yield layout ? { ...layout, ...none } : none;
    for (const trial of losses) yield layout ? { ...layout, ...group(trial) } : group(trial);
}

interface Assessment {
    readonly plan: OrdinaryPlan;
    readonly verdict?: string;
    readonly judged_output_wait?: JudgedOutputWait;
    readonly proof_ledger?: readonly ProofLedgerRow[];
    readonly early_stop?: boolean;
    readonly copies_skipped?: boolean;
}

function lossCoverage(plan: OrdinaryPlan, assessment: Assessment) {
    const { proof_ledger: ledger, early_stop, copies_skipped } = assessment;
    if (!ledger) return "unknown";
    const untried = ledger.some(row => row.status === "not_tried");
    if (!plan.proposal.recovery) return "unknown";
    const actual = ledger.filter((row): row is RecoveryProof => row.part === "recovery" && row.status !== "not_tried");
    if (copies_skipped && actual.some(row => row.copies_run !== undefined)) return "different";

    let index = 0;
    let missing_layout = false;
    let missing_indices = false;
    let skipped = false;
    let planned = false;
    const omitted = () => missing_layout ? "unknown" : untried ? "not_tried" : early_stop && index > 0 ? "early_stop" : "unknown";
    for (const group of plan.proposal.recovery()) {
        planned = true;
        if (group.indices?.length === 0) continue;
        if (group.copies_run !== undefined && copies_skipped) {
            skipped = true;
            continue;
        }
        if (index === actual.length) return omitted();
        const seen = new Set<number>();
        while (index < actual.length) {
            const row = actual[index];
            if (row.loss !== group.loss || row.copies_run !== group.copies_run) break;
            const layout = recoveryLayoutOf(row);
            if (layout && group.copies_run === undefined) return "different";
            if (group.copies_run !== undefined) {
                if (!layout) missing_layout = true;
                else if (layout.reading !== group.reading || layout.layout_index !== group.layout_index) break;
            }
            if (!Number.isSafeInteger(row.plan_index) || row.plan_index < 0 || seen.has(row.plan_index)) return "different";
            if (group.indices && group.indices[seen.size] !== row.plan_index) return "different";
            seen.add(row.plan_index);
            index++;
        }
        if (!seen.size) return "different";
        if (!group.indices) missing_indices = true;
        else if (seen.size !== group.indices.length) return index === actual.length ? omitted() : "different";
    }
    if (index !== actual.length) return "different";
    if (missing_layout || !planned) return "unknown";
    if (untried) return "not_tried";
    if (skipped) return "copies_skipped";
    // Failing the last planned loss need not omit a single judgment.
    return missing_indices ? "indices_unknown" : "covered";
}

function spanCoverage(plan: OrdinaryPlan, ledger?: readonly ProofLedgerRow[]) {
    const spans = ledger?.filter(row => row.part !== "recovery");
    if (!spans?.length) return "unknown";
    const expected = plan.strict ? "long_run" : "first_span";
    return spans.length === 1 && spans[0].part === expected ? expected : "different";
}

export function compareAssessment(plan: OrdinaryPlan, row: Assessment) {
    if (row.plan !== plan) return { wait: "unbound", losses: "unbound", span: "unbound" } as const;
    const wait = plan.pass.wait;
    return {
        wait: wait === undefined ? "none" : row.verdict === undefined || row.judged_output_wait === undefined
            ? "missing" : qualifiesAtOutputWait(row, wait),
        losses: lossCoverage(plan, row),
        span: spanCoverage(plan, row.proof_ledger),
        proof_requested: plan.price_selected,
        proof: row.proof_ledger ? clockProofOf(row) : undefined,
        contradicted: row.proof_ledger?.some(entry => entry.status === "contradicted"),
    } as const;
}
