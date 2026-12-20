import { Lifetime, addWork, checkedWork, type Fault, type Outcome, type Owner, type Receipt,
    type Task, type Ticket, type Work } from "./lifetime";

type Ready = {
    kind: "ready";
    request: string;
    stage: string;
    facts: unknown;
    capabilities: unknown;
    binding: unknown;
    controls: unknown;
    verification: unknown;
    preparation: Work;
};
type Stop = { kind: "invalid" | "impossible" | "check"; reason: unknown };
export type Prepared<I extends Ready> = I | (Stop & { preparation: Work });

type Finish<R> =
    | { kind: "success"; source: Ticket<unknown>; result: R; trials?: number }
    | { kind: "exhausted" | "no-clock"; diagnostics: unknown }
    | { kind: "unsupported"; reason: unknown };
export type Decision<T, R> = Finish<R> | { kind: "dispatch"; tasks: readonly Task<T>[] } | { kind: "wait" };
type Refusal = { planner: string; reason: unknown };
type Terminal<R> = Stop | Exclude<Finish<R>, { kind: "unsupported" }> | Fault
    | { kind: "cancel" | "edit" }
    | { kind: "cleanup-failed"; error: unknown }
    | { kind: "unsupported"; reasons: readonly Refusal[] };

type Advance<T, R> = (reply: Receipt<T, R> | undefined, remaining: number) => Decision<T, R>;
export interface Planner<I extends Ready, T, R> {
    readonly id: string;
    readonly version: string;
    readonly model: string;
    readonly preferences: Owner["preferences"];
    /** Admission units are task slots including retries, independent of physical steps. */
    readonly budget: number;
    unsupported(input: I): unknown | null;
    open(input: I, owner: Owner): Advance<T, R>;
}

/** The ordinary planner's identity in every host: one admission unit and no preferences. */
export function ordinaryPlanner(model: string): { id: string } & Pick<Owner, "version" | "model" | "preferences" | "budget"> {
    return { id: "ordinary", version: "1", model, preferences: {}, budget: 1 };
}

type RankedRows = readonly { ranking: { no_enable_windows?: boolean } }[];
type ListingSummary =
    | { recommendation?: number | null; selected_index?: number; display?: number | null; alternatives: RankedRows }
    | { recommendation?: number | null; legacy: { selected_index: number; alternatives: RankedRows } };

/** How a host settles a finished listing: a recommended clock, a clock without enable windows, or nothing. */
function listingOutcome(result: ListingSummary): "success" | "no-clock" | "exhausted" {
    const listing = "legacy" in result ? result.legacy : result;
    const index = result.recommendation ?? ("display" in listing ? listing.display ?? listing.selected_index : listing.selected_index);
    const row = index == null ? undefined : listing.alternatives[index];
    if (row?.ranking.no_enable_windows) return "no-clock";
    return result.recommendation != null && row ? "success" : "exhausted";
}

export function ordinaryOutcome<R extends ListingSummary>(result: R): Outcome<R> {
    return listingOutcome(result) === "success" ? { kind: "verified", evidence: result } : { kind: "observed", observation: result };
}

/** Single-ticket ordinary route: dispatch once, then settle a verified winner or observed diagnostic. */
export function ordinaryAdvance<R extends ListingSummary>(): Advance<null, R> {
    return reply => {
        if (!reply) return { kind: "dispatch", tasks: [{ slot: "generation", payload: null }] };
        if (reply.outcome.kind === "verified") return { kind: "success", source: reply.task, result: reply.outcome.evidence };
        if (reply.outcome.kind === "observed") {
            const kind = listingOutcome(reply.outcome.observation as ListingSummary);
            return { kind: kind === "no-clock" ? "no-clock" : "exhausted", diagnostics: reply.outcome.observation };
        }
        throw new Error("Unexpected ordinary generation outcome");
    };
}

// The worker can decide before construction while the coordinator owns the
// asynchronous lifetime. Admission itself owns no session or outstanding work.
export function admitPlanner<I extends Ready>(input: I, planner: Pick<Planner<I, never, never>,
    "id" | "version" | "model" | "preferences" | "budget" | "unsupported">, attempt: number) {
    const reason = planner.unsupported(input);
    if (reason !== null) return { kind: "unsupported" as const, reason };
    const owner: Owner = Object.freeze({
        request: input.request, attempt, stage: input.stage, planner: planner.id, version: planner.version,
        model: planner.model, preferences: Object.freeze({ ...planner.preferences }), budget: planner.budget,
    });
    return { kind: "admitted" as const, owner };
}

interface Routes<I extends Ready, T, R> {
    ordinary: Planner<I, T, R>;
    preferred?: Planner<I, T, R>;
    bypass?: boolean;
    /** Validated first ordinary decision transferred from the planning worker. */
    admitted?: Owner;
    /** Release the owner and return only work not already credited to accepted replies. */
    retire(owner: Owner, pending: readonly Ticket<T>[]): Work | void;
}

type RecordOfAttempt<T, R> = {
    owner: Owner;
    work: Work;
    receipts: readonly Receipt<T, R>[];
    outcome: Terminal<R> | Finish<R>;
    abandoned: readonly Ticket<T>[];
    cleanup_error?: unknown;
};

