import { beforeAll, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { clockProofOf, type RecoveryProof } from "../../proof-ledger";
import { row_layouts } from "../../return-witness";
import type { StartTrace } from "./coverage";
import { bindJudgment } from "./provenance";
import type { OrdinaryPlan, OrdinaryObservation } from "./ordinary-plan";

let api: typeof import("./ordinary-plan");
const present = existsSync(resolve(__dirname, "ordinary-plan.ts"));
beforeAll(async () => {
    // Exercise the existing ledger on the predecessor before the plan module exists.
    const module_path = "./ordinary-plan";
    if (present) api = await import(module_path);
});

const request = { prove_start_phases: false, prove_selected_clock: false, confirmation_cut: true };
const pass = { kind: "confirm", wait: 3 } as const;
const proposal = { cycle: 224, pickup_phase_cycles: false, pickups: () => [] };
const span = { part: "long_run", status: "sampled", window_cycles: 2 } as const;
const none: RecoveryProof = { part: "recovery", loss: "none", plan_index: 0, status: "sampled", window_cycles: 3 };
const supply = { ...none, loss: "supply:iron" };
const groups = [{ loss: "none", indices: [0] }, { loss: supply.loss, indices: [0] }];
const assessed = () => api.ordinaryPlan(request, "find", pass, { ...proposal, recovery: () => groups });
const full = Array.from({ length: 112 }, (_, i) => 2 * i);
const dozen = [0,18,36,54,72,90,108,126,144,162,180,198];

it("detects a duplicated loss replacing a required supply even with an unchanged proof summary", () => {
    const bad = { proof_ledger: [span, none, none] };
    expect(clockProofOf(bad)).toEqual(clockProofOf({ proof_ledger: [span, none, supply] }));
    const plan = present && assessed();
    const result = plan ? api.compareAssessment(plan, { plan, ...bad }) : clockProofOf(bad);
    expect(result).toMatchObject({ losses: "different" });
});

function observation(plan: OrdinaryPlan, change: Partial<StartTrace> = {}, cut = false): OrdinaryObservation {
    const trace: StartTrace = {
        requested_phases: 112, requested_offsets: full, period: 224, counter: null,
        long_run_ticks: 36000, pickup_phase_cycles: false, pickups: [],
        mode: "sampled", exhaustive_requested: false, effective_phases: 112,
        reused_first_span: !!plan.prior, reused_long_run: plan.prior?.plan.ticks === 36000,
        judged_offsets: full, ...change,
    };
    const check = { pickup_phase_starts_checked: trace.pickups.length || undefined, start_phases_proven: trace.exhaustive?.proven, holds: true, actual_output_items: 1, start_phases_checked: trace.judged_offsets.length,
        confirmation_cut: cut ? { phases_not_run: 112, incumbent_id: "a", incumbent_label: "A",
            incumbent_wake_ups_per_minute: 1, wake_ups_per_minute: 2 } : undefined };
    bindJudgment(check, trace);
    return { plan, run: { check }, trace, reused: plan.prior?.run };
}

const sample = { requested_phases: 12, requested_offsets: dozen, effective_phases: 12, judged_offsets: dozen };
const early = { judged_offsets: [0], effective_phases: undefined, exhaustive_requested: undefined };

it.runIf(present)("compares exact fractional shifts and distinguishes absent pickup requirements", () => {
    const p = api.ordinaryPlan(request, "find", { kind: "quick" }, { ...proposal, cycle: { numerator: 49, denominator: 2 } });
    expect(p.offsets).toEqual([0,2,4,6,8,10,12.5,14.5,16.5,18.5,20.5,22.5]);
    expect(p.ticks).toBe(0);
    const q = api.ordinaryPlan(request, "find", pass, { ...proposal, pickups: undefined });
    expect(api.compareStarts(q, observation(q))).toBe("unknown");
    const plan = assessed();
    expect(api.compareStarts(plan, observation(plan, { judged_offsets: [...full].reverse() }))).toBe("different");
    expect(api.compareStarts(plan, observation(plan, { ...early, mode: "initial" }, true))).toBe("different");
    expect(api.compareStarts(plan, observation(plan, { ...early, mode: "long_run_only" }))).toBe("different");
});

it.runIf(present)("continues only the same capture and validates the unshifted source", () => {
    const capture = api.ordinaryPlan(request, "full", { kind: "capture", phases: 12, ticks: 36000 }, proposal);
    const source = observation(capture, { ...sample, ...early, mode: "long_run_only" });
    expect(api.compareStarts(capture, source)).toBe("long_run_only");
    expect(api.compareStarts(capture, observation(capture, sample))).toBe("different");
    expect(api.compareStarts(capture, observation(capture, { ...source.trace, judged_offsets: [0,1] }))).toBe("different");
    const finish = api.ordinaryPlan(request, "full", { kind: "continue", phases: 12, ticks: 36000 }, proposal, source);
    const row = observation(finish, sample);
    expect(api.compareStarts(finish, row)).toBe("sampled");
    expect(api.compareStarts(finish, { ...row, reused: { ...source.run } })).toBe("different");
    expect(api.compareStarts(finish, { ...row, run: source.run })).toBe("different");
});

it.runIf(present)("requires retained shifted evidence and obeys local cut suppression", () => {
    const planned = api.ordinaryPlan(request, "find", { kind: "planned", wait: 3 }, proposal);
    const prior = observation(planned, sample);
    const plan = api.ordinaryPlan(request, "find", pass, proposal, prior);
    const retained = observation(plan, { ...early, effective_phases: 12, mode: "retained" }, true);
    retained.run.check.start_phases_checked = 12;
    expect(api.compareStarts(plan, retained)).toBe("retained");
    const suppressed = api.ordinaryPlan(request, "find", { ...pass, suppress_cut: true }, proposal, prior);
    expect(api.compareStarts(suppressed, { ...retained, plan: suppressed })).toBe("different");
    expect(request.confirmation_cut).toBe(true);
    prior.trace.judged_offsets = [0];
    expect(api.compareStarts(plan, retained)).toBe("different");
});

it.runIf(present)("rechecks strict pickups following quick trials", () => {
    const moving = { ...proposal, pickups: () => [new Map([["arm", [1,2] as const]])] };
    const pickups = [{ phases: { arm: [1,2] as const }, reused: false }];
    const quick = api.ordinaryPlan(request, "find", { kind: "quick", wait: 3 }, moving);
    const prior = observation(quick, { ...sample, long_run_ticks: 0, pickups });
    const plan = api.ordinaryPlan(request, "find", pass, moving, prior);
    expect(api.compareStarts(plan, observation(plan, { pickups }))).toBe("sampled");
    expect(api.compareStarts(plan, observation(plan, { pickups: [{ ...pickups[0], reused: true }] }))).toBe("different");
    expect(api.compareStarts(plan, observation(plan, { reused_long_run: true, pickups }))).toBe("different");
});

it.runIf(present)("keeps complete exhaustive evidence after a cut", () => {
    const plan = api.ordinaryPlan({ ...request, prove_start_phases: true }, "full", pass, proposal);
    const exhaustive = { phases_checked: 224, holds: true, proven: true, unresolved_phases: 0, merged_phases: 0, ticks: 800 };
    const row = observation(plan, { mode: "exhaustive", exhaustive_requested: true, effective_phases: 12,
        judged_offsets: Array.from({ length: 224 }, (_, i) => i), exhaustive }, true);
    expect(api.compareStarts(plan, row)).toBe("proved");
    exhaustive.unresolved_phases = 1;
    expect(api.compareStarts(plan, row)).toBe("different");
    exhaustive.proven = false;
    row.run.check.start_phases_proven = false;
    row.run.check.unresolved_start_phases = 1;
    expect(api.compareStarts(plan, row)).toBe("sampled");
});

it.runIf(present)("checks loss and layout order even without native slot indices", () => {
    const layout = { reading: 1, layout_index: 2, copies_run: 3 };
    const plan = api.ordinaryPlan(request, "default", pass, { ...proposal,
        recovery: () => [...groups.map(({ loss }) => ({ loss })), { loss: "none", ...layout }] });
    const copy = { ...none, copies_run: 3 };
    const check = (...rows: RecoveryProof[]) => api.compareAssessment(plan, { plan, proof_ledger: [span, ...rows] }).losses;
    expect(check(none, supply, copy)).toBe("unknown");
    row_layouts.set(copy, layout);
    expect(check(none, supply, copy)).toBe("indices_unknown");
    expect(check(none, none, copy)).toBe("different");
    expect(check(none, supply, none)).toBe("different");
    row_layouts.set(copy, { ...layout, reading: 2 });
    expect(check(none, supply, copy)).toBe("different");
});

it.runIf(present)("separates missing, stopped, skipped and untried evidence", () => {
    const plan = assessed();
    const row = { plan, proof_ledger: [span, none] };
    expect(api.compareAssessment(plan, row).losses).toBe("unknown");
    expect(api.compareAssessment(plan, { ...row, early_stop: true }).losses).toBe("early_stop");
    expect(api.compareAssessment(plan, { plan, proof_ledger: [span, { part: "recovery", status: "not_tried" }] }).losses).toBe("not_tried");
    expect(api.compareAssessment(plan, { plan, copies_skipped: true, proof_ledger: [span, none, supply] }).losses).toBe("covered");
    expect(api.compareAssessment(plan, { plan, proof_ledger: [span, none, supply] }).losses).toBe("covered");
});

it.runIf(present)("checks wait, span and proof separately", () => {
    const plan = assessed();
    const quick = api.ordinaryPlan(request, "find", { kind: "quick" }, proposal);
    const first = { ...span, part: "first_span" } as const;
    expect(api.compareAssessment(plan, { plan })).toMatchObject({ wait: "missing", span: "unknown" });
    expect(api.compareAssessment(plan, { plan: quick }).wait).toBe("unbound");
    expect(api.compareAssessment(quick, { plan: quick, proof_ledger: [first] })).toMatchObject({ wait: "none", span: "first_span" });
    expect(api.compareAssessment(quick, { plan: quick, proof_ledger: [span] }).span).toBe("different");
    expect(api.compareAssessment(plan, { plan, proof_ledger: [first] }).span).toBe("different");
    expect(api.compareAssessment(plan, { plan, proof_ledger: [span, span] }).span).toBe("different");
    expect(api.compareAssessment(plan, { plan, verdict: "stable", judged_output_wait: "open" }).wait).toBe(false);
    expect(api.compareAssessment(plan, { plan, verdict: "stable", judged_output_wait: 3 }).wait).toBe(true);
});

it.runIf(present)("distinguishes explicit Improve proof from an implicit override", () => {
    const options = { ...request, search_for_fewer_wake_ups: true };
    const explicit = { ...options, prove_selected_clock: true };
    expect(api.ordinaryPlan(explicit, "find", pass, proposal).price_selected).toBe(false);
    expect(api.ordinaryPlan(options, "improve", pass, proposal).price_selected).toBe(false);
    expect(api.ordinaryPlan(explicit, "improve", pass, proposal).price_selected).toBe(true);
    expect(api.ordinaryPlan(options, "full", pass, proposal).price_selected).toBe(true);
    expect(api.ordinaryPlan(explicit, "optimize", pass, { ...proposal, short_period: true }).price_selected).toBe(false);
});

it.runIf(present)("keeps contradictions visible and incomplete indices unknown", () => {
    const evidence = {
        first_bin: 0, closing_bin: 3, repeat_ticks: 648, observed_repeats: 1,
        epsilon: 1e-10, margin: null, margin_below: null, margin_above: null, drift_per_repeat: 0,
        ulp_per_repeat: 0, safe_repeats: null, safe_ticks: null, safe_ticks_two_sided: null, safe_ticks_strict: null,
    };
    const plan = assessed();
    expect(api.compareAssessment(plan, { plan, proof_ledger: [span, none,
        { ...supply, status: "contradicted", evidence, window_cycles: 3 }] }))
        .toMatchObject({ contradicted: true, proof: { status: "sampled" } });
    const lazy = api.ordinaryLossGroups([{ kind: "excess", at: [] }]);
    expect(lazy.next().value).toMatchObject({ loss: "none" });
    expect(lazy.next().value).toMatchObject({ loss: "excess:" });
});

it.runIf(present)("keeps failed, discarded, suppressed and cut outcomes distinct", () => {
    const plan = assessed();
    const failed = observation(plan);
    failed.run.check.holds = false;
    expect(api.compareStarts(plan, failed)).toBe("different");
    expect(api.compareStarts(plan, { plan, run: null, trace: { ...failed.trace, mode: "discarded", ...early } })).toBe("different");
    const cut = observation(plan, { effective_phases: 12, judged_offsets: dozen }, true);
    expect(api.compareStarts(plan, cut)).toBe("cut");
    const wrong = api.ordinaryPlan(request, "find", { ...pass, suppress_cut: true }, proposal);
    expect(api.compareStarts(wrong, { ...cut, plan: wrong })).toBe("different");
});

it.runIf(present)("rejects a retained full check without its source or with extra judgments", () => {
    const plan = assessed();
    const retained = observation(plan, { ...early, mode: "retained", effective_phases: 12 }, true);
    expect(api.compareStarts(plan, retained)).toBe("different");
    const planned = api.ordinaryPlan(request, "find", { kind: "planned", wait: 3 }, proposal);
    const prior = observation(planned, sample);
    const next = api.ordinaryPlan(request, "find", pass, proposal, prior);
    const extra = observation(next, { ...sample, ...early, mode: "retained", effective_phases: 12, judged_offsets: dozen }, true);
    expect(api.compareStarts(next, extra)).toBe("different");
    const stale = observation(next, { ...early, mode: "retained", effective_phases: 12 }, true);
    stale.run.check.start_phases_checked = 12;
    prior.trace.long_run_ticks = 0;
    expect(api.compareStarts(next, stale)).toBe("different");
});

it.runIf(present)("treats missing proof, lost layout and skipped suffix separately from wrong rows", () => {
    const plan = assessed();
    const row = { plan, proof_ledger: [span, supply] };
    expect(api.compareAssessment(plan, { ...row, early_stop: true }).losses).toBe("different");
    expect(api.compareAssessment(plan, { ...row, proof_ledger: [span, none, { ...supply, plan_index: 1 }] }).losses).toBe("different");
    const unknown = api.ordinaryPlan(request, "find", pass, proposal);
    expect(api.compareAssessment(unknown, { plan: unknown, proof_ledger: [span, none, supply] }).losses).toBe("unknown");
    const all = api.ordinaryPlan({ ...request, prove_start_phases: true }, "full", pass, proposal);
    const missing = observation(all, { mode: "exhaustive", exhaustive_requested: true,
        judged_offsets: Array.from({ length: 224 }, (_, i) => i) });
    expect(api.compareStarts(all, missing)).toBe("unknown");
});


function failure(plan: OrdinaryPlan, changes: Partial<StartTrace>, offset: number) {
    const row = observation(plan, changes);
    row.run.check.holds = false;
    row.run.check.failed_start_offset = offset;
    return row;
}

it.runIf(present)("records a first-span failure before pickups even during capture", () => {
    const p = api.ordinaryPlan(request, "full", { kind: "capture", phases: 12, ticks: 36000 },
        { ...proposal, pickups: () => { throw Error("unreached pickup plan"); } });
    const row = failure(p, { ...sample, mode: "initial", judged_offsets: [0] }, 0);
    row.run.check.first_check_failed = true;
    expect(api.compareStarts(p, row)).toBe("failed");
    row.trace.effective_phases = undefined;
    expect(api.compareStarts(p, row)).toBe("different");
    row.trace.effective_phases = 12;
    row.trace.exhaustive_requested = true;
    expect(api.compareStarts(p, row)).toBe("different");
    row.trace.exhaustive_requested = false;
    row.trace.reused_long_run = true;
    expect(api.compareStarts(p, row)).toBe("different");
});

it.runIf(present)("stops at the failing pickup and verifies its exact unreused phases", () => {
    const p = api.ordinaryPlan(request, "find", pass, { ...proposal, pickups: function* () {
        yield new Map([["arm", [1,2] as const]]);
        throw Error("past failed pickup");
    } });
    const phases = { arm: [1,2] as const };
    const row = failure(p, { mode: "initial", judged_offsets: [0], pickups: [{ phases, reused: false }] }, 0);
    row.run.check.failed_pickup_phases = phases;
    expect(api.compareStarts(p, row)).toBe("failed");
    row.run.check.failed_pickup_phases = { arm: [2,1] };
    expect(api.compareStarts(p, row)).toBe("different");
    row.run.check.failed_pickup_phases = phases;
    row.trace.pickups[0].reused = true;
    expect(api.compareStarts(p, row)).toBe("different");
});

it.runIf(present)("requires the exact sampled failure prefix and recognizes a deferred order reset", () => {
    const p = assessed();
    const row = failure(p, { judged_offsets: [0,2,4] }, 4);
    expect(api.compareStarts(p, row)).toBe("failed");
    row.trace.judged_offsets = [0,3,4];
    expect(api.compareStarts(p, row)).toBe("different");
    row.trace.judged_offsets = [0,2,4];
    row.run.check.failed_start_offset = 2;
    expect(api.compareStarts(p, row)).toBe("different");
    const screen = api.ordinaryPlan(request, "find", { kind: "screen", ticks: 36000, phases: 12, defer_orders: true }, proposal);
    const order = failure(screen, sample, 0);
    Object.assign(order.run.check, { failed_taker_order: "local", taker_orders_checked: 2, start_phases_checked: 1 });
    expect(api.compareStarts(screen, order)).toBe("failed");
    order.trace.judged_offsets = [0];
    expect(api.compareStarts(screen, order)).toBe("different");
});

it.runIf(present)("validates a counter proof that stopped at the first failing physical tick", () => {
    const plan = api.ordinaryPlan({ ...request, prove_start_phases: true }, "full", pass, proposal);
    const exhaustive = { holds: false, proven: true, phases_checked: 3, failed_start_offset: 2,
        merged_phases: 0, unresolved_phases: 0, ticks: 60 };
    const row = failure(plan, { mode: "exhaustive", exhaustive_requested: true, exhaustive, judged_offsets: [0,1,2] }, 2);
    expect(api.compareStarts(plan, row)).toBe("failed");
    exhaustive.failed_start_offset = 1;
    expect(api.compareStarts(plan, row)).toBe("different");
    exhaustive.failed_start_offset = 2;
    row.trace.judged_offsets = [0,2,1];
    expect(api.compareStarts(plan, row)).toBe("different");
    row.trace.judged_offsets = [0,1,2];
    exhaustive.holds = true;
    expect(api.compareStarts(plan, row)).toBe("different");
});

it.runIf(present)("requires a strict nullable screen with complete pickups before discard", () => {
    const plan = api.ordinaryPlan(request, "full", { kind: "screen", ticks: 36000, phases: 12, discard_after_long_run: true },
        { ...proposal, pickups: () => [new Map([["arm", [1,2] as const]])] });
    const trace = observation(plan, { ...sample, ...early, mode: "discarded", interval: { first_tick: 1, end_tick: 100 },
        pickups: [{ phases: { arm: [1,2] }, reused: false }] }).trace;
    const row = { plan, trace, run: null };
    expect(api.compareStarts(plan, row)).toBe("discarded");
    trace.exhaustive_requested = false;
    expect(api.compareStarts(plan, row)).toBe("different");
    trace.exhaustive_requested = undefined;
    trace.pickups = [];
    expect(api.compareStarts(plan, row)).toBe("different");
    const quick = api.ordinaryPlan(request, "find", { kind: "quick", discard_after_long_run: true }, proposal);
    expect(api.compareStarts(quick, { plan: quick, run: null, trace: { ...trace, long_run_ticks: 0 } })).toBe("different");
});

it.runIf(present)("separates an inherited cut marker and reports cross-proposal reuse without borrowing proof", () => {
    const source = api.ordinaryPlan(request, "find", pass, proposal);
    const prior = observation(source, { effective_phases: 12, judged_offsets: dozen }, true);
    expect(api.compareStarts(source, prior)).toBe("cut");
    const planned = { kind: "planned", wait: 3 } as const;
    const next = api.ordinaryPlan(request, "find", planned, proposal, prior);
    const row = observation(next, sample);
    row.run.check.confirmation_cut = prior.run.check.confirmation_cut;
    expect(api.compareStarts(next, row)).toBe("sampled");
    const other = api.ordinaryPlan(request, "find", planned, { ...proposal }, prior);
    const foreign = { ...row, plan: other };
    expect(api.compareStarts(other, foreign)).toBe("different");
    expect(api.startDiagnostics(other, foreign)).toMatchObject({ cross_proposal: true, observed: "sampled", coverage: "different" });
});

it.runIf(present)("traces prior proposal changes through a later same-proposal check", () => {
    const planned = { kind: "planned", wait: 3 } as const;
    const first = observation(api.ordinaryPlan(request, "find", planned, proposal), sample);
    const second = { ...proposal };
    const middle = observation(api.ordinaryPlan(request, "find", planned, second, first), sample);
    const last = api.ordinaryPlan(request, "find", planned, second, middle);
    const row = observation(last, sample);
    expect(api.startDiagnostics(last, row)).toEqual({ cross_proposal: true, observed: "sampled", coverage: "different" });
    first.trace.judged_offsets = [0];
    expect(api.startDiagnostics(last, row)).toEqual({ cross_proposal: true, observed: "different", coverage: "different" });
});

it.runIf(present)("checks the original offsets through successive retained confirmations", () => {
    const planned = api.ordinaryPlan(request, "find", { kind: "planned", wait: 3 }, proposal);
    const original = observation(planned, sample);
    function retain(source: OrdinaryObservation) {
        const plan = api.ordinaryPlan(request, "find", pass, proposal, source);
        const row = observation(plan, { ...early, effective_phases: 12, mode: "retained" }, true);
        row.run.check.start_phases_checked = 12;
        return row;
    }
    const kept = retain(retain(original));
    expect(api.compareStarts(kept.plan, kept)).toBe("retained");
    original.trace.judged_offsets = [0];
    expect(api.compareStarts(kept.plan, kept)).toBe("different");
});

it.runIf(present)("validates failures in the long run and the first taker-order check before shifted starts", () => {
    const plan = assessed();
    const row = failure(plan, { mode: "initial", judged_offsets: [0], interval: { first_tick: 1, end_tick: 100 } }, 0);
    expect(api.compareStarts(plan, row)).toBe("failed");
    Object.assign(row.run.check, { failed_taker_order: "local", taker_orders_checked: 2 });
    expect(api.compareStarts(plan, row)).toBe("failed");
    row.run.check.taker_orders_checked = 1;
    expect(api.compareStarts(plan, row)).toBe("different");
});

it.runIf(present)("a requested proof can still yield only sampled starts", () => {
    const plan = api.ordinaryPlan({ ...request, prove_start_phases: true }, "full", pass, proposal);
    const row = observation(plan, { exhaustive_requested: true });
    expect(api.compareStarts(plan, row)).toBe("sampled");
    row.run.check.start_phases_proven = true;
    expect(api.compareStarts(plan, row)).toBe("different");
});

it.runIf(present)("checks numeric waits against the active pass and verdict", () => {
    const plan = assessed();
    const at = (verdict: string, judged_output_wait: number) => api.compareAssessment(plan, { plan, verdict, judged_output_wait }).wait;
    expect(at("stable", 2)).toBe(true);
    expect(at("stable", 4)).toBe(false);
    expect(at("unstable", 2)).toBe(false);
    expect(at("unstable", 4)).toBe(false);
});

it.runIf(present)("distinguishes skipped planned copies, unknown layout and last-loss failure", () => {
    const layout = { copies_run: 1, reading: 0, layout_index: 0 };
    const plan = api.ordinaryPlan(request, "full", pass, { ...proposal, recovery: () => [
        ...groups, ...groups.map(g => ({ ...g, ...layout }))] });
    const first = { ...none, copies_run: 1 };
    const last = { ...supply, copies_run: 1 };
    const base = { plan, proof_ledger: [span, none, supply] };
    expect(api.compareAssessment(plan, { ...base, copies_skipped: true }).losses).toBe("copies_skipped");
    expect(api.compareAssessment(plan, { plan, proof_ledger: [span, none], early_stop: true, copies_skipped: true }).losses)
        .toBe("early_stop");
    const partial = { plan, proof_ledger: [...base.proof_ledger, first], early_stop: true };
    expect(api.compareAssessment(plan, { ...partial, copies_skipped: true }).losses).toBe("different");
    expect(api.compareAssessment(plan, partial).losses).toBe("unknown");
    row_layouts.set(first, layout);
    expect(api.compareAssessment(plan, partial).losses).toBe("early_stop");
    row_layouts.set(last, layout);
    expect(api.compareAssessment(plan, { ...partial, proof_ledger: [...partial.proof_ledger, last] }).losses).toBe("covered");
    const single = assessed();
    expect(api.compareAssessment(single, { ...base, plan: single, early_stop: true }).losses).toBe("covered");
    const missing = api.ordinaryPlan(request, "full", pass, proposal);
    expect(api.compareAssessment(missing, { ...base, plan: missing, early_stop: true }).losses).toBe("unknown");
});

it.runIf(present)("consumes no rows for an explicitly empty index set", () => {
    const plan = api.ordinaryPlan(request, "full", pass, { ...proposal,
        recovery: () => [{ loss: "none", indices: [0] }, { loss: supply.loss, indices: [] }] });
    expect(api.compareAssessment(plan, { plan, proof_ledger: [span, none] }).losses).toBe("covered");
    expect(api.compareAssessment(plan, { plan, proof_ledger: [span, none, supply] }).losses).toBe("different");
});

it.runIf(present)("allows a strict pickup failure after a quick pass but not a failed reused pickup", () => {
    const phases = { arm: [1,2] as const };
    const moving = { ...proposal, pickups: () => [new Map(Object.entries(phases))] };
    const pickups = [{ phases, reused: false }];
    const quick = api.ordinaryPlan(request, "find", { kind: "quick", wait: 3 }, moving);
    const source = observation(quick, { ...sample, long_run_ticks: 0, pickups });
    const plan = api.ordinaryPlan(request, "find", pass, moving, source);
    const row = failure(plan, { mode: "initial", judged_offsets: [0], pickups }, 0);
    row.run.check.failed_pickup_phases = phases;
    expect(api.compareStarts(plan, row)).toBe("failed");
    row.trace.pickups = [{ phases, reused: true }];
    expect(api.compareStarts(plan, row)).toBe("different");
    const bad = failure(quick, { ...sample, mode: "initial", long_run_ticks: 0, judged_offsets: [0], pickups }, 0);
    expect(api.compareStarts(quick, bad)).toBe("different");
});

it.runIf(present)("keeps an original failed capture when completion returns it unchanged", () => {
    const plan = api.ordinaryPlan(request, "full", { kind: "capture", ticks: 36000, phases: 12 }, proposal);
    const prior = failure(plan, { ...sample, mode: "initial", judged_offsets: [0] }, 0);
    expect(api.compareStarts(plan, prior)).toBe("failed");
    const continuation = api.ordinaryPlan(request, "full", { kind: "continue", ticks: 36000, phases: 12 }, proposal, prior);
    expect(api.compareStarts(continuation, observation(continuation, sample))).toBe("different");
});

it.runIf(present)("rejects one-copy rows with a layout and impossible early-stop prefixes", () => {
    const plan = assessed();
    const wrong = { ...none };
    row_layouts.set(wrong, { reading: 0, layout_index: 0 });
    expect(api.compareAssessment(plan, { plan, proof_ledger: [span, wrong, supply] }).losses).toBe("different");
    expect(api.compareAssessment(plan, { plan, proof_ledger: [span], early_stop: true }).losses).toBe("unknown");
});
