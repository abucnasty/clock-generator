// Steps are a known subtotal. Unknown means at least one contribution is incomplete.
export type Work = Readonly<{
    steps: number;
    unknown: boolean;
    calls: number;
    members: number;
    credits: number;
    hits: number;
}>;

// Preserve good counters even if another field in the same report is corrupt.
export function checkedWork(value: Work | void): { work: Work; invalid: boolean } {
    if (value === null || typeof value !== "object") {
        const work = Object.freeze({ steps: 0, calls: 0, members: 0, credits: 0, hits: 0, unknown: true });
        return { work, invalid: true };
    }
    let invalid = typeof value.unknown !== "boolean";
    function count(n: number) {
        if (Number.isSafeInteger(n) && n >= 0) return n;
        invalid = true;
        return 0;
    }
    const work = Object.freeze({
        steps: count(value.steps), calls: count(value.calls), members: count(value.members),
        credits: count(value.credits), hits: count(value.hits), unknown: invalid || value.unknown,
    });
    return { work, invalid };
}

export function addWork(a: Work, b: Work): Work {
    // Both inputs were validated at receipt. On overflow keep the largest safe lower bound.
    let unknown = a.unknown || b.unknown;
    function sum(left: number, right: number) {
        if (Number.MAX_SAFE_INTEGER - left >= right) return left + right;
        unknown = true;
        return Number.MAX_SAFE_INTEGER;
    }
    const steps = sum(a.steps, b.steps);
    const calls = sum(a.calls, b.calls);
    const members = sum(a.members, b.members);
    const credits = sum(a.credits, b.credits);
    const hits = sum(a.hits, b.hits);
    return Object.freeze({ steps, calls, members, credits, hits, unknown });
}

export type Owner = Readonly<{
    request: string;
    attempt: number;
    stage: string;
    planner: string;
    version: string;
    model: string;
    preferences: Readonly<Record<string, string | number | boolean>>;
    budget: number;
}>;

export type Task<T> = Readonly<{ slot: string; payload: T }>;
export type Ticket<T> = Task<T> & Readonly<{ request: string; attempt: number; id: number }>;
export type Fault = { kind: "crash" | "inconsistent"; error: unknown };
export type Outcome<E> =
    | { kind: "verified"; evidence: E }
    | { kind: "observed"; observation: unknown }
    | { kind: "bound"; bound: unknown; assumptions: readonly string[]; arms: readonly string[] }
    | { kind: "failed" | "incomplete"; reason: unknown }
    | Fault;
export type Receipt<T, E> = Readonly<{ task: Ticket<T>; outcome: Outcome<E>; work: Work }>;

export class Lifetime<T, E> {
    private readonly pending = new Map<number, Ticket<T>>();
    private readonly received: Receipt<T, E>[] = [];
    private issued = 0;
    private total: Work = { steps: 0, unknown: false, calls: 0, members: 0, credits: 0, hits: 0 };

    constructor(readonly owner: Owner) {}

    get remaining() { return this.owner.budget - this.issued; }
    get outstanding() { return Array.from(this.pending.values()); }
    get receipts(): readonly Receipt<T, E>[] { return this.received; }
    get work() { return this.total; }

    issue(tasks: readonly Task<T>[]) {
        if (!tasks.length || tasks.length > this.remaining) return false;
        const slots = new Set(this.outstanding.map(t => t.slot));
        for (const { slot } of tasks) {
            if (typeof slot !== "string" || !slot.trim() || slots.has(slot)) return false;
            slots.add(slot);
        }
        const { request, attempt } = this.owner;
        for (const task of tasks) {
            const id = ++this.issued;
            this.pending.set(id, Object.freeze({ ...task, request, attempt, id }));
        }
        return true;
    }

    accept(ticket: Ticket<T>, outcome: Outcome<E>, work: Work) {
        const task = this.pending.get(ticket.id);
        if (!task || ticket.request !== task.request || ticket.attempt !== task.attempt
            || ticket.slot !== task.slot) return;
        const checked = checkedWork(work);
        const receipt: Receipt<T, E> = Object.freeze({
            task, outcome: Object.freeze({ ...outcome }), work: checked.work,
        });
        this.pending.delete(task.id);
        this.received.push(receipt);
        this.total = addWork(this.total, checked.work);
        return { receipt, invalid: checked.invalid };
    }

    // The adapter can reconcile abandoned dispatches from parent receipts.
    // Only an explicit settlement can establish that none of them ran.
    close(settlement: Work | void) {
        const checked = settlement === undefined ? undefined : checkedWork(settlement);
        if (checked) this.total = addWork(this.total, checked.work);
        else if (this.pending.size) this.total = { ...this.total, unknown: true };
        this.pending.clear();
        return checked?.invalid ?? false;
    }
}
