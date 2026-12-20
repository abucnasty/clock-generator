import { KEPLER_RULE } from "../clock-strategy";
import { currentRunBackend, runBackendCounts, type RunBackend, type RunCounts } from "../plan/run-backend";
import { tickLedgerOn, withTickLedger, type TickLedgerCount } from "../tick-ledger";
import type { Binding } from "./occurrence";

type Outcome = { kind: "verified" | "abstain" | "rejected" | "error"; reason?: string };
export interface ComparisonCost extends Binding {
    stage: "comparison";
    rule: typeof KEPLER_RULE;
    outcome: Outcome["kind"] | "cancelled";
    reason?: string;
    attempts: number;
    dispatches: number;
    batch_members: number;
    failure?: "refusal" | "throw" | "timeout" | "malformed";
    refused: number;
    unknown: number;
    ledger?: TickLedgerCount;
    before?: RunCounts;
    after?: RunCounts;
}

// The in-flight observer lives only for this invocation. Never put functions on the reported cost.
export interface ComparisonWork {
    readonly cost: Readonly<ComparisonCost>;
    ownsBackend(): boolean;
    stopped(signal?: () => boolean): boolean;
}

/** Synchronous, inside the comparison's own backend session, outside all proposal and verification work. */
export function withComparisonLedger<T extends Outcome>(
    { runId, requestId, ordinaryRevision, inputKey }: Binding, backend: RunBackend | undefined,
    report: (cost: ComparisonCost) => void, work: (owner: ComparisonWork) => T, cancelled: () => boolean = () => false,
): T {
    const cost: ComparisonCost = {
        runId, requestId, ordinaryRevision, inputKey, rule: KEPLER_RULE, stage: "comparison",
        attempts: 0, dispatches: 0, batch_members: 0, refused: 0, unknown: 0,
        outcome: "error", reason: "engine", before: backend && runBackendCounts(),
    };
    const signals = new Set([cancelled]);
    let latched = false;
    function stopped(signal?: () => boolean): boolean {
        if (latched) return true;
        if (signal) signals.add(signal);
        for (const source of signals) {
            if (source()) {
                latched = true;
                break;
            }
        }
        return latched;
    }
    function attempted(count: number) {
        if (stopped() || cost.failure) throw Error("Comparison stopped");
        cost.dispatches++;
        cost.attempts += count;
        cost.unknown += count;
    }
    function dispatch<R>(count: number, run: () => R): R {
        attempted(count);
        try {
            return run();
        } catch (error) {
            cost.failure = error instanceof Error && (error.name === "TimeoutError" || /timeout|timed out/i.test(error.message))
                ? "timeout" : "throw";
            throw error;
        }
    }
    function answered(text: string) {
        try {
            const answer = JSON.parse(text);
            if (answer.ok === false) {
                cost.refused++;
                cost.failure ??= "refusal";
                return;
            }
            if (answer.ok !== true) {
                cost.failure ??= "malformed";
                return;
            }
            // Match feedTheLoops: null slots are unused. Every populated slot must be credible.
            const detailed = answer.loop_ledger !== undefined;
            const loops = detailed ? answer.loop_ledger : answer.loops;
            let present = false;
            for (const name of ["prepare", "backpressure_prepare", "fill", "warm_up", "span", "extra_span", "loss"]) {
                const loop = loops?.[name];
                if (loop == null) continue;
                present = true;
                const ticks = detailed ? loop.stepped : loop;
                if (!Number.isSafeInteger(ticks) || ticks < 0) return;
                if (detailed && [loop.left_out, loop.continuation_credited].some(n =>
                    n !== undefined && (!Number.isSafeInteger(n) || n < 0))) return;
            }
            if (present) cost.unknown--;
        } catch { cost.failure ??= "malformed"; }
    }
    const core = backend?.core;
    let active = false;
    try {
        if (tickLedgerOn()) throw Error("Comparison requires an independent tick ledger");
        if (backend && core) {
            const batch = core.batch?.bind(core);
            backend.core = {
                run(request) {
                    const answer = dispatch(1, () => core.run(request));
                    answered(answer);
                    return answer;
                },
                ...(batch && { batch(requests: string[]) {
                    const result = dispatch(requests.length, () => {
                        cost.batch_members += requests.length;
                        return batch(requests);
                    });
                    result.answers.slice(0, requests.length).forEach(answered);
                    if (result.answers.length !== requests.length) cost.failure ??= "malformed";
                    return result;
                } }),
            };
        }
        const observed = backend?.core;
        active = true;
        function ownsBackend() {
            return active && !!backend && !!core && observed !== core
                && backend.core === observed && currentRunBackend() === backend;
        }
        const outcome = withTickLedger(count => { cost.ledger = count; },
            () => work({ cost, stopped, ownsBackend }), { read_shadows: false });
        cost.outcome = outcome.kind;
        cost.reason = outcome.reason;
        return outcome;
    } finally {
        active = false;
        if (backend && core) backend.core = core;
        cost.after = backend && runBackendCounts();
        if (stopped()) {
            cost.outcome = "cancelled";
            cost.reason = "stale";
        }
        report(cost);
    }
}
