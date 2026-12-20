import { expect, test } from "vitest";
import { routeSearch, type Planner, type Prepared, type Decision } from "./routing";
import type { Work } from "./lifetime";

const work = (steps: number, unknown = false): Work =>
    ({ steps, unknown, calls: 1, members: 2, credits: 3, hits: 1 });
const ready = {
    kind: "ready" as const, request: "revision-1/run-1", stage: "find",
    facts: { arms: 3 }, capabilities: ["batch"], binding: "native",
    controls: ["enable"], verification: "full", preparation: work(2),
};
type Input = typeof ready;
type Result = { proof: string; recommendation: string; bytes: string };
type Adapter = Planner<Input, string, Result>;
const result = { proof: "full", recommendation: "slot-2", bytes: "plain" };
const task = { slot: "slot-2", payload: "verify" };
const more = { kind: "dispatch" as const, tasks: [task] };
const exhausted = { kind: "exhausted" as const, diagnostics: ["unstable", "missing"] };
const failed = { kind: "failed" as const, reason: "unstable" };
const verified = { kind: "verified" as const, evidence: result };

function fixture(budget = 2) {
    const events: string[] = [];
    const planner = (name: string): Adapter => ({
        id: name, version: "1", model: "order/1", preferences: { first: name }, budget,
        unsupported(input) {
            if (name === "ordinary") return null;
            if (input.facts.arms !== 3) return "arms";
            if (input.stage !== "find") return "stage";
            if (!input.capabilities.includes("batch")) return "batch";
            if (input.binding !== "native") return "binding";
            if (!input.controls.includes("enable")) return "controls";
            return input.verification === "full" ? null : "coverage";
        },
        open(input, owner) {
            events.push("open " + name);
            expect(owner.model).toBe("order/1");
            expect(owner.preferences).toEqual({ first: name });
            expect(input).not.toHaveProperty("winner");
            let trials = 0;
            return (reply, remaining): Decision<string, Result> => {
                if (!reply) return more;
                trials++;
                if (reply.outcome.kind === "verified") {
                    return { kind: "success", source: reply.task, result: reply.outcome.evidence, trials };
                }
                return remaining ? more : exhausted;
            };
        },
    });
    function start(input: Prepared<Input> = ready, preferred?: Adapter, bypass = false) {
        return routeSearch<Input, string, Result>(input, {
            ordinary: planner("ordinary"), preferred, bypass,
            retire(owner) { events.push("close " + owner.planner); },
        });
    }
    return { start, events, synthetic: planner("synthetic") };
}

test.each(["invalid", "impossible", "check"] as const)("preparation stops at %s", kind => {
    const { start, events, synthetic } = fixture();
    const run = start({ kind, reason: "first finding", preparation: work(7) }, synthetic);
    expect(run.result).toEqual({ kind, reason: "first finding" });
    expect(run.work).toEqual(work(7));
    expect(events).toEqual([]);
});

test.each([
    [{ facts: { arms: 2 } }, "arms"], [{ stage: "improve" }, "stage"],
    [{ capabilities: [] }, "batch"], [{ binding: "other" }, "binding"],
    [{ controls: [] }, "controls"], [{ verification: "unknown" }, "coverage"],
] as const)("unsupported %s goes directly to ordinary", (change, reason) => {
    const { start, synthetic, events } = fixture();
    const run = start({ ...ready, ...change } as Input, synthetic);
    expect(run.unsupported).toEqual([{ planner: "synthetic", reason }]);
    expect(events).toEqual(["open ordinary"]);
    run.cancel("cancel");
});

test("no supported route preserves both reasons", () => {
    const { synthetic, events } = fixture();
    const run = routeSearch<Input, string, Result>(ready, {
        preferred: { ...synthetic, unsupported: () => "offline" }, ordinary: { ...synthetic, id: "ordinary", unsupported: () => "offline" },
        retire() {},
    });
    expect(run.result).toEqual({ kind: "unsupported", reasons: run.unsupported });
    expect(run.unsupported.map(x => x.reason)).toEqual(["offline", "offline"]);
    expect(events).toEqual([]);
});

