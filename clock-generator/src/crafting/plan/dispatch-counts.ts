import type { CoreCall, TaskCounts } from "./run-backend";

export interface DispatchCounts {
    dispatches: number;
    members: number;
    refused: number;
    malformed: number;
    missing_replies: number;
}

/** Inspect only the wire envelope. The normal reader still decides when to raise an error. */
function observeReply(totals: DispatchCounts, text: unknown): void {
    if (text === undefined || text === null) return;
    totals.missing_replies--;
    if (typeof text === "string") {
        try {
            const answer = JSON.parse(text);
            if (answer?.ok === true) return;
            if (answer?.ok === false && typeof answer.refused === "string") {
                totals.refused++;
                return;
            }
        } catch {
            // A malformed unused answer must not interrupt an earlier candidate.
        }
    }
    totals.malformed++;
}

export function countedCore(check: () => void, core: CoreCall, totals: DispatchCounts): CoreCall {
    return {
        run(request) {
            check();
            totals.dispatches++;
            totals.members++;
            totals.missing_replies++;
            const text = core.run(request);
            observeReply(totals, text);
            return text;
        },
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
