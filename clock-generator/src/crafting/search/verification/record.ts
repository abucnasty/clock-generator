import { workerObservation } from "./worker-observation";
import { canonicalVerificationJson } from "./verification-signature";
import { startPhaseProofOn } from "../../trial/trial-core";
import type { Config } from "../../../config";
import type { AsBuiltRun } from "../../trial/trial-as-built";
import type { GenerateClockOptions } from "../../plan/unclocked-run-types";
import type { DisturbanceTrialReport } from "../../trial/disturbance-trial";
import type { ProofLedgerRow } from "../../assessment";
import { belongsToJudgment } from "./provenance";
import { compareAssessment, startDiagnostics, type OrdinaryObservation, type OrdinaryPlan } from "./ordinary-plan";
import { lossFactsOf, trialFactsOf } from "./facts";

type Bound = OrdinaryObservation & { run: AsBuiltRun };
type Binding = { observation: Bound; config: Config; controls: string; confirmed_build?: string | null };
type Listing = Parameters<typeof trialFactsOf>[0];
type Recovery = NonNullable<OrdinaryPlan["proposal"]["recovery"]>;
type Flags = { early_stop: boolean; copies_skipped: boolean };
export type VerificationEvent =
    | { kind: "starts"; plan: OrdinaryPlan; diagnostics: ReturnType<typeof startDiagnostics>; trace: Bound["trace"] }
    | { kind: "gap"; reason: string }
    | { kind: "loss"; reused: boolean; witness: boolean; reports: ReturnType<typeof lossFactsOf>[] }
    | { kind: "listing"; facts: ReturnType<typeof trialFactsOf>; comparison?: ReturnType<typeof compareAssessment>; flags: Flags }
    | { kind: "pricing"; flags?: Flags; comparison?: ReturnType<typeof compareAssessment>; ledger?: readonly ProofLedgerRow[] };

function session(emit: (event: VerificationEvent) => void) {
    return {
        token: {}, dispatch: undefined as string | undefined,
        worker: undefined as { config: string; phases: boolean; replay: true } | undefined,
        outputs: new WeakMap<object, { result: WeakSet<object>; controls: string; ledger: string;
            saved: ReturnType<typeof workerObservation>; deeper: ReturnType<typeof workerObservation> }>(),
        emit, request: undefined as OrdinaryPlan["request"] | undefined, bindings: new WeakMap<object, Binding>(), listings: new WeakMap<object, { plan: OrdinaryPlan; flags: Flags }>(),
        stage: "default" as OrdinaryPlan["stage"],
        settings: { confirmation_cut: false, prove_selected_clock: false } as Omit<OrdinaryPlan["request"], "prove_start_phases"> };
}

let current: ReturnType<typeof session> | undefined;
export function recording(): ReturnType<typeof session> | undefined { return current; }

/** Runs `work` with its emitted verification events held while keeping bindings intact, so a caller can replay only the winning attempt */
export function heldVerification<T>(work: () => T): { value: T; flush: () => void } {
    const owner = current;
    if (owner === undefined) return { value: work(), flush: () => {} };
    const emit = owner.emit;
    const events: VerificationEvent[] = [];
    owner.emit = event => events.push(event);
    try {
        return { value: work(), flush: () => events.forEach(event => emit(event)) };
    } finally {
        owner.emit = emit;
    }
}

/** Synchronous, internal diagnostic scope. No observation crosses a generation or worker boundary. */
export function observeVerification<T>(emit: (event: VerificationEvent) => void, run: () => T): T {
    const previous = current;
    current = session(emit);
    try { return run(); } finally { current = previous; }
}

export function verificationRequest<T>(config: Config, options: GenerateClockOptions, run: () => T): T {
    if (!current) return run();
    const emit = current.emit;
    return observeVerification(emit, () => {
        if (options.record_proof_replay === true) {
            current!.worker = { config: canonicalVerificationJson(config), replay: true,
                phases: options.prove_start_phases === true || startPhaseProofOn()
                    || (typeof process !== "undefined" && process.env?.CLOCK_PROOF_PHASES === "1") };
        }
        current!.stage = options.search_stage ?? "default";
        current!.settings = Object.freeze({ confirmation_cut: options.confirmation_cut !== false,
            prove_selected_clock: options.prove_selected_clock === true,
            search_for_fewer_wake_ups: config.overrides?.search_for_fewer_wake_ups });
        return run();
    });
}

