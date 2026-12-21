import { clock_run_proof } from "../../assessment";
import { ordinaryPlan, startDiagnostics, type OrdinaryObservation, type OrdinaryPlan } from "./ordinary-plan";
import { belongsToJudgment } from "./provenance";
import { snapshot, type Json } from "./worker-controls";

type Recovery = NonNullable<OrdinaryPlan["proposal"]["recovery"]>;

interface Observation {
    judged_listing: boolean;
    flags: Json;
    judgment: Json;
    pass: { wait?: number }[];
    coverage: Json;
    period: Json;
    counter: Json;
    offsets: Json;
    proof: { short: boolean }[];
    cuts: Json;
    recovery: Json;
    copies: Json;
}

// Resolve both plans while the proposal and the exact predecessor chain are available.
// The search override affects later selected-clock pricing. No stage label or pricing
// decision is part of the underlying trial. A dispatched cut needs a new execution.
export function workerObservation(source: OrdinaryObservation, recovery: Recovery, judged_listing: boolean,
    flags: { copies_skipped: boolean; early_stop: boolean }, deeper: boolean, request: OrdinaryPlan["request"]): Observation | undefined {
    const chain: OrdinaryObservation[] = [];
    const seen = new Set<OrdinaryObservation>();
    for (let it: OrdinaryObservation | undefined = source; it; it = it.plan.prior) {
        if (seen.has(it) || !belongsToJudgment(it.run.check, it.trace)
            || it.plan.proposal !== source.plan.proposal) return;
        seen.add(it);
        chain.unshift(it);
    }
    const target = { ...request, search_for_fewer_wake_ups: true };
    let prior: OrdinaryObservation | undefined;
    const observations = chain.map(it => {
        const { plan } = it;
        if (plan.request.prove_start_phases !== request.prove_start_phases
            || plan.request.confirmation_cut !== request.confirmation_cut) throw Error("Unresolved trial settings");
        if (!deeper) return it;
        const resolved = ordinaryPlan(target, "improve", plan.pass, plan.proposal, prior);
        prior = { ...it, plan: resolved };
        return prior;
    });
    const plans = observations.map(it => it.plan);
    const coverage = observations.map(it => startDiagnostics(it.plan, it));
    if (coverage.some(it => it.coverage === "different" || it.coverage === "unknown")) return;
    const groups = [...recovery()];
    return snapshot({
        judged_listing, flags,
        judgment: chain.map(({ run, trace }) => ({ check: run.check, trace })),
        pass: plans.map(p => p.pass), coverage,
        period: plans.map(p => ({ cycle: p.proposal.cycle, exact: p.proposal.exact_window_cycle, ticks: p.period })),
        counter: plans.map(p => p.counter),
        offsets: plans.map((p, i) => ({ requested: p.offsets, judged_offsets: chain[i].trace.judged_offsets,
            pickups: chain[i].trace.pickups, effective: chain[i].trace.effective_phases })),
        proof: plans.map((p, i) => ({ phases: p.phases, ticks: p.ticks, strict: p.strict,
            pickup_phase_cycles: p.proposal.pickup_phase_cycles, short: !!p.proposal.short_period,
            prove_start_phases: p.request.prove_start_phases, observed: chain[i].run.check[clock_run_proof] ?? null })),
        cuts: plans.map((p, i) => ({ enabled: p.can_cut, observed: chain[i].run.check.confirmation_cut ?? null })),
        recovery: groups.filter(group => group.copies_run === undefined),
        copies: groups.filter(group => group.copies_run !== undefined),
    }) as unknown as Observation;
}
