import type { RepeatCertificate } from "./plan/unclocked-run";

export type RepeatProof =
    | { status: "proved"; evidence: RepeatCertificate }
    | { status: "sampled"; window_cycles: number; reason?: "exact_key_failed" };

export type ClockRunProof = { part: "long_run" | "first_span" } & RepeatProof;
export type RecoveryProof = { part: "recovery"; loss: string; plan_index: number; copies_run?: number } & RepeatProof;
export type ProofLedgerRow = ClockRunProof | RecoveryProof | { part: "recovery"; status: "not_tried" };
