import type { RepeatCertificate } from "./plan/unclocked-run";

export type RepeatProof =
    | { status: "proved"; evidence: RepeatCertificate }
    | { status: "sampled"; window_cycles: number; reason?: "exact_key_failed" };

export type ClockRunProof = { part: "long_run" | "first_span" } & RepeatProof;
export type RecoveryProof = { part: "recovery"; loss: string; plan_index: number; copies_run?: number } & RepeatProof;
export type ProofLedgerRow = ClockRunProof | RecoveryProof | { part: "recovery"; status: "not_tried" };

export type ClockProof = { status: "proved" | "none" } | { status: "sampled"; window_cycles: number };

/** Summarize simulator evidence. The UI checks the clock verdict before displaying this result. */
export function clockProofOf({ proof_ledger }: { proof_ledger?: readonly ProofLedgerRow[] }): ClockProof {
    if (proof_ledger === undefined || !proof_ledger.some(row => row.part !== "recovery") || !proof_ledger.some(row => row.part === "recovery")
        || proof_ledger.some(row => row.status === "not_tried")) return { status: "none" };
    const samples = proof_ledger.flatMap(row => row.status === "sampled" ? [row.window_cycles] : []);
    return samples.length === 0 ? { status: "proved" } : { status: "sampled", window_cycles: Math.floor(Math.min(...samples)) };
}