export function sourceOf(run: AsBuiltRun, compact = false): Binding | undefined {
    const source = current?.bindings.get(compact ? run : run.check);
    if (!source) return;
    const original = source.observation;
    if (!belongsToJudgment(run.check, original.trace) || original.run.result !== run.result
        || original.run.stock !== run.stock || original.run.check !== run.check) return;
    return { ...source, observation: { ...original, run } };
}

export function compactCapture(run: AsBuiltRun): AsBuiltRun {
    const compact = { result: run.result, check: run.check };
    const source = sourceOf(run);
    if (source) {
        const binding = { ...source, observation: { ...source.observation, run: compact } };
        current!.bindings.set(compact, binding);
        current!.bindings.set(compact.check, binding);
        current!.bindings.delete(run);
    }
    return compact;
}

export function recordStarts(plan: OrdinaryPlan, result: { run: AsBuiltRun | null; trace: Bound["trace"] },
    config: Config, controls: string, reused?: AsBuiltRun, confirmed_build?: string | null) {
    const { run, trace } = result;
    const observation = run ? { plan, run, trace, reused } : { plan, run: null, trace, reused };
    if (observation.run) {
        const binding = { observation, config, controls, confirmed_build };
        current!.bindings.set(observation.run, binding);
        current!.bindings.set(observation.run.check, binding);
    }
    current!.emit({ kind: "starts", plan, trace, diagnostics: startDiagnostics(plan, observation) });
}

export function recordLosses(reports: DisturbanceTrialReport[], reused: boolean, witness = false) {
    current?.emit({ kind: "loss", reports: reports.map(lossFactsOf), reused, witness });
}

export function recordListing(clock: Listing, original: AsBuiltRun["check"] | undefined, flags: Flags, recovery: Recovery, actual = original) {
    if (!current) return;
    const source = original && current.bindings.get(original)?.observation;
    const facts = trialFactsOf(clock, source);
    const plan = source && { ...source.plan, proposal: { ...source.plan.proposal, recovery } };
    if (plan) current.listings.set(clock.assessment, { plan, flags });
    const comparison = plan && compareAssessment(plan, { plan, ...flags, verdict: clock.verdict,
        judged_output_wait: clock.judged_output_wait, proof_ledger: clock.assessment.proof_ledger });
    current.emit({ kind: "listing", facts, comparison, flags });
    // A rounded fallback retains its source, but the listed period has not been verified.
    const owner = current;
    const binding = actual && owner.bindings.get(actual);
    if (!owner.worker || !binding) return;
    try {
        const request = { ...owner.settings, prove_start_phases: owner.worker.phases };
        const groups = [...recovery()];
        const capture = (deeper: boolean) => workerObservation(binding.observation, () => groups,
            original !== undefined, flags, deeper, request);
        owner.outputs.set(clock.assessment, {
            result: new WeakSet([clock.result]), controls: binding.controls,
            ledger: canonicalVerificationJson(clock.assessment.proof_ledger ?? null),
            saved: capture(false), deeper: capture(true),
        });
    } catch {
        // Optional evidence must not change diagnostics, pricing or trial success.
        owner.outputs.delete(clock.assessment);
    }
}

export function recordPricing(clock: Listing, ledger?: readonly ProofLedgerRow[]) {
    if (!current) return;
    const binding = current.listings.get(clock.assessment);
    const plan = binding?.plan;
    const flags = binding?.flags;
    // No pilot or no replacement leaves the original proof in force. Keep the update itself absent.
    current.emit({ kind: "pricing", ledger, flags, comparison: plan && compareAssessment(plan,
        { plan, ...flags, verdict: clock.verdict, judged_output_wait: clock.judged_output_wait,
            proof_ledger: ledger ?? clock.assessment.proof_ledger }) });
}
