import type { CoreCall, TaskCounts } from "./run-backend";

export interface DispatchCounts {
    dispatches: number;
    members: number;
    refused: number;
    malformed: number;
    missing_replies: number;
}

/** Count a reply by its wire envelope and return its value. Text that is no JSON is counted, then throws as `JSON.parse` does. */
function readCounted(totals: DispatchCounts, text: unknown): unknown {
    const missing = text === undefined || text === null;
    if (!missing) totals.missing_replies--;
    let known = missing;
    try {
        const answer = JSON.parse(text as string);
        if (typeof text === "string") {
            const refused = answer?.ok === false && typeof answer.refused === "string";
            if (refused) totals.refused++;
            known = refused || answer?.ok === true;
        }
        return answer;
    } finally {
        if (!known) totals.malformed++;
    }
}

/** The value of one reply, parsed once also where a task counts the replies. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function readReply(core: CoreCall, request: string): any {
    return core.read ? core.read(request) : JSON.parse(core.run(request));
}

export function countedCore(check: () => void, core: CoreCall, totals: DispatchCounts): CoreCall {
    function dispatch(request: string): string {
        check();
        totals.dispatches++;
        totals.members++;
        totals.missing_replies++;
        return core.run(request);
    }
    return {
        run(request) {
            const text = dispatch(request);
            try {
                readCounted(totals, text);
            } catch {
                // A malformed unused answer must not interrupt an earlier candidate.
            }
            return text;
        },
        read: request => readCounted(totals, dispatch(request)),
    };
}

export function deliver(report: ((counts: TaskCounts) => void) | undefined, snapshot: TaskCounts | undefined, errors: unknown[]): void {
    if (report && snapshot) {
        try {
            report(snapshot);
        } catch (error) {
            errors.push(error);
        }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) {
        throw Object.assign(new Error("Multiple simulator task failures"), { cause: errors[0], errors });
    }
}

export function requireSynchronous(work: unknown): void {
    if (typeof work !== "function" || ["[object AsyncFunction]", "[object AsyncGeneratorFunction]"].includes(Object.prototype.toString.call(work))) {
        throw new Error("Simulator tasks must be synchronous.");
    }
}

export function synchronousResult<T>(result: T): T {
    if (typeof (result as { then?: unknown } | null)?.then === "function") {
        throw new Error("Simulator tasks must be synchronous.");
    }
    return result;
}

export function emptyDispatchCounts(): DispatchCounts {
    return { dispatches: 0, members: 0, refused: 0,
        malformed: 0, missing_replies: 0 };
}
