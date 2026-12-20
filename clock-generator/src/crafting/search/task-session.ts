import type { TaskCounts } from "../plan/run-backend";
import { withTickLedger, type TickLedgerCount } from "../tick-ledger";
import { checkedWork, type Outcome, type Owner, type Ticket, type Work } from "./lifetime";

interface Session {
    run<T>(work: () => T, report?: (counts: TaskCounts) => void): T;
    close(): void;
}

type Physical = Pick<Work, "steps" | "unknown">;
type Logical = {
    rows: readonly { credited_ticks?: number }[];
    memo_hits: readonly { hits: number }[];
};

function incomplete(counts: TaskCounts | undefined) {
    return !counts || counts.missing_replies !== 0 || counts.malformed !== 0
        || counts.malformed_batches !== 0 || counts.extra_replies !== 0;
}

// Ledger ticks include logical work. Only a physical receipt can establish steps.
function account(counts?: TaskCounts, ledger?: Logical, physical?: Physical) {
    let invalid = incomplete(counts);
    function sum(values: number[]) {
        let total = 0;
        for (const value of values) {
            if (!Number.isSafeInteger(value) || value < 0) invalid = true;
            else if (value > Number.MAX_SAFE_INTEGER - total) {
                invalid = true;
                total = Number.MAX_SAFE_INTEGER;
            } else total += value;
        }
        return total;
    }
    const credits = sum(ledger?.rows.map(row => row.credited_ticks ?? 0) ?? []);
    const hits = sum(ledger?.memo_hits.map(row => row.hits) ?? []);
    if (physical && typeof physical.unknown !== "boolean") invalid = true;
    const checked = checkedWork({
        calls: counts ? counts.dispatches : 0,
        members: counts ? counts.members : 0,
        credits, hits,
        steps: physical ? physical.steps : 0,
        unknown: invalid || counts?.panics !== 0 || !ledger || !physical || physical.unknown,
    });
    return { work: checked.work, invalid: invalid || checked.invalid };
}

export function taskWork(counts?: TaskCounts, ledger?: Logical, physical?: Physical): Work {
    return account(counts, ledger, physical).work;
}

export interface TaskReport<E> {
    outcome: Outcome<E>;
    work: Work;
    counts?: TaskCounts;
    ledger?: TickLedgerCount;
    accounting_errors: unknown[];
}

/** One synchronous host session per attempt in this realm. The coordinator admits tickets. */
export function openTaskSession(owner: Pick<Owner, "request" | "attempt">, session: Session) {
    const { request, attempt } = owner;
    const started = new Set<number>();
    let closed = false;
    let active = false;

    function execute<T, E>(ticket: Ticket<T>, work: () => Outcome<E>,
        readPhysical?: () => Physical | undefined, collect = true): TaskReport<E> {
        if (closed || active || ticket.request !== request || ticket.attempt !== attempt
            || !Number.isSafeInteger(ticket.id) || ticket.id < 1 || started.has(ticket.id)) {
            throw new Error("Invalid simulator task ownership");
        }
        started.add(ticket.id);
        active = true;
        try {
            const accounting_errors: unknown[] = [];
            let counts: TaskCounts | undefined;
            let ledger: TickLedgerCount | undefined;
            const captured: { outcome?: Outcome<E> } = {};
            let physical: Physical | undefined;
            function capture(snapshot: TaskCounts) {
                if (counts) accounting_errors.push(new Error("Duplicate simulator report"));
                else counts = snapshot;
            }
            function run() {
                try {
                    captured.outcome = session.run(work, capture);
                } catch (error) {
                    // Keep the binding's primary error and any ordered teardown failures intact.
                    captured.outcome = { kind: "crash", error };
                }
            }
            try {
                withTickLedger(collect ? count => { ledger = count; } : undefined, run, { read_shadows: false });
            } catch (error) {
                accounting_errors.push(error);
            }
            try {
                physical = readPhysical?.();
            } catch (error) {
                accounting_errors.push(error);
            }
            const measured = account(counts, ledger, physical);
            let outcome = captured.outcome;
            const fault = outcome?.kind === "crash" || outcome?.kind === "inconsistent";
            if (!fault && (!outcome || measured.invalid || accounting_errors.length)) {
                outcome = { kind: "inconsistent", error: accounting_errors[0] ?? new Error("Incomplete simulator report") };
            }
            const result = outcome ?? { kind: "inconsistent" as const, error: new Error("Missing simulator outcome") };
            const uncertain = result.kind === "crash" || result.kind === "inconsistent" || accounting_errors.length > 0;
            return { outcome: result, counts, ledger, accounting_errors,
                work: uncertain ? { ...measured.work, unknown: true } : measured.work };
        } finally {
            active = false;
        }
    }

    function close() {
        if (active) throw new Error("Cannot close an active simulator task");
        if (closed) return;
        closed = true;
        started.clear();
        session.close();
    }

    // Local routing keeps ticket identity. A worker instead sends its report to the coordinator.
    function executePending<T, E>(route: {
        readonly pending: readonly Ticket<T>[];
        complete(ticket: Ticket<T>, outcome: Outcome<E>, work: Work): boolean;
    }, ticket: Ticket<T>, work: () => Outcome<E>, readPhysical?: () => Physical | undefined,
    collect = true): TaskReport<E> | undefined {
        if (!route.pending.includes(ticket)) return;
        const report = execute(ticket, work, readPhysical, collect);
        return route.complete(ticket, report.outcome, report.work) ? report : undefined;
    }

    return { execute, executePending, close };
}
