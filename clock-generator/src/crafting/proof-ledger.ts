import type { Config } from "../config";
import type { GenerateClockOptions, RepeatCertificate } from "./plan/unclocked-run";
import type { SpanProofInputs } from "./trial";

export type {
    ReturnWitness,
    ReturnWitnessHand,
    ReturnWitnessItemCount,
    ReturnWitnessKind,
    ReturnWitnessLane,
    ReturnWitnessMachine,
    ReturnWitnessPart,
    ReturnWitnessPartialCopy,
    ReturnWitnessPartialCopyPart,
    ReturnWitnessScope,
} from "./return-witness";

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

// Requests are attached to the observations they produced. Verification reuse keeps the same
// objects, and discarded candidates give up their requests along with their rows.
export const proof_requests = new WeakMap<object, string>();
export const span_proof_recipes = new WeakMap<ClockRunProof, SpanRecipe>();
export const loss_proof_recipes = new WeakMap<RecoveryProof, LossRecipe>();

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
