import { exactWitnessTrial, type LossTrial } from "./disturbance-trial";
import { timedMaker } from "./maker-log";
import { feedTheLoops, lossOutcomeOf, verifiedStockOf } from "./plan/core-result";
import { wire_priced_span } from "./plan/core-run-wire";
import { currentRunBackend } from "./plan/run-backend";
import type { RepeatCertificate } from "./plan/unclocked-run";
import { clockProofOf, loss_proof_recipes, span_proof_recipes, type PricedProofSummary, type ProofLedgerRow, type RecoveryProof } from "./proof-ledger";
import { attachRowWitness, copiesScopeOf, releaseReturnWitnessInterning, rememberWireWitness, row_layouts, SINGLE_COPY_SCOPE, wire_witnesses } from "./return-witness";
import { spanProofPasses } from "./trial";
import { beginTickLoop, withTickPurpose } from "./tick-ledger";

const PILOT_BINS = 640;
const PRICE = 5;

type ProofUpdate = { proof_ledger: readonly ProofLedgerRow[]; priced_proof: PricedProofSummary };
type Sample = ProofLedgerRow & { status: "sampled" };
type RecoverySample = RecoveryProof & { status: "sampled" };
type CoreAnswer = {
    ok: boolean;
    fields: unknown;
    loops: Parameters<typeof feedTheLoops>[0];
    loop_ledger?: Parameters<typeof feedTheLoops>[1];
    priced_span?: unknown;
};

function pilotOf(ledger: readonly ProofLedgerRow[]): RecoveryProof | undefined {
    return ledger.find((row): row is RecoveryProof => row.part === "recovery" && row.status !== "not_tried"
        && row.loss === "none" && row.copies_run === undefined && loss_proof_recipes.has(row));
}

export function hasPricedProof(ledger: readonly ProofLedgerRow[] | undefined): boolean {
    return ledger !== undefined && clockProofOf({ proof_ledger: ledger }).status === "sampled" && pilotOf(ledger) !== undefined;
}

function recoveryPasses(trial: LossTrial, expected: number, witness: boolean): boolean {
    const proof = trial.priced_repeat;
    return proof?.status === "proved" && proof.judgment.recovers && !trial.copies_not_judged?.length
        && (!witness || exactWitnessTrial(proof.judgment, proof.copies ?? undefined, expected));
}

function checked<Row extends Sample>(row: Row, evidence: RepeatCertificate, before: boolean, after: boolean): ProofLedgerRow {
    if (before !== after) return { ...row, status: "contradicted", evidence };
    if (!after) return { ...row, reason: "judgment_failed" };
    const { window_cycles: _cycles, reason: _reason, ...part } = row;
    return { ...part, status: "proved", evidence };
}