test("ordinary default and bypass have identical results and work", () => {
    const { start, synthetic, events } = fixture();
    const a = start();
    a.complete(a.pending[0], verified, work(5));
    const b = start({ ...ready, request: "other" }, synthetic, true);
    b.complete(b.pending[0], verified, work(5));
    expect(a.result).toMatchObject({ kind: "success", result, trials: 1 });
    expect(b.result).toMatchObject({ kind: "success", result, trials: 1 });
    expect(b.work).toEqual(a.work);
    expect(events).toEqual(["open ordinary", "close ordinary", "open ordinary", "close ordinary"]);
});

test("direct success needs no ordinary winner and opens no second search", () => {
    const { start, synthetic, events } = fixture();
    const run = start(ready, synthetic);
    const first = run.pending[0];
    expect(run.complete(first, verified, work(4))).toBe(true);
    expect(run.complete(first, verified, work(4))).toBe(false);
    expect(run.result).toMatchObject({ kind: "success", result, trials: 1 });
    expect(events).toEqual(["open synthetic", "close synthetic"]);
    expect(run.work.steps).toBe(6);
});

const bound = { kind: "bound" as const, bound: "5 fills", assumptions: ["full hands"], arms: ["A"] };
const incomplete = { kind: "incomplete" as const, reason: "missing start" };
test.each([bound, incomplete, failed])("retain $kind and retry within budget", outcome => {
    const { start, synthetic } = fixture();
    const run = start(ready, synthetic);
    const first = run.pending[0];
    run.complete(first, outcome, work(3));
    expect(run.receipts[0].outcome).toEqual(outcome);
    expect(run.result).toBeUndefined();
    const retry = run.pending[0];
    expect(retry.slot).toBe(first.slot);
    expect(retry.id).not.toBe(first.id);
    expect(run.complete(first, verified, work(8))).toBe(false);
    run.complete(retry, verified, work(1));
    expect(run.result).toMatchObject({ kind: "success", result, trials: 2 });
});

test("retire before one fresh fallback, retain ordinary diagnostics and charge once", () => {
    const { start, synthetic, events } = fixture(1);
    const run = start(ready, synthetic);
    const first = run.pending[0];
    run.complete(first, incomplete, work(3, true));
    const second = run.pending[0];
    expect(second.attempt).not.toEqual(first.attempt);
    expect(run.complete(first, verified, work(999))).toBe(false);
    run.complete(second, failed, work(5));
    expect(events).toEqual(["open synthetic", "close synthetic", "open ordinary", "close ordinary"]);
    expect(run.result).toEqual(exhausted);
    expect(run.attempts.map(a => a.work.steps)).toEqual([3, 5]);
    expect(run.work).toEqual({ steps: 10, unknown: true, calls: 3, members: 6, credits: 9, hits: 3 });
});

test.each(["edit", "cancel"] as const)("%s retires pending work and rejects late replies", reason => {
    const { start, synthetic, events } = fixture();
    const run = start(ready, synthetic);
    const first = run.pending[0];
    run.cancel(reason);
    run.cancel(reason);
    expect(run.complete(first, verified, work(50))).toBe(false);
    expect(run.pending).toEqual([]);
    expect(run.result).toEqual({ kind: reason });
    expect(run.work.unknown).toBe(true);
    expect(events).toEqual(["open synthetic", "close synthetic"]);
});

test.each(["crash", "inconsistent"] as const)("preserve %s without fallback", kind => {
    const { start, synthetic, events } = fixture();
    const run = start(ready, synthetic);
    const error = Error("lost");
    run.complete(run.pending[0], { kind, error }, work(4, true));
    expect(run.result).toEqual({ kind, error });
    expect(run.work).toEqual({ steps: 6, unknown: true, calls: 2, members: 4, credits: 6, hits: 2 });
    expect(events).toEqual(["open synthetic", "close synthetic"]);
});

