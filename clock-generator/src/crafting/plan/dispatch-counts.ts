import type { CoreCall, TaskCounts } from "./run-backend";

export interface DispatchCounts {
    dispatches: number;
    members: number;
    batch_members: number;
    refused: number;
    malformed: number;
    missing_replies: number;
    malformed_batches: number;
    extra_replies: number;
    unused: number;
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
    function dispatch(size: number) {
        check();
        totals.dispatches++;
        totals.members += size;
        totals.missing_replies += size;
    }
    const batch = core.batch;
    return {
        run(request) {
            dispatch(1);
            const text = core.run(request);
            observeReply(totals, text);
            return text;
        },
        ...(batch && { batch(requests: string[]) {
            const size = requests.length;
            dispatch(size);
            totals.batch_members += size;
            const result = batch.call(core, requests);
            const answers = result?.answers;
            if (!Array.isArray(answers)) {
                totals.malformed_batches++;
                return result;
            }
            let valid = answers.length === size;
            let delivered = 0;
            for (let i = 0; i < size; i++) {
                const text = answers[i];
                observeReply(totals, text);
                if (text !== undefined && text !== null) delivered++;
                if (typeof text !== "string") valid = false;
            }
            if (!valid) {
                totals.malformed_batches++;
                totals.extra_replies += Math.max(0, answers.length - size);
                // Array.every in the legacy reader skips holes. Such a table
                // can still be consumed, so defer unused accounting to end().
                if (answers.length !== size || !answers.every(text => typeof text === "string")) {
                    totals.unused += delivered;
                }
            }
            return result;
        } }),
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
    return { dispatches: 0, members: 0, batch_members: 0, refused: 0,
        malformed: 0, missing_replies: 0, malformed_batches: 0, extra_replies: 0, unused: 0 };
}