function priceProof(ledger: readonly ProofLedgerRow[], pilot: RecoveryProof): ProofUpdate {
    const rows = new Map<ProofLedgerRow, ProofLedgerRow>();
    const summary: PricedProofSummary = { pilot: "unavailable", rerun_ticks: 0, fork_ticks: 0 };
    const result = () => ({ proof_ledger: ledger.map(row => {
        const next = rows.get(row);
        if (!next) return row;
        if (next !== row && row.part === "recovery" && row.status !== "not_tried"
            && next.part === "recovery" && next.status !== "not_tried") {
            const layout = row_layouts.get(row);
            if (layout) row_layouts.set(next, layout);
        }
        return next;
    }), priced_proof: summary });
    const samples = ledger.filter((row): row is RecoverySample => row.part === "recovery" && row.status === "sampled");
    for (const row of samples) {
        if (loss_proof_recipes.get(row)?.no_stride) rows.set(row, { ...row, reason: "no_stride" });
    }
    const pilot_source = loss_proof_recipes.get(pilot)!;
    if (pilot_source.no_stride) {
        summary.pilot = "no_stride";
        return result();
    }
    const backend = currentRunBackend();
    if (backend === undefined) return result();

    const ask = (text: string, pricing: object, loss: boolean): CoreAnswer | undefined => {
        const request = JSON.parse(text);
        const options = JSON.parse(request.options);
        if (loss) options.disturbance_trial.recover_to_certificate = pricing;
        else Object.assign(options, pricing);
        const answer: CoreAnswer = JSON.parse(backend.core.run(JSON.stringify({ ...request, options: JSON.stringify(options) })));
        if (!answer.ok) return undefined;
        const credited = answer.loop_ledger?.loss?.continuation_credited ?? 0;
        feedTheLoops(answer.loops, answer.loop_ledger, credited);
        if (credited > 0) summary.credited_ticks = (summary.credited_ticks ?? 0) + credited;
        if (answer.loop_ledger !== undefined) {
            for (const work of Object.values(answer.loop_ledger)) {
                if (work && "stepped" in work) summary.rerun_ticks += work.stepped;
            }
        }
        return answer;
    };
    const countFork = (ticks: number) => {
        summary.fork_ticks += ticks;
        if (ticks > 0) beginTickLoop("priced_proof_step", () => ticks)?.close();
    };

    const judgeRecovery = (row: RecoverySample, trial: LossTrial | undefined, expected: number): boolean => {
        const source = loss_proof_recipes.get(row)!;
        const priced = trial?.priced_repeat;
        if (priced === undefined) return false;
        const next = priced.status === "sampled" ? { ...row, reason: priced.reason }
            : checked(row, priced.evidence, source.baseline, recoveryPasses(trial!, expected, source.witness));
        if (next.status === "proved" && priced.status === "proved") {
            if (row.copies_run === undefined) {
                attachRowWitness(next, priced, SINGLE_COPY_SCOPE);
            } else {
                const at = row_layouts.get(row);
                const raw_witness = wire_witnesses.get(priced);
                if (at !== undefined && raw_witness !== undefined) {
                    attachRowWitness(next, priced, copiesScopeOf(raw_witness, row.copies_run, at, priced.copies ?? [], trial!.copies_not_judged));
                }
            }
        }
        rows.set(row, next);
        return next.status === "contradicted";
    };

    const trial_answer = ask(pilot_source.request, { cap_bins: PILOT_BINS, trials: [pilot.plan_index], pilot: true }, true);
    if (trial_answer === undefined) {
        summary.pilot = "fork_failed";
        return result();
    }
    const first = lossOutcomeOf(trial_answer);
    const pilot_trial = first.trials.find(trial => trial.plan_index === pilot.plan_index);
    const pilot_price = pilot_trial?.priced_repeat;
    countFork(pilot_price?.ticks_added ?? 0);
    const contradiction = pilot.status === "sampled" && judgeRecovery(pilot, pilot_trial, first.expected_per_bin);
    if (pilot_price?.status !== "proved") {
        summary.pilot = pilot_price === undefined ? "unavailable" : pilot_price.reason === "cap" ? "no_repeat" : "fork_failed";
        if (summary.pilot === "no_repeat") summary.pilot_bins = PILOT_BINS;
        return result();
    }
    const cap = PRICE * pilot_price.bins;
    summary.pilot = "proved";
    summary.pilot_bins = pilot_price.bins;
    summary.pilot_bin_ticks = first.bin_ticks;
    const to_price = samples.filter(row => !loss_proof_recipes.get(row)?.no_stride);
    summary.projected_ticks = to_price.length * pilot_price.bins * first.bin_ticks;
    if (contradiction) return result();

    const requests = new Map<string, RecoverySample[]>();
    for (const row of to_price) {
        if (row === pilot) continue;
        const source = loss_proof_recipes.get(row);
        if (source === undefined) continue;
        const group = requests.get(source.request);
        if (group === undefined) requests.set(source.request, [row]);
        else group.push(row);
    }
    for (const [request, group] of requests) {
        const answer = ask(request, { cap_bins: cap, trials: group.map(row => row.plan_index) }, true);
        if (answer === undefined) {
            for (const row of group) rows.set(row, { ...row, reason: "fork_failed" });
            continue;
        }
        const outcome = lossOutcomeOf(answer);
        for (const trial of outcome.trials) countFork(trial.priced_repeat?.ticks_added ?? 0);
        for (const row of group) {
            if (judgeRecovery(row, outcome.trials.find(trial => trial.plan_index === row.plan_index), outcome.expected_per_bin)) return result();
        }
    }

    for (const row of ledger) {
        if (row.part !== "long_run" || row.status !== "sampled") continue;
        const span = span_proof_recipes.get(row);
        if (span === undefined) continue;
        const answer = ask(span.request, { prove_repeat_cycles: cap * first.window_cycles_per_bin }, false);
        if (answer === undefined) rows.set(row, { ...row, reason: "fork_failed" });
        if (answer?.priced_span === undefined) continue;
        const raw_priced = answer.priced_span;
        const priced = wire_priced_span.parse(raw_priced);
        if (typeof raw_priced === "object" && raw_priced !== null) {
            rememberWireWitness(priced, (raw_priced as Record<string, unknown>).return_witness);
        }
        countFork(priced.ticks_added);
        if (priced.status === "sampled") rows.set(row, { ...row, reason: priced.reason });
        else if (priced.repeat.certification !== undefined) {
            const next = checked(row, priced.repeat.certification, span.baseline, spanProofPasses(span.inputs, verifiedStockOf(priced.stock), priced.repeat));
            if (next.status === "proved") attachRowWitness(next, priced, SINGLE_COPY_SCOPE);
            rows.set(row, next);
        }
    }
    return result();
}

export function priceClockLedger(ledger: readonly ProofLedgerRow[]): ProofUpdate | undefined {
    const pilot = pilotOf(ledger);
    if (pilot === undefined || clockProofOf({ proof_ledger: ledger }).status !== "sampled") return undefined;
    try {
        return timedMaker("priced_proof", () => withTickPurpose("priced_proof", () => priceProof(ledger, pilot)));
    } finally {
        // the rows priced here keep their witnesses; the caches that shared them are not kept (the worker prices alone)
        releaseReturnWitnessInterning();
    }
}