// One instance per prepared request. Hosts must allocate a fresh request ID on restart.
// A planner sees only its own replies. It cannot dispatch a fallback or settle an owner.
export function routeSearch<I extends Ready, T, R>(input: Prepared<I>, routes: Routes<I, T, R>) {
    const unsupported: { planner: string; reason: unknown }[] = [];
    const attempts: RecordOfAttempt<T, R>[] = [];
    let result: Terminal<R> | undefined;
    let active: Lifetime<T, R> | undefined;
    let advance: Advance<T, R> | undefined;
    const preparation = checkedWork(input.preparation);
    let total = preparation.work;
    let prior_exhaustion: Terminal<R> | undefined;
    let ordinary_started = false;

    function end(outcome: Terminal<R> | Finish<R>) {
        const current = active;
        if (!current) return;
        active = undefined;
        advance = undefined;
        const abandoned = current.outstanding;
        const { owner, receipts } = current;
        const record: RecordOfAttempt<T, R> = { owner, receipts, abandoned, outcome, work: current.work };
        if (outcome.kind === "unsupported" && "reason" in outcome) {
            unsupported.push({ planner: owner.planner, reason: outcome.reason });
        }
        const primary_fault = outcome.kind === "crash" || outcome.kind === "inconsistent";
        try {
            if (current.close(routes.retire(owner, abandoned))) {
                const error = new Error("Invalid retirement work");
                record.cleanup_error = error;
                if (!primary_fault) outcome = { kind: "inconsistent", error };
            }
        } catch (error) {
            current.close({ steps: 0, calls: 0, hits: 0, members: 0, credits: 0, unknown: true });
            record.cleanup_error = error;
            if (!primary_fault) outcome = { kind: "cleanup-failed", error };
        }
        record.work = current.work;
        attempts.push(record);
        total = addWork(total, current.work);
        if (outcome.kind === "unsupported") {
            unavailable();
        } else if (!ordinary_started && outcome.kind === "exhausted") {
            prior_exhaustion = outcome;
            startOrdinary();
        } else {
            result = outcome;
        }
    }

    function unavailable() {
        if (!ordinary_started) startOrdinary();
        else result = prior_exhaustion ?? { kind: "unsupported", reasons: unsupported.slice() };
    }

    function inconsistent(message: string) {
        end({ kind: "inconsistent", error: new Error(message) });
    }

    function step(reply?: Receipt<T, R>) {
        const current = active;
        if (!current || !advance) return;
        try {
            const decision = advance(reply, current.remaining);
            if (active !== current) return;
            switch (decision.kind) {
                case "dispatch":
                    if (!current.issue(decision.tasks)) inconsistent("Invalid slots or exhausted task budget");
                    return;
                case "wait":
                    if (!current.outstanding.length) inconsistent("No pending task");
                    return;
                case "success":
                    if (!current.receipts.some(r => r.task === decision.source && r.outcome.kind === "verified"
                        && r.outcome.evidence != null && Object.is(r.outcome.evidence, decision.result))) {
                        inconsistent("Missing verified source in this attempt");
                        return;
                    }
                    break;
            }
            end(decision);
        } catch (error) {
            if (active === current) end({ kind: "crash", error });
        }
    }

    function start(planner: Planner<I, T, R>) {
        if (input.kind !== "ready") return;
        try {
            const decision = routes.admitted
                ? { kind: "admitted" as const, owner: routes.admitted }
                : admitPlanner(input, planner, attempts.length + 1);
            if (decision.kind === "unsupported") {
                unsupported.push({ planner: planner.id, reason: decision.reason });
                unavailable();
                return;
            }
            const { owner } = decision;
            if (routes.admitted && (routes.preferred || owner.request !== input.request || owner.stage !== input.stage
                || owner.attempt !== 1 || owner.planner !== planner.id || owner.model !== planner.model
                || owner.version !== planner.version || owner.budget !== planner.budget
                || JSON.stringify(owner.preferences) !== JSON.stringify(planner.preferences))) {
                result = { kind: "inconsistent", error: new Error("Invalid worker admission") };
                return;
            }
            if (!Number.isSafeInteger(owner.budget) || owner.budget < 0) {
                result = { kind: "inconsistent", error: new Error("Invalid task budget") };
                return;
            }
            active = new Lifetime<T, R>(owner);
            advance = planner.open(input, owner);
            if (typeof advance !== "function") return inconsistent("Missing planner advance function");
            step();
        } catch (error) {
            if (active) end({ kind: "crash", error });
            else result = { kind: "crash", error };
        }
    }

    function startOrdinary() {
        ordinary_started = true;
        start(routes.ordinary);
    }

    if (preparation.invalid) result = { kind: "inconsistent", error: new Error("Invalid preparation work") };
    else if (input.kind !== "ready") result = { kind: input.kind, reason: input.reason };
    else if (!routes.bypass && routes.preferred) start(routes.preferred);
    else startOrdinary();

    return {
        get pending() { return active?.outstanding ?? []; },
        get receipts() { return active?.receipts.slice() ?? []; },
        get owner() { return active?.owner; },
        get attempts(): readonly RecordOfAttempt<T, R>[] { return attempts.slice(); },
        get unsupported(): readonly { planner: string; reason: unknown }[] { return unsupported.slice(); },
        get result() { return result; },
        get work() { return active ? addWork(total, active.work) : total; },
        complete(ticket: Ticket<T>, outcome: Outcome<R>, work: Work): boolean {
            // Normalize malformed outcomes before recording the receipt. Only the active ticket can settle.
            if (!outcome || !["observed", "bound", "verified", "incomplete", "failed", "crash", "inconsistent"].includes(outcome.kind)) {
                outcome = { kind: "inconsistent", error: new Error("Invalid task outcome") };
            }
            const accepted = active?.accept(ticket, outcome, work);
            if (!accepted) return false;
            if (outcome.kind === "crash" || outcome.kind === "inconsistent") end(outcome);
            else if (accepted.invalid) inconsistent("Invalid task work");
            else step(accepted.receipt);
            return true;
        },
        cancel(kind: "cancel" | "edit") { end({ kind }); },
    };
}