test("No clock is terminal and distinct from exhaustion", () => {
    const { start, synthetic, events } = fixture();
    const run = start(ready, { ...synthetic, open(input, owner) {
        synthetic.open(input, owner);
        return () => ({ kind: "no-clock", diagnostics: ["none"] });
    } });
    expect(run.result).toEqual({ kind: "no-clock", diagnostics: ["none"] });
    expect(events).toEqual(["open synthetic", "close synthetic"]);
});

test("dispatch cannot overdraw a budget", () => {
    const { start, synthetic } = fixture(1);
    const run = start(ready, { ...synthetic, open: () => () => more });
    run.complete(run.pending[0], failed, work(1));
    expect(run.pending).toEqual([]);
    expect(run.result?.kind).toBe("inconsistent");
});

test("both orders and cancellation leave independent state, proof, output and work", () => {
    const { start, synthetic } = fixture();
    let serial = 0;
    function play(adapter?: Adapter) {
        const run = start({ ...ready, request: String(++serial) }, adapter);
        run.complete(run.pending[0], failed, work(1));
        const name = adapter?.id ?? "ordinary";
        const evidence = { proof: name + "-full", recommendation: name + "-2", bytes: name + "-plain" };
        run.complete(run.pending[0], { kind: "verified", evidence }, work(adapter ? 5 : 7));
        expect(run.result).toMatchObject({ result: evidence, trials: 2 });
        return [run.result?.kind === "success" && run.result.result, run.work, run.attempts[0].receipts.map(r => r.outcome)];
    }
    const ordinary = play();
    const alternate = play(synthetic);
    expect(play(synthetic)).toEqual(alternate);
    expect(play()).toEqual(ordinary);
    const cancelled = start(ready, synthetic);
    const stale = cancelled.pending[0];
    cancelled.cancel("edit");
    const fresh = start({ ...ready, request: "revision-2" }, synthetic);
    expect(fresh.complete(stale, verified, work(20))).toBe(false);
    fresh.cancel("cancel");
    expect(play()).toEqual(ordinary);
    expect(play(synthetic)).toEqual(alternate);
});

test("a thrown advance preserves accepted work and releases ownership", () => {
    const { start, synthetic, events } = fixture();
    const error = Error("advance");
    const run = start(ready, { ...synthetic, open: () => reply => {
        if (reply) throw error;
        return more;
    } });
    run.complete(run.pending[0], failed, work(4));
    expect(run.result).toEqual({ kind: "crash", error });
    expect(run.work.steps).toBe(6);
    expect(events).toEqual(["close synthetic"]);
});

test("accept out-of-order slots once and keep partial work for a lost sibling", () => {
    const { start, synthetic } = fixture();
    const run = start(ready, { ...synthetic, open: () => reply => reply
        ? { kind: "wait" }
        : { kind: "dispatch", tasks: [task, { ...task, slot: "other" }] } });
    const [first, second] = run.pending;
    expect(run.complete({ ...second, slot: first.slot }, verified, work(100))).toBe(false);
    expect(run.complete(second, failed, work(4))).toBe(true);
    expect(run.complete(second, verified, work(100))).toBe(false);
    expect(run.pending).toEqual([first]);
    run.cancel("edit");
    expect(run.work.steps).toBe(6);
    expect(run.work.unknown).toBe(true);
});

test("no ordinary support after exhaustion preserves the attempted diagnostics", () => {
    const { synthetic } = fixture(1);
    const run = routeSearch<Input, string, Result>(ready, {
        preferred: synthetic, ordinary: { ...synthetic, id: "ordinary", unsupported: () => "offline" },
        retire() {},
    });
    run.complete(run.pending[0], failed, work(4));
    expect(run.result).toEqual(exhausted);
    expect(run.unsupported).toEqual([{ planner: "ordinary", reason: "offline" }]);
});

test("do not turn a missing trial into success", () => {
    const { start, synthetic } = fixture();
    const run = start(ready, { ...synthetic, open: () => reply => reply
        ? { kind: "success", source: reply.task, result, trials: 1 } : more });
    run.complete(run.pending[0], incomplete, work(1));
    expect(run.result?.kind).toBe("inconsistent");
});

