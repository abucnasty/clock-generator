import type { Config } from "../../config";
import type { GenerateClockOptions } from "../plan/unclocked-run-types";
import type { RepeatCertificate } from "../plan/unclocked-run-build";
import type { SpanProofInputs } from "../trial/trial-long-run";

export type SampleReason = "exact_key_failed" | "fork_failed" | "cap" | "no_stride" | "judgment_failed";

export type RepeatProof =
    | { status: "proved"; evidence: RepeatCertificate }
    | { status: "sampled"; window_cycles: number; reason?: SampleReason };

type LedgerProof = RepeatProof | { status: "contradicted"; window_cycles: number; evidence: RepeatCertificate };
export type ClockRunProof = { part: "long_run" | "first_span" } & LedgerProof;
export type RecoveryProof = { part: "recovery"; loss: string; plan_index: number; copies_run?: number } & LedgerProof;
export type ProofLedgerRow = ClockRunProof | RecoveryProof | { part: "recovery"; status: "not_tried" };

export type ClockProof = { status: "proved" | "none" } | { status: "sampled"; window_cycles: number };

export interface PricedProofSummary {
    pilot: "proved" | "no_repeat" | "fork_failed" | "no_stride" | "unavailable";
    pilot_bins?: number;
    pilot_bin_ticks?: number;
    projected_ticks?: number;
    rerun_ticks: number;
    credited_ticks?: number;
    fork_ticks: number;
}

type SpanRecipe = {
    request: string;
    inputs: SpanProofInputs;
    baseline: boolean;
};
type LossRecipe = {
    request: string;
    baseline: boolean;
    witness: boolean;
    no_stride?: true;
};

type RecoveryLayout = { reading: number; layout_index: number };

// Requests are attached to the observations they produced. Verification reuse keeps the same
// objects, and discarded candidates give up their requests along with their rows. Only this module writes them.
const proof_requests = new WeakMap<object, string>();
const span_proof_recipes = new WeakMap<ClockRunProof, SpanRecipe>();
const loss_proof_recipes = new WeakMap<RecoveryProof, LossRecipe>();
const recovery_layouts = new WeakMap<RecoveryProof, RecoveryLayout>();

/** Remember the core request that produced an observation, so that rows made from it can be priced later. */
export function rememberProofRequest(observation: object, request: string): void {
    proof_requests.set(observation, request);
}

/** A sampled clock-run row made from `observation` keeps the recipe for pricing it, when the request is known. */
export function recordSpanProof(row: ClockRunProof, observation: object | undefined, baseline: boolean, inputs: SpanProofInputs): void {
    const request = observation === undefined ? undefined : proof_requests.get(observation);
    if (row.status === "sampled" && request !== undefined) span_proof_recipes.set(row, { request, baseline, inputs });
}

/** A recovery row records the copies layout it ran in and, when its trial's request is known, the recipe for pricing it. */
export function recordRecoveryProof(
    row: RecoveryProof,
    at: RecoveryLayout | undefined,
    priced?: { trial: object; recipe: () => Omit<LossRecipe, "request"> },
): void {
    if (at !== undefined) recovery_layouts.set(row, at);
    if (priced === undefined) return;
    const request = proof_requests.get(priced.trial);
    if (request !== undefined) loss_proof_recipes.set(row, { request, ...priced.recipe() });
}

export function recoveryLayoutOf(row: RecoveryProof): Readonly<RecoveryLayout> | undefined {
    return recovery_layouts.get(row);
}

/** The recipe recorded for pricing this row, if any. */
export function proofRecipeOf(row: RecoveryProof): Readonly<LossRecipe> | undefined;
export function proofRecipeOf(row: ClockRunProof): Readonly<SpanRecipe> | undefined;
export function proofRecipeOf(row: ClockRunProof | RecoveryProof): Readonly<SpanRecipe | LossRecipe> | undefined {
    return row.part === "recovery" ? loss_proof_recipes.get(row) : span_proof_recipes.get(row);
}

/**
 * The ledger with each row in `replacements` swapped for its replacement. A replaced recovery row keeps the layout it ran
 * in, so row identity survives pricing. Its recipe stays with the original row and is not copied.
 */
export function replaceLedgerRows(
    ledger: readonly ProofLedgerRow[],
    replacements: ReadonlyMap<ProofLedgerRow, ProofLedgerRow>,
): ProofLedgerRow[] {
    return ledger.map(row => {
        const next = replacements.get(row);
        if (!next) return row;
        if (next !== row && row.part === "recovery" && row.status !== "not_tried"
            && next.part === "recovery" && next.status !== "not_tried") {
            const layout = recovery_layouts.get(row);
            if (layout) recovery_layouts.set(next, layout);
        }
        return next;
    });
}

/** The only trigger for the selected clock's priced proof: Node, the browser worker and the hook all ask here. */
export function proofRequested(config: Config, options: Pick<GenerateClockOptions, "prove_selected_clock">): boolean {
    return options.prove_selected_clock === true || config.overrides?.search_for_fewer_wake_ups === true;
}

/** The proof recipe for each row, in ledger order, so a reused clock can be priced on another worker. */
export type ClockProofReplay = readonly (SpanRecipe | LossRecipe | null)[];

export function clockProofReplayOf(ledger: readonly ProofLedgerRow[]): ClockProofReplay {
    return ledger.map(row => {
        if (row.part !== "recovery") return span_proof_recipes.get(row) ?? null;
        return row.status === "not_tried" ? null : loss_proof_recipes.get(row) ?? null;
    });
}

export function restoreClockProofReplay(ledger: readonly ProofLedgerRow[], replay: ClockProofReplay): void {
    ledger.forEach((row, index) => {
        const recipe = replay[index];
        if (recipe == null) return;
        if (row.part !== "recovery" && "inputs" in recipe) span_proof_recipes.set(row, recipe);
        if (row.part === "recovery" && row.status !== "not_tried" && "witness" in recipe) loss_proof_recipes.set(row, recipe);
    });
}

/** Summarize simulator evidence. The UI checks the clock verdict before displaying this result. */
export function clockProofOf({ proof_ledger }: { proof_ledger?: readonly ProofLedgerRow[] }): ClockProof {
    if (proof_ledger === undefined || !proof_ledger.some(row => row.part !== "recovery") || !proof_ledger.some(row => row.part === "recovery")
        || proof_ledger.some(row => row.status === "not_tried")) return { status: "none" };
    const samples = proof_ledger.flatMap(row => row.status === "sampled" || row.status === "contradicted" ? [row.window_cycles] : []);
    return samples.length === 0 ? { status: "proved" } : { status: "sampled", window_cycles: Math.floor(Math.min(...samples)) };
}
