import { expect, it, vi } from "vitest";
import { currentRunBackend, withRunBackend, type CoreCall, type TaskCounts } from "../plan/run-backend";
import { routeSearch } from "./routing";
import { openTaskSession, taskWork as measure } from "./task-session";

const zero = { steps: 0, unknown: false, calls: 0, members: 0, credits: 0, hits: 0 };
const ready = { kind: "ready" as const, stage: "find", request: "r", facts: {}, capabilities: {},
    controls: {}, binding: {}, verification: {}, preparation: zero };
const owner = { request: "r", attempt: 1, planner: "ordinary", stage: "find",
    version: "v", model: "m", preferences: {}, budget: 3 };
const ticket = { request: "r", attempt: 1, id: 1, slot: "primary", payload: null };

function fixture(core: CoreCall, close: () => void = vi.fn()) {
    const session = openTaskSession(owner, {
        run<T>(work: () => T, report?: (counts: TaskCounts) => void) {
            return withRunBackend({ core }, work, report);
        },
        close,
    });
    return { session, close };
}

it("settles the original crash once after restoration and keeps a separate close failure", () => {
    const crash = new Error("dispatch");
    const cleanup = new Error("close");
    const before = currentRunBackend();
    const { session, close } = fixture({ run() { throw crash; } }, vi.fn(() => { throw cleanup; }));
    const route = routeSearch<typeof ready, null, string>(ready, {
        ordinary: {
            id: owner.planner, version: owner.version, model: owner.model, preferences: {}, budget: 3,
            unsupported: () => null,
            open: () => () => ({ kind: "dispatch", tasks: [ticket] }),
        },
        retire() {
            expect(currentRunBackend()).toBe(before);
            session.close();
        },
    });
    const task = route.pending[0];
    const stale = vi.fn(() => ({ kind: "verified" as const, evidence: "stale" }));
    expect(session.executePending(route, { ...task }, stale)).toBeUndefined();
    expect(stale).not.toHaveBeenCalled();
    const reply = session.executePending<null, string>(route, task, () => {
        currentRunBackend()!.core.run("{}");
        return { kind: "verified", evidence: "unexpected" };
    }, () => ({ steps: 9, unknown: true }))!;
    expect(reply.counts?.missing_replies).toBe(1);
    expect(route.complete(task, reply.outcome, reply.work)).toBe(false);
    expect(route.result).toEqual({ kind: "crash", error: crash });
    expect(route.attempts[0].cleanup_error).toBe(cleanup);
    expect(route.work).toEqual({ ...zero, calls: 1, members: 1, steps: 9, unknown: true });
    session.close();
    expect(close).toHaveBeenCalledTimes(1);
});

it("counts a refused request once and keeps failed trials distinct from crashes", () => {
    const { session } = fixture({ run: vi.fn().mockReturnValueOnce('{"ok":true}').mockReturnValueOnce('{"ok":false,"refused":"limit"}') });
    try {
        const reply = session.execute(ticket, () => {
            currentRunBackend()!.core.run("a");
            currentRunBackend()!.core.run("b");
            return { kind: "failed", reason: "limit" };
        }, () => ({ steps: 7, unknown: false }));
        expect(reply.outcome).toEqual({ kind: "failed", reason: "limit" });
        expect(reply.counts?.refused).toBe(1);
        expect(reply.work).toEqual({ ...zero, calls: 2, members: 2, steps: 7 });
        expect(taskWork(reply.counts, { rows: [{ credited_ticks: 5 }, {}], memo_hits: [{ hits: 3 }] }))
            .toEqual({ ...zero, calls: 2, members: 2, credits: 5, hits: 3, unknown: true });
    } finally {
        session.close();
    }
});

it("rejects foreign, repeated and retired tickets before entering the binding", () => {
    const { session } = fixture({ run: vi.fn() });
    const work = vi.fn(() => ({ kind: "incomplete" as const, reason: "partial" }));
    expect(() => session.execute({ ...ticket, request: "old" }, work)).toThrow();
    expect(() => session.execute({ ...ticket, attempt: 2 }, work)).toThrow();
    expect(session.execute(ticket, work).outcome.kind).toBe("incomplete");
    expect(() => session.execute(ticket, work)).toThrow();
    session.close();
    expect(() => session.execute({ ...ticket, id: 2 }, work)).toThrow();
    expect(work).toHaveBeenCalledTimes(1);
});

it("blocks success with missing or corrupt accounting and preserves measured lower bounds", () => {
    const session = openTaskSession(owner, { run: work => work(), close() {} });
    try {
        const reply = session.execute(ticket, () => ({ kind: "verified", evidence: "row" }),
            () => ({ steps: 11, unknown: false }));
        expect(reply.outcome.kind).toBe("inconsistent");
        expect(reply.work).toEqual({ ...zero, steps: 11, unknown: true });
    } finally {
        session.close();
    }
    const { session: other } = fixture({ run: () => "bad" });
    try {
        const reply = other.execute(ticket, () => {
            currentRunBackend()!.core.run("{}");
            return { kind: "verified", evidence: "row" };
        }, () => ({ steps: 2, unknown: false }));
        expect(reply.outcome.kind).toBe("inconsistent");
        expect(reply.work).toEqual({ ...zero, calls: 1, members: 1, steps: 2, unknown: true });
    } finally {
        other.close();
    }
});

it("preserves an engine exception when the physical receipt also fails", () => {
    const crash = new Error("engine");
    const lost = new Error("accounting");
    const { session } = fixture({ run: () => '{"ok":true}' });
    try {
        const reply = session.execute(ticket, () => {
            currentRunBackend()!.core.run("{}");
            throw crash;
        }, () => { throw lost; });
        expect(reply.outcome).toEqual({ kind: "crash", error: crash });
        expect(reply.accounting_errors).toEqual([lost]);
        expect(reply.work).toEqual({ ...zero, calls: 1, members: 1, unknown: true });
    } finally {
        session.close();
    }
});

it("keeps the measured prefix when a simulator panic was caught by the caller", () => {
    const { session } = fixture({ run: () => '{"ok":true}' });
    try {
        const reply = session.execute(ticket, () => {
            currentRunBackend()!.core.run("{}");
            return { kind: "failed", reason: "caught" };
        });
        const ledger = { rows: [], memo_hits: [] };
        const physical = { steps: 11, unknown: false };
        const measured = { ...zero, calls: 1, members: 1, steps: 11 };
        expect(taskWork(reply.counts, ledger, physical)).toEqual(measured);
        expect(taskWork({ ...reply.counts!, panics: 1 }, ledger, physical))
            .toEqual({ ...measured, unknown: true });
    } finally {
        session.close();
    }
});

function taskWork(...args: Parameters<typeof measure>) { return measure(...args).work; }