test("retirement charges unused members once and releases the previous owner before fallback", () => {
    const { synthetic } = fixture(1);
    const closed: number[] = [];
    const run = routeSearch<Input, string, Result>(ready, {
        preferred: synthetic, ordinary: { ...synthetic, id: "ordinary" },
        retire(owner) { closed.push(owner.attempt); return work(owner.attempt); },
    });
    run.complete(run.pending[0], failed, work(3));
    expect(closed).toEqual([1]);
    run.complete(run.pending[0], verified, work(5));
    expect(closed).toEqual([1, 2]);
    expect(run.work.steps).toBe(13);
    expect(run.attempts.map(a => a.work.steps)).toEqual([4, 7]);
    expect(run.result?.kind).toBe("success");
});

test("failure to release an exhausted attempt blocks fallback", () => {
    const { synthetic } = fixture(1);
    const error = Error("release");
    const run = routeSearch<Input, string, Result>(ready, {
        preferred: synthetic, ordinary: { ...synthetic, id: "ordinary" },
        retire() { throw error; },
    });
    run.complete(run.pending[0], failed, work(3));
    expect(run.result).toEqual({ kind: "cleanup-failed", error });
    expect(run.attempts).toHaveLength(1);
    expect(run.work).toMatchObject({ steps: 5, unknown: true });
});

test.each([true, false])("ordinary support is mandatory even with bypass=%s", bypass => {
    const { synthetic, events } = fixture();
    const run = routeSearch<Input, string, Result>(ready, {
        bypass, preferred: bypass ? synthetic : undefined,
        ordinary: { ...synthetic, id: "ordinary", unsupported: () => "binding" },
        retire() { events.push("retired"); },
    });
    expect(run.result).toEqual({ kind: "unsupported", reasons: [{ planner: "ordinary", reason: "binding" }] });
    expect(run.attempts).toEqual([]);
    expect(events).toEqual([]);
});

test.each<[boolean, boolean]>([
    [true, true], [true, false], [false, true], [false, false],
])("preferred and ordinary reject before open %s, %s", (first, second) => {
    const { synthetic, events } = fixture();
    function reject(id: string, before: boolean): Adapter {
        return {
            ...synthetic, id,
            unsupported: () => before ? id + " refused" : null,
            open() {
                events.push("open " + id);
                return () => ({ kind: "unsupported", reason: id + " refused" });
            },
        };
    }
    const run = routeSearch<Input, string, Result>(ready, {
        preferred: reject("synthetic", first), ordinary: reject("ordinary", second),
        retire(owner) { events.push("close " + owner.planner); },
    });
    const reasons = [{ planner: "synthetic", reason: "synthetic refused" },
        { planner: "ordinary", reason: "ordinary refused" }];
    expect(run.result).toEqual({ kind: "unsupported", reasons });
    expect(run.unsupported).toEqual(reasons);
    expect(events).toEqual([
        ...first ? [] : ["open synthetic", "close synthetic"],
        ...second ? [] : ["open ordinary", "close ordinary"],
    ]);
});

test.each([-1, 0.5, Infinity, NaN])("invalid budget %s never creates an owner", budget => {
    const { start, synthetic, events } = fixture(budget);
    const run = start(ready, synthetic);
    expect(run.result?.kind).toBe("inconsistent");
    expect(run.owner).toBeUndefined();
    expect(run.attempts).toEqual([]);
    expect(events).toEqual([]);
});

const invalid_decisions: Decision<string, Result>[] = [
    { kind: "dispatch", tasks: [] },
    { kind: "dispatch", tasks: [task, task] },
    { kind: "dispatch", tasks: [{ ...task, slot: " " }] },
    { kind: "dispatch", tasks: [{ ...task, slot: null as unknown as string }] },
    { kind: "wait" },
];
test.each(invalid_decisions)("invalid decision %j retires once", decision => {
    const { start, synthetic, events } = fixture();
    const run = start(ready, { ...synthetic, open: () => () => decision });
    expect(run.result?.kind).toBe("inconsistent");
    expect(run.pending).toEqual([]);
    expect(events).toEqual(["close synthetic"]);
});

test.each(["success", "cancel"])("running sibling on %s has unknown cost and cannot publish", kind => {
    const { synthetic } = fixture();
    const abandoned: string[] = [];
    const run = routeSearch<Input, string, Result>(ready, {
        ordinary: { ...synthetic, open: () => reply => reply
            ? { kind: "success", source: reply.task, result }
            : { kind: "dispatch", tasks: [task, { ...task, slot: "other" }] } },
        retire(owner, pending) { abandoned.push(...pending.map(t => t.slot)); },
    });
    const [first, other] = run.pending;
    if (kind === "cancel") run.cancel("cancel");
    else run.complete(first, verified, work(7));
    expect(abandoned).toEqual(kind === "cancel" ? [task.slot, "other"] : ["other"]);
    expect(run.complete(other, verified, work(100))).toBe(false);
    expect(run.result?.kind).toBe(kind);
    expect(run.work).toMatchObject({ steps: kind === "cancel" ? 2 : 9, unknown: true });
});

test.each(["steps", "calls", "members", "credits", "hits"])("invalid %s cannot corrupt accounting", key => {
    const { start, synthetic } = fixture();
    const run = start(ready, synthetic);
    run.complete(run.pending[0], verified, { ...work(5), [key]: -1 });
    expect(run.result?.kind).toBe("inconsistent");
    expect(run.work).toEqual({ steps: 7, calls: 2, members: 4, credits: 6, hits: 2,
        [key]: work(2)[key as keyof Work], unknown: true });
});

test("invalid preparation and settlement retain known counters", () => {
    const { start, synthetic, events } = fixture();
    const bad = start({ ...ready, preparation: work(NaN) });
    expect(bad.result?.kind).toBe("inconsistent");
    expect(bad.work).toMatchObject({ steps: 0, unknown: true, calls: 1 });
    expect(events).toEqual([]);
    const run = routeSearch<Input, string, Result>(ready, {
        ordinary: synthetic, retire: () => work(Infinity),
    });
    run.complete(run.pending[0], verified, work(5));
    expect(run.result?.kind).toBe("inconsistent");
    expect(run.work).toMatchObject({ steps: 7, unknown: true, calls: 3 });
});

test("retain primary error separately from cleanup failure", () => {
    const { synthetic } = fixture();
    const error = Error("execution");
    const cleanup_error = Error("release");
    const run = routeSearch<Input, string, Result>(ready, {
        ordinary: synthetic, retire() { throw cleanup_error; },
    });
    run.complete(run.pending[0], { kind: "crash", error }, work(5));
    expect(run.result).toEqual({ kind: "crash", error });
    expect(run.attempts[0].cleanup_error).toBe(cleanup_error);
    expect(run.work).toMatchObject({ steps: 7, unknown: true });
});

test.each(["ticket", "evidence"])("reject foreign %s despite matching slot and verified status", field => {
    const { start, synthetic } = fixture();
    const foreign = start();
    const ticket = foreign.pending[0];
    foreign.complete(ticket, verified, work(3));
    const run = start({ ...ready, request: "fresh" }, { ...synthetic, open: () => reply => reply
        ? { kind: "success", source: field === "ticket" ? ticket : reply.task, result }
        : more });
    run.complete(run.pending[0], { kind: "verified", evidence: field === "ticket" ? result : { ...result } }, work(2));
    expect(run.result?.kind).toBe("inconsistent");
});

test.each([null, undefined, false, 1])("invalid work %j leaves a receipt and prevents publication", raw => {
    const { start, synthetic, events } = fixture();
    const invalid = raw as unknown as Work;
    const stopped = start({ ...ready, preparation: invalid }, synthetic);
    expect(stopped.result?.kind).toBe("inconsistent");
    expect(stopped.work.unknown).toBe(true);
    expect(events).toEqual([]);
    const run = start(ready, synthetic);
    const ticket = run.pending[0];
    expect(run.complete(ticket, verified, invalid)).toBe(true);
    expect(run.result?.kind).toBe("inconsistent");
    expect(run.complete(ticket, verified, work(3))).toBe(false);
    expect(run.attempts[0].receipts).toHaveLength(1);
    expect(run.attempts[0].receipts[0].work.unknown).toBe(true);
    expect(run.work).toEqual(work(2, true));
    expect(events).toEqual(["open synthetic", "close synthetic"]);
});

test("a non-boolean unknown field invalidates only the certainty of the counts", () => {
    const { start } = fixture();
    const run = start();
    run.complete(run.pending[0], verified, { ...work(3), unknown: 0 as unknown as boolean });
    expect(run.result?.kind).toBe("inconsistent");
    expect(run.work).toMatchObject({ steps: 5, calls: 2, unknown: true });
});

test("invalid settlement after exhaustion blocks fallback and records the cleanup fault", () => {
    const { synthetic, events } = fixture(1);
    const run = routeSearch<Input, string, Result>(ready, {
        preferred: synthetic, ordinary: { ...synthetic, id: "ordinary" },
        retire: () => ({ ...work(4), credits: -1 }),
    });
    const before = run.attempts;
    run.complete(run.pending[0], failed, work(3));
    expect(before).toEqual([]);
    expect(events).toEqual(["open synthetic"]);
    expect(run.result?.kind).toBe("inconsistent");
    expect(run.attempts[0].outcome.kind).toBe("exhausted");
    expect(run.attempts[0].cleanup_error).toBeInstanceOf(Error);
    expect(run.work).toMatchObject({ steps: 9, credits: 6, unknown: true });
});

test("a subsequent dispatch cannot claim a pending sibling's slot", () => {
    const { start, synthetic } = fixture(3);
    const sibling = { ...task, slot: "sibling" };
    const run = start(ready, { ...synthetic, open: () => reply => ({
        kind: "dispatch", tasks: reply ? [sibling] : [task, sibling],
    }) });
    run.complete(run.pending[0], failed, work(4));
    expect(run.result?.kind).toBe("inconsistent");
    expect(run.attempts[0].abandoned.map(t => t.slot)).toEqual(["sibling"]);
    expect(run.work).toMatchObject({ steps: 6, unknown: true });
});

test("a missing advance function retires the owner without starting fallback", () => {
    const { start, synthetic, events } = fixture();
    const run = start(ready, { ...synthetic, open: () => undefined as never });
    expect(run.result?.kind).toBe("inconsistent");
    expect(events).toEqual(["close synthetic"]);
    expect(run.owner).toBeUndefined();
});

test.each([null, undefined, {}, { kind: "other" }])("an invalid reply %j retains work only for its own ticket", raw => {
    const { start, synthetic, events } = fixture();
    const run = start(ready, synthetic);
    const ticket = run.pending[0];
    expect(run.complete({ ...ticket, slot: "stale" }, raw as never, work(11))).toBe(false);
    expect(run.pending).toEqual([ticket]);
    expect(run.complete(ticket, raw as never, work(3))).toBe(true);
    expect(run.result?.kind).toBe("inconsistent");
    expect(run.work.steps).toBe(5);
    expect(run.attempts[0].receipts[0].outcome.kind).toBe("inconsistent");
    expect(run.complete(ticket, raw as never, work(11))).toBe(false);
    expect(events.filter(event => event.startsWith("close"))).toEqual(["close synthetic"]);
});

test("a failed planner open retires its owner once", () => {
    const { start, synthetic, events } = fixture();
    const error = new Error("opening");
    const run = start(ready, { ...synthetic, open() { throw error; } });
    expect(run.result).toEqual({ kind: "crash", error });
    expect(events).toEqual(["close synthetic"]);
});

test.each([undefined, null])("a verified reply with %j evidence cannot win", raw => {
    const { start } = fixture();
    const run = start();
    run.complete(run.pending[0], { kind: "verified", evidence: raw as unknown as Result }, work(3));
    expect(run.result?.kind).toBe("inconsistent");
});

test("counter overflow retains a safe lower bound and marks uncertainty", () => {
    const { start } = fixture();
    const run = start();
    run.complete(run.pending[0], failed, work(Number.MAX_SAFE_INTEGER));
    expect(run.work).toMatchObject({ steps: Number.MAX_SAFE_INTEGER, calls: 2, unknown: true });
});
