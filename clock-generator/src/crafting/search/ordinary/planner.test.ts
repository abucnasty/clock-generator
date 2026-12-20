import { describe, expect, it } from "vitest";
import { advance, continuePass, listing, dispatchInput, open, type Request, type State, type Row, type Ticket } from "./planner";
import type { ClockAlternativeTask } from "../../alternatives-types";
import { openOrdinaryModel } from "../rank";
import type { PreferenceModel } from "../models/ordinary";
import { canCaptureReplay, rebind, smallerStudyForReuse, type Binding } from "./resume";
import { stagesFor, nextPass } from "./stages";

const task = (id: string, flags: Partial<ClockAlternativeTask> = {}): ClockAlternativeTask => ({ id, label: id, only_when_needed: false, ...flags });
const request: Request = {
    run: "r", attempt: 1, pass: 0, stage: "default", model: "ordinary-v1", data: "d",
    original: { entities: [2, 1], setpoint: { copies: 2 } }, effective: {}, options: {},
    tasks: [task("a"), task("b")], cycle: 120, deeper: false, exhaustive: false,
};
const row = (proof: string, qualifies = true): Row => ({
    id: "same", label: "same", origin: "maker", lineage: ["parent"], proof,
    ranking: { meets_target_rate: true, rate_off_target: 0, holds_expected_output: true,
        wake_ups_per_minute: 3, window_count: 1 },
    qualification: { qualifies, labels: [] }, verdict: "stable", assessment: { holds: true },
});
describe("ordinary arrivals", () => {
    it("records the trigger separately from a winning row already in the pool", () => {
        const s = open({ ...request, short: null });
        s.runs[1] = { signature: "earlier", alternatives: [row("winner")] };
        reply(s, ticket(s, "b"), row("arrival", false));
        expect(s.found).toMatchObject({ id: "b", slot: 2, winner: { task: "a", slot: 1, proof: "winner" } });
    });

    it("collects recursive signatures for composition and freezes the search cut at the gate", () => {
        const s = open({ ...request, short: null, tasks: [task("derived", { only_when_needed: true }),
            task("compose", { coordinated_sources: true })] });
        advance(s, { kind: "reply", ticket: ticket(s, "primary"), work: 0, run: {
            signature: "p", alternatives: [row("primary")], also: [{ signature: "shared", alternatives: [row("child")] }] } });
        const derived = ticket(s, "derived");
        expect(dispatchInput(s, derived).confirmation_cut?.stable_signatures).toEqual(["p"]);
        reply(s, derived, row("derived"));
        expect(dispatchInput(s, ticket(s, "compose")).assessed_signatures).toEqual(["p", "shared", "derived"]);
    });
    it.each(["node", "browser"] as const)("dispatches recursive signatures after an unrealized primary on %s", host => {
        const s = open({ ...request, host, short: null, primary_signature: "planned",
            tasks: [task("a"), task("compose", { coordinated_sources: true })] });
        reply(s, ticket(s, "primary"));
        advance(s, { kind: "reply", ticket: ticket(s, "a"), work: 0, run: {
            signature: "actual", alternatives: [row("a")], also: [
                { signature: "child", alternatives: [], also: [{ signature: "actual", alternatives: [] }] },
            ],
        } });
        expect(dispatchInput(s, ticket(s, "compose")).assessed_signatures).toEqual(
            host === "node" ? ["actual", "child", "actual"] : ["planned", "actual", "child"]);
    });

    it("reads earlier signatures at dispatch, preserving the Find parent context", () => {
        const s = open({ ...request, stage: "find", tasks: [task("derived")], primary_signature: "plan" });
        reply(s, ticket(s, "primary"), row("x", false));
        const assessment = dispatchInput(s, ticket(s, "derived"));
        expect(assessment.assessed_signatures).toEqual(["plan", "primary"]);
        expect(assessment.listed_ids).toEqual(["same"]);
        expect(assessment.find_context?.index).toBe(1);
        advance(s, { kind: "reply", ticket: ticket(s, "derived"), work: 1,
            run: { signature: "parent", alternatives: [row("first")] },
            smaller: { signature: "stale", alternatives: [row("second")] } });
        expect(s.found?.winner.proof).toBe("first");
        expect(s.runs[s.smaller]).toBeNull();
    });

    it("preserves the first qualifying arrival across a better completed order", () => {
        const s = open(request);
        reply(s, ticket(s, "b"), row("first"));
        reply(s, ticket(s, "a"), row("winner"));
        reply(s, ticket(s, "primary"));
        reply(s, ticket(s, "short_period"));
        expect(s.found?.winner.proof).toBe("first");
        expect(s.result?.occurrences[s.result.recommendation!].proof).toBe("winner");
    });
});
function ticket(s: State, id: string) {
    const item = s.pending.find(t => t.id === id);
    if (!item) throw Error("not issued " + id);
    return item;
}
function reply(s: State, t: Ticket, clock?: Row) {
    return advance(s, { kind: "reply", ticket: t, work: 2,
        run: clock ? { signature: t.id, alternatives: [clock] } : null });
}
const ids = (s: State) => s.pending.map(t => t.id);

describe("ordinary decisions across hosts", () => {
    it.each(["node", "browser"] as const)("skips a belt fallback for a qualifying uncounted clock on %s", host => {
        const s = open({ ...request, host, short: null, tasks: [
            task("belt", { only_when_needed: true, fallback: true }),
            task("long", { only_when_needed: true, fallback: true, wake_less_fallback: true }),
        ] });
        const winner = row("winner");
        winner.ranking.wake_ups_per_minute = null;
        reply(s, ticket(s, "primary"), winner);
        expect(ids(s)).toEqual(["long"]);
        reply(s, ticket(s, "long"));
        expect(s.result?.recommendation).toBe(0);
    });

    it("reports why a node fallback was skipped after the primary ended Find", () => {
        const s = open({ ...request, host: "node", stage: "find", short: null,
            tasks: [task("belt", { only_when_needed: true, fallback: true })] });
        reply(s, ticket(s, "primary"), row("winner"));
        expect(ids(s)).toEqual([]);
        expect(s.omissions).toContainEqual({ id: "belt", status: "deferred", reason: "fallback" });
        expect(s.batches.at(-1)).toMatchObject({ skipped: [{ id: "belt", status: "deferred", reason: "a clock made so far qualifies for Find" }] });
    });

    it("issues one swing first to the browser without changing the slot used for display", () => {
        const s = open({ ...request, host: "browser", tasks: [task("other"), task("derived"), task("swings-1")] });
        expect(ids(s)).toEqual(["primary", "swings-1", "derived", "other"]);
        expect(ticket(s, "swings-1").slot).toBe(3);
        reply(s, ticket(s, "primary"), row("p"));
        expect(ids(s)[0]).toBe("short_period");
    });

    it("keeps listing slots, ties and distinct evidence under reordered cloned replies", () => {
        function trace(order: string[]) {
            let s = open(request);
            for (const id of order) {
                s = structuredClone(s);
                reply(s, ticket(s, id), id === "primary" ? undefined : row(id, false));
            }
            reply(s, ticket(s, "short_period"));
            expect(s.status).toBe("complete");
            return s.result!;
        }
        const result = trace(["primary", "a", "b"]);
        expect(trace(["b", "primary", "a"])).toEqual(result);
        expect(result.order).toEqual([0, 1]);
        expect(result.recommendation).toBeNull();
        expect(result.display).toBe(0);
        expect(result.occurrences.map(o => [o.slot, o.proof])).toEqual([[1, "a"], [2, "b"]]);
    });

    it("serializes Find in initial order and never stops on preview", () => {
        const s = open({ ...request, stage: "find", initial: ["b", "a"] });
        expect(ids(s)).toEqual(["primary"]);
        reply(s, ticket(s, "primary"));
        expect(ids(s)).toEqual(["b"]);
        advance(s, { kind: "preview", ticket: ticket(s, "b") });
        expect(s.found).toBeUndefined();
        reply(s, ticket(s, "b"), row("b"));
        expect(s.found).toMatchObject({ id: "b", slot: 2, winner: { proof: "b" } });
        expect(ids(s)).toEqual(["short_period"]);
        reply(s, ticket(s, "short_period"));
        expect(s.result?.recommendation).toBe(0);
        expect(stagesFor("find+improve")).toEqual(["find", "improve"]);
        expect(stagesFor("full")).toEqual(["find", "full"]);
    });

    it("holds dependencies until the batch settles and keeps the smaller study before composition", () => {
        const s = open({ ...request, tasks: [task("derived"), task("lower", { deferred_lower_swings: true, only_when_needed: true }),
            task("search", { only_when_needed: true }), task("belt", { only_when_needed: true, fallback: true }),
            task("last", { only_when_needed: true, fallback: true, wake_less_fallback: true }),
            task("compose", { coordinated_sources: true }), task("region", { region_layer: true })],
            exhaustive: true, witness: task("takt-witness") });
        advance(s, { kind: "reply", ticket: ticket(s, "derived"), run: null, work: 3,
            smaller: { signature: "child", alternatives: [row("smaller")] } });
        expect(ids(s)).not.toContain("lower");
        expect(ids(s)).toEqual(["primary"]);
        for (const id of ["primary", "lower", "search", "belt", "last", "compose"]) {
            reply(s, ticket(s, id));
        }
        advance(s, { kind: "region", ticket: ticket(s, "region"), applicable: true });
        reply(s, ticket(s, "region"));
        reply(s, ticket(s, "takt-witness"));
        expect(s.result?.occurrences[0]).toMatchObject({ slot: 5 + 1, task: "time_study_smaller" });
        expect(s.work).toBe(19);
    });

    it("rejects stale, duplicate and retired tickets, preserving unknown work", () => {
        const s = open(request);
        const a = ticket(s, "a");
        for (const change of [{ run: "old" }, { pass: 9 }, { attempt: 3 }, { slot: 2 }, { stage: "full" as const }]) {
            expect(reply(s, { ...a, ...change })).toBe(false);
        }
        advance(s, { kind: "retry", ticket: a, reason: "redo", work: null });
        expect(reply(s, a)).toBe(false);
        const retry = ticket(s, "a");
        expect(retry.try).toBe(2);
        expect(reply(s, retry)).toBe(true);
        expect(reply(s, retry)).toBe(false);
        expect(s.status).toBe("running");
        advance(s, { kind: "crash", ticket: ticket(s, "b"), reason: "lost", work: null });
        expect(s.status).toBe("failed");
        expect(s.unknown).toBe(true);
        expect(s.work).toBe(2);
        expect(s.result).toBeUndefined();
        const edited = open(request);
        advance(edited, { kind: "cancel" });
        expect(reply(edited, a)).toBe(false);
    });

    it("keeps preparation terminal and captures the input by value", () => {
        const original = { entities: [1, 2] };
        const s = open({ ...request, original, stop: "check" });
        original.entities.reverse();
        expect(s.request.original).toEqual({ entities: [1, 2] });
        expect(ids(s)).toEqual([]);
        expect(open({ ...request, stop: "refusal" }).status).toBe("refusal");
    });

    it("retries the lowest observed higher wait then falls back to unrestricted", () => {
        const limit = { wait: 7, swing_ticks: 10, through_count: 1,
            placement: { belt: 1, tiles: 2, sender: "a", receiver: "b", copy: 1, upstream_copy: 2 } };
        const first = nextPass({ limit, wait: 0 }, [{ ...row("a"), judged_output_wait: 4 }], [], [3, 1]);
        expect(first.next).toBe(4);
        expect(nextPass({ limit, wait: 4 }, [], first.seen, []).next).toBe(7);
        expect(nextPass({ limit, wait: 7 }, [], first.seen, []).next).toBeNull();
        expect(nextPass({ limit, wait: 7 }, [{ ...row("a"), judged_output_wait: 4 }], [], [3, 1, 3])
            .report?.skipped).toEqual([1, 3]);
    });

    it("checks the complete task even when no clock was made", () => {
        const old: Binding = { run: "old", attempt: 1, stage: "find", slot: 1, task: task("a"), pass: 0,
            config: { entities: [1, 2], copies: 2 }, data: "v", engine: "e", model: "ordinary",
            plan: "112", wait: 4, listing: "listed", signatures: ["a", "b"], rows: [] };
        const now: Binding = { ...old, stage: "improve", run: "new", config: { copies: 2, entities: [1, 2] } };
        expect(rebind(old, now)).toEqual(now);
        for (const diff of [{ config: { entities: [2, 1], copies: 2 } }, { data: "next" }, { engine: "new" },
            { plan: "12" }, { model: "x" }, { signatures: ["b", "a"] }, { cut: true }, { slot: 2 },
            { wait: null }, { listing: "different" }, { observed: true }, { task: task("a", { fallback: true }) },
            { task: task("a", { wake_less_fallback: true }) }]) {
            expect(rebind(old, { ...now, ...diff })).toBeUndefined();
        }
        const plain = { controls: "c", plan: "p", origin: "o", lineage: ["1"], ordinal: 0,
            required: false, priceable: false, proof: null };
        const proved = { ...plain, ordinal: 1, required: true, proof: "ledger" };
        const saved = { ...old, rows: [plain, proved] };
        const target = { ...now, rows: [plain, proved] };
        expect(rebind(saved, target)).toEqual(target);
        for (const change of [{ proof: null }, { proof: "wrong" }, { priceable: true }, { controls: "x" }, { plan: "12" },
            { ordinal: 3 }, { lineage: ["other"] }]) {
            expect(rebind(saved, { ...target, rows: [plain, { ...proved, ...change }] })).toBeUndefined();
        }
        expect(rebind(saved, now)).toBeUndefined();
        const missing = { ...proved, proof: null };
        expect(rebind({ ...old, rows: [missing] }, { ...now, rows: [missing] })).toBeUndefined();
    });
    it("skips unneeded work and keeps a confirmed Find independent of later preferences", () => {
        const s = open({ ...request, tasks: [
            task("lower", { only_when_needed: true, deferred_lower_swings: true }),
            task("extra", { only_when_needed: true }), task("belt", { only_when_needed: true, fallback: true }),
            task("last", { only_when_needed: true, fallback: true, wake_less_fallback: true }),
        ], witness: task("takt-witness") });
        reply(s, ticket(s, "primary"), row("original"));
        reply(s, ticket(s, "short_period"));
        expect(s.batches.find(b => b.group === "lower")?.skipped).toMatchObject([
            { id: "lower", status: "attempted", made: false, reason: null },
        ]);
        expect(s.omissions[0]).toEqual({ id: "lower", reason: "lower", status: "attempted" });
        expect(s.omissions.map(t => t.id)).toEqual(["lower", "extra", "belt", "last", "takt-witness", "tighten-selected"]);
        expect(s.found?.winner.proof).toBe("original");
        expect(s.result?.recommendation).toBe(0);
    });

    it("does not repeat a short attempt or consume a late reply in the next pass", () => {
        const s = open({ ...request, tasks: [], short: null, output: { wait: 0,
            limit: { wait: 2, swing_ticks: 7, through_count: 1,
                placement: { belt: 1, tiles: 2, sender: "a", receiver: "b", copy: 1, upstream_copy: 2 } } } });
        const old = ticket(s, "primary");
        reply(s, old);
        expect(s.status).toBe("next-pass");
        expect(s.output?.next).toBe(2);
        expect(s.result).toBeUndefined();
        expect(reply(s, old)).toBe(false);
    });
});

describe("pass identity and terminal decisions", () => {
    const limit = { wait: 2, swing_ticks: 7, through_count: 1,
        placement: { belt: 1, tiles: 2, sender: "a", receiver: "b", copy: 1, upstream_copy: 2 } };
    const plan = { tasks: [task("derived")], cycle: 12 };
    const allowance = { decided: true, tried: ["a"] };

    it("retains the short occurrence through witness and unrestricted fallback", () => {
        const s = open({ ...request, ...plan, output: { wait: 0, limit }, skipped: [1],
            witness: task("takt-witness") });
        const old = ticket(s, "derived");
        advance(s, { kind: "reply", ticket: old, work: 4, allowance, run: null });
        reply(s, ticket(s, "primary"), { ...row("p"), assessment: { holds: false } });
        reply(s, ticket(s, "short_period"), { ...row("short"), id: "short_period" });
        const short = listing(s).occurrences[1];
        expect(short).toMatchObject({ slot: -1, pass: 0, task: "short_period" });
        reply(s, ticket(s, "takt-witness"));
        expect(listing(s).occurrences[1]).toEqual(short);
        expect(() => continuePass(s, plan)).toThrow();
        const next = continuePass(s, { ...plan, witness: undefined, output: { wait: 2, limit }, skipped: [3] });
        expect(next.request.skipped).toEqual([1, 3]);
        expect(next.request.seen).toEqual([2]);
        expect(dispatchInput(next, ticket(next, "derived")).smaller_time_study_allowance).toEqual(allowance);
        expect(reply(next, old)).toBe(false);
        reply(next, ticket(next, "primary"));
        reply(next, ticket(next, "derived"));
        const cancelled = structuredClone(next);
        expect(advance(cancelled, { kind: "cancel" })).toBe(true);
        expect(() => continuePass(cancelled, plan)).toThrow();
        const last = continuePass(next, { tasks: [], cycle: 12 });
        reply(last, ticket(last, "primary"));
        expect(last.output?.report?.wait).toBeNull();
        expect(last.result?.occurrences).toEqual([short]);
        expect(last.result?.preferred).toBeNull();
        expect(last.work).toBe(16);
    });

    it("keeps ordinary nested work without Find context, smaller, region or witness", () => {
        const s = open({ ...request, nested: true, stage: "find", witness: task("takt-witness"),
            tasks: [task("region", { region_layer: true }), task("derived"), task("other")] });
        expect(s.names).toEqual(["primary", "derived", "other", "time_study_smaller", "region"]);
        reply(s, ticket(s, "primary"), row("p"));
        expect(dispatchInput(s, ticket(s, "derived")).find_context).toBeUndefined();
        advance(s, { kind: "reply", ticket: ticket(s, "derived"), work: 0, run: null, allowance,
            smaller: { signature: "x", alternatives: [row("x")] } });
        reply(s, ticket(s, "other"));
        expect(s.status).toBe("complete");
        expect(s.found).toBeUndefined();
        expect(s.allowance).toBeUndefined();
        expect(s.result?.alternatives).toHaveLength(1);
    });

    it("separates proof offset from child identity and prefers a qualified wait in table order", () => {
        const s = open({ ...request, tasks: [], short: null });
        const parent = { ...row("p", false), outputSwingQualified: false };
        const child = { ...row("c", false), outputSwingQualified: true };
        s.runs[0] = { signature: "a", alternatives: [parent], also: [{ signature: "b", alternatives: [child] }] };
        const first = listing(s);
        expect(first).toMatchObject({ preferred: 1, display: 0, recommendation: null });
        s.runs[0].merged_windows = { 0: parent };
        const second = listing(s);
        expect(first.occurrences[1].offset).toBe(1);
        expect(second.occurrences[1]).toEqual({ ...first.occurrences[1], offset: 2 });
        expect(second.occurrences[0].lineage).not.toEqual(first.occurrences[0].lineage);
    });

    it("keeps the exact selected duplicate when tightening and skips Improve", () => {
        const input = { period: 10, as_built_holds: true, wake_ups: 4 } as NonNullable<Row["tightenInput"]>;
        for (const stage of ["optimize", "improve"] as const) {
            const s = open({ ...request, stage, tasks: [], short: null });
            const slow = row("slow");
            const fast = { ...row("fast"), ranking: { ...slow.ranking, wake_ups_per_minute: 1 }, tightenInput: input };
            advance(s, { kind: "reply", ticket: ticket(s, "primary"), work: 1,
                run: { signature: "p", alternatives: [slow, fast] } });
            if (stage === "optimize") reply(s, ticket(s, "tighten-selected"), row("tight"));
            expect(s.result?.occurrences.map(o => o.proof)).toEqual(["slow", stage === "optimize" ? "tight" : "fast"]);
        }
    });

    it("resolves applicability even after Find and distinguishes host witness omissions", () => {
        for (const host of ["node", "browser"] as const) {
            const s = open({ ...request, host, stage: "find", short: null, tasks: [task("region", { region_layer: true })] });
            reply(s, ticket(s, "primary"), { ...row("p"), assessment: { holds: false } });
            const t = ticket(s, "region");
            expect(reply(s, t)).toBe(false);
            advance(s, { kind: "region", ticket: t, applicable: host === "browser" });
            expect(s.omissions.slice(0, 2).map(o => o.status)).toEqual(host === "browser"
                ? ["deferred", "deferred"] : ["inapplicable", "inapplicable"]);
        }
    });

    it("rejects invalid work and preserves retry order and receipt kinds", () => {
        const s = open(request);
        const a = ticket(s, "a");
        for (const work of [-1, NaN, Infinity, 1.2, Number.MAX_SAFE_INTEGER + 1]) {
            expect(advance(s, { kind: "reply", ticket: a, run: null, work })).toBe(false);
        }
        advance(s, { kind: "retry", ticket: a, reason: "cut", work: 0 });
        expect(ids(s)).toEqual(["primary", "a", "b"]);
        advance(s, { kind: "crash", ticket: ticket(s, "a"), reason: "lost", work: null });
        expect(s.receipts.map(r => r.kind)).toEqual(["retry", "crash"]);
        expect(reply(s, a)).toBe(false);
    });
});

describe("host transitions", () => {
    const limit = { wait: 2, swing_ticks: 7, through_count: 1,
        placement: { belt: 1, tiles: 2, sender: "a", receiver: "b", copy: 1, upstream_copy: 2 } };
    const base = { ...request, tasks: [], short: null };
    const input = { period: 10, as_built_holds: true, wake_ups: 4 } as NonNullable<Row["tightenInput"]>;
    const candidate = { ...row("p"), tightenInput: input, judged_output_wait: 2 };

    it("maps browser deep default to Improve while Node deep stages tighten", () => {
        const browser = open({ ...base, host: "browser", deeper: true });
        expect(ticket(browser, "primary").stage).toBe("improve");
        reply(browser, ticket(browser, "primary"), candidate);
        expect(browser.status).toBe("complete");
        for (const stage of ["default", "full", "optimize"] as const) {
            const node = open({ ...base, host: "node", stage, deeper: true });
            reply(node, ticket(node, "primary"), candidate);
            expect(ids(node)).toEqual(["tighten-selected"]);
        }
    });

    it("preserves explicit browser stages on a deep request", () => {
        for (const stage of ["find", "improve", "full", "optimize"] as const) {
            const s = open({ ...base, stage, host: "browser", deeper: true });
            expect(ticket(s, "primary").stage).toBe(stage);
        }
    });

    it("checks browser waits before tightening and Node waits after replacement", () => {
        const args = { ...base, output: { limit, wait: 0 } };
        const browser = open({ ...args, host: "browser" });
        reply(browser, ticket(browser, "primary"), candidate);
        expect(browser.status).toBe("next-pass");
        expect(browser.output?.next).toBe(2);
        const node = open({ ...args, host: "node" });
        reply(node, ticket(node, "primary"), candidate);
        reply(node, ticket(node, "tighten-selected"), { ...row("replacement"), judged_output_wait: 0 });
        expect(node.status).toBe("complete");
        expect(node.output?.report?.wait).toBe(0);
    });

    it("uses the numeric wait before a cheaper raw table winner", () => {
        const s = open({ ...base, host: "browser", output: { limit, wait: 2 } });
        const cheap = { ...row("cheap", false), judged_output_wait: 3, outputSwingQualified: true };
        const fits = { ...row("fits", false), judged_output_wait: 2, outputSwingQualified: false,
            ranking: { ...cheap.ranking, wake_ups_per_minute: 5 } };
        advance(s, { kind: "reply", ticket: ticket(s, "primary"), work: 1,
            run: { signature: "p", alternatives: [cheap, fits] } });
        expect(s.result).toMatchObject({ table_order: [0, 1], preferred: 1, display: 1, recommendation: null });
    });

    it("reevaluates witness after a holding pass and respects explicit withdrawal", () => {
        const s = open({ ...base, output: { limit, wait: 0 }, witness: task("takt-witness") });
        reply(s, ticket(s, "primary"), row("held"));
        const plan = { tasks: [], cycle: 10, output: { limit, wait: 2 } };
        const removed = continuePass(structuredClone(s), { ...plan, witness: undefined });
        reply(removed, ticket(removed, "primary"));
        expect(removed.status).toBe("next-pass");
        const next = continuePass(s, plan);
        expect(() => continuePass(s, plan)).toThrow();
        reply(next, ticket(next, "primary"));
        expect(ids(next)).toEqual(["takt-witness"]);
        reply(next, ticket(next, "takt-witness"), { ...row("w"), judged_output_wait: 2 });
        expect(next.status).toBe("complete");
    });

    it("redoes a cut once at the original queue position without its incumbent", () => {
        const s = open({ ...base, tasks: [task("derived", { only_when_needed: true }),
            task("shifted-swings", { only_when_needed: true })] });
        reply(s, ticket(s, "primary"), row("p"));
        const first = ticket(s, "derived");
        expect(dispatchInput(s, first).confirmation_cut).toBeDefined();
        advance(s, { kind: "retry", ticket: first, work: 3, reason: "cut" });
        expect(ids(s)).toEqual(["derived", "shifted-swings"]);
        const redo = ticket(s, "derived");
        expect(redo.incumbent).toBeUndefined();
        expect(dispatchInput(s, redo).confirmation_cut).toBeUndefined();
        expect(advance(s, { kind: "retry", ticket: redo, work: 1, reason: "cut" })).toBe(false);
        expect(reply(s, first)).toBe(false);
        expect(reply(s, redo)).toBe(true);
    });

    it("keeps the measured prefix and marks missing planning work on retirement", () => {
        for (const kind of ["cancel", "failure"] as const) {
            const s = open({ ...base, output: { limit, wait: 0 } });
            const prior = ticket(s, "primary");
            reply(s, prior);
            expect(s.status).toBe("next-pass");
            expect(s.unknown).toBe(false);
            const failure = { kind: "failure" as const, scope: request, reason: "idle worker", work: 4 };
            expect(advance(s, { ...failure, scope: { ...request, attempt: 2 } })).toBe(false);
            expect(s.unknown).toBe(false);
            expect(advance(s, kind === "cancel" ? { kind } : failure)).toBe(true);
            expect(s.unknown).toBe(true);
            expect(s.status).toBe(kind === "cancel" ? "cancelled" : "failed");
            expect(advance(s, { kind: "crash", ticket: { ...prior, pass: 1 }, reason: "late", work: 7 })).toBe(false);
            expect(s.work).toBe(kind === "cancel" ? 2 : 6);
            expect(s.receipts).toHaveLength(kind === "cancel" ? 1 : 2);
        }
    });

    it("records a planning crash once without consuming stale tickets or cancelling", () => {
        const s = open({ ...base, output: { limit, wait: 0 } });
        const prior = ticket(s, "primary");
        reply(s, prior);
        const crash = { kind: "crash" as const, ticket: prior, reason: "planning", work: 7 };
        expect(advance(s, crash)).toBe(false);
        const current = { ...crash, ticket: { ...prior, pass: 1 } };
        expect(advance(s, current)).toBe(true);
        expect(advance(s, current)).toBe(false);
        expect(advance(s, { kind: "cancel" })).toBe(false);
        expect(s.status).toBe("failed");
        expect(s.work).toBe(9);
        expect(s.receipts[1]).toMatchObject({ kind: "crash", reason: "planning", work: 7 });
        expect(s.unknown).toBe(false);
        expect(() => continuePass(s, { cycle: 10, tasks: [], output: { limit, wait: 2 } })).toThrow();
    });

    it("retains an unassigned worker failure between dispatches", () => {
        const s = open(base);
        const failure = { kind: "failure" as const, scope: request, reason: "worker lost", work: null };
        expect(advance(s, { ...failure, scope: { ...request, run: "old" } })).toBe(false);
        expect(advance(s, failure)).toBe(true);
        expect(s.status).toBe("failed");
        expect(s.unknown).toBe(true);
        expect(s.receipts[0].reason).toBe("worker lost");
    });

    it("records distinct nested omissions", () => {
        const s = open({ ...base, nested: true, tasks: [task("derived"), task("region", { region_layer: true })] });
        reply(s, ticket(s, "primary"));
        reply(s, ticket(s, "derived"));
        expect(s.omissions.filter(o => o.reason === "nested").map(o => o.id))
            .toEqual(["time_study_smaller", "region", "takt-witness", "tighten-selected"]);
    });
});

describe("resume identity", () => {
    it("requires the smaller study only for the Find parent and excludes non-replayable work at dispatch", () => {
        expect(smallerStudyForReuse("find", "derived")).toBe("required");
        expect(smallerStudyForReuse("default", "derived")).toBe("optional");
        expect(smallerStudyForReuse("find", "other")).toBe("absent");
        const cases: Partial<ClockAlternativeTask>[] = [{}, { fallback: true }, { coordinated_sources: true }, { region_layer: true }];
        expect(cases.map(flags => canCaptureReplay(task("a", flags)))).toEqual([true, false, false, false]);
    });
    const evidence = { origin: "source", lineage: ["primary"], ordinal: 0, plan: "same",
        controls: "windows", required: false, priceable: false, proof: null };
    const saved: Binding = { run: "saved", stage: "default", attempt: 1, pass: 3, slot: 0, wait: 4,
        task: task("primary"), listing: "a", config: { entities: [1] }, data: "d", engine: "e", model: "m",
        plan: "p", signatures: [], rows: [evidence] };
    const target: Binding = { ...saved, stage: "improve", run: "fresh", pass: 1 };

    it("keys primary and promoted derived tasks by exact wait, with a build-wide short slot", () => {
        expect(rebind(saved, target)).toEqual(target);
        expect(rebind(saved, { ...target, wait: 5 })).toBeUndefined();
        expect(rebind(saved, { ...target, pass: 3, listing: "b" })).toBeUndefined();
        const from = { ...saved, task: task("derived", { only_when_needed: true }), slot: 1, listed_ids: [] };
        const to = { ...target, task: task("derived"), slot: 1, listed_ids: [] };
        expect(rebind(from, to, null)).toEqual(to);
        expect(rebind(from, { ...to, task: task("other") })).toBeUndefined();
        const short = { slot: -1, task: task("short_period"), wait: null };
        const deeper = { ...target, ...short, listing: "different" };
        expect(rebind({ ...saved, ...short }, deeper)).toEqual(deeper);
        expect(rebind({ ...saved, ...short }, { ...deeper, slot: 0 })).toBeUndefined();
        expect(rebind({ ...saved, ...short }, { ...deeper, wait: 4 })).toBeUndefined();
    });

    it("checks smaller study collisions when a primary arrives before the replay", () => {
        const before = { ...saved, task: task("derived"), slot: 1, listed_ids: ["old"] };
        const next = { ...target, task: task("derived"), slot: 1, listed_ids: ["old", "primary"] };
        const child = { alternatives: [{ id: "child" }], also: [{ alternatives: [{ id: "shared" }] }] };
        expect(rebind(before, next, child)).toEqual(next);
        expect(rebind(before, next, null)).toEqual(next);
        expect(rebind(before, next)).toBeUndefined();
        for (const listed_ids of [["old", "child"], ["old", "shared"], ["primary"]]) {
            expect(rebind(before, { ...next, listed_ids }, child)).toBeUndefined();
        }
        expect(rebind(before, { ...next, listed_ids: [] }, null)).toBeUndefined();
        expect(rebind({ ...before, listed_ids: undefined }, next, child)).toBeUndefined();
    });

    it("requires explicit pricing eligibility independently of stored evidence", () => {
        const bind = (priceable: boolean, proof: string | null) => {
            const rows = [{ ...evidence, priceable, proof }];
            return rebind({ ...saved, rows }, { ...target, rows });
        };
        expect(bind(false, null)).toBeDefined();
        expect(bind(false, "complete")).toBeDefined();
        expect(bind(true, "sample")).toBeDefined();
        expect(bind(true, null)).toBeUndefined();
        const missing = { ...evidence };
        Reflect.deleteProperty(missing, "priceable");
        expect(rebind({ ...saved, rows: [missing] }, { ...target, rows: [missing] })).toBeUndefined();
    });

    it("rejects equally malformed identities and missing evidence", () => {
        for (const diff of [{ run: " " }, { attempt: 0 }, { attempt: 1.5 }, { pass: -1 }, { pass: NaN },
            { config: {} }, { config: [] }, { config: { x: NaN } }, { config: { original: {}, effective: {} } }]) {
            expect(rebind({ ...saved, ...diff }, { ...target, ...diff, attempt: 2 })).toBeUndefined();
        }
        for (const change of [{ origin: " " }, { lineage: [] }, { lineage: [""] }, { ordinal: -1 }, { ordinal: 0.5 }]) {
            const rows = [{ ...evidence, ...change }];
            expect(rebind({ ...saved, rows }, { ...target, rows })).toBeUndefined();
        }
        expect(rebind(saved, { ...target, rows: [] })).toBeUndefined();
        expect(rebind(saved, { ...target, stage: "full" })).toBeUndefined();
    });
});

describe("invocation preferences", () => {
    const ordinary = openOrdinaryModel();
    const reverse: PreferenceModel = {
        version: "reverse",
        compare(a, b) {
            const decision = ordinary.compare(a, b);
            return decision.order === 0 ? decision : { order: -decision.order, reason: "reverseCost" };
        },
    };
    function pair() {
        const cheap = row("cheap");
        const costly = { ...row("costly"), id: "costly", label: "costly" };
        costly.ranking.wake_ups_per_minute = 9;
        return { signature: "pair", alternatives: [cheap, costly] };
    }
    it("isolates interleaved attempts and exposes both comparison traces with slot evidence", () => {
        const options = { ...request, tasks: [], short: null };
        const node = open({ ...options, host: "node", model: reverse.version }, reverse);
        const browser = open({ ...options, host: "browser", attempt: 2 });
        for (const s of [browser, node]) {
            expect(advance(s, { kind: "reply", ticket: ticket(s, "primary"), run: pair(), work: 5 })).toBe(true);
            expect(s.work).toBe(5);
            expect(s.unknown).toBe(false);
            expect(s.result!.occurrences.map(o => o.proof)).toEqual(["cheap", "costly"]);
            expect(structuredClone(s).request.model).toBe(s.request.model);
        }
        expect(node.result).toMatchObject({ order: [1, 0], table_order: [1, 0], reasons: ["reverseCost"],
            table_reasons: ["reverseCost"], display: 1, preferred: 1, recommendation: 1 });
        expect(browser.result).toMatchObject({ order: [0, 1], table_order: [0, 1], reasons: ["wakes"],
            table_reasons: ["wakes"], display: 0, preferred: 0, recommendation: 0 });
        expect(listing({ ...node })).toEqual(node.result);
    });

    it("binds the search incumbent and region decision to the same comparator", () => {
        let calls = 0;
        const model = { ...reverse, compare(a: Row["ranking"], b: Row["ranking"]) {
            if (!s.omissions.some(o => o.id === "region")) calls++;
            return reverse.compare(a, b);
        } };
        const s: State = open({ ...request, model: model.version, short: null,
            tasks: [task("derived", { only_when_needed: true }), task("region", { region_layer: true })] }, model);
        advance(s, { kind: "reply", ticket: ticket(s, "primary"), run: pair(), work: 0 });
        expect(ticket(s, "derived").incumbent?.id).toBe("costly");
        reply(s, ticket(s, "derived"));
        calls = 0;
        advance(s, { kind: "region", ticket: ticket(s, "region"), applicable: true });
        expect(calls).toBeGreaterThan(0);
    });

    it("keeps the injected preference through a shallow browser wait continuation", () => {
        const limit = { wait: 2, swing_ticks: 7, through_count: 1,
            placement: { belt: 1, tiles: 2, sender: "a", receiver: "b", copy: 1, upstream_copy: 2 } };
        const first = open({ ...request, host: "browser", model: reverse.version, short: null,
            tasks: [], output: { wait: 0, limit } }, reverse);
        reply(first, ticket(first, "primary"));
        const next = continuePass({ ...first }, { tasks: [], cycle: 12, output: { wait: 2, limit } });
        next.runs[0] = pair();
        expect(listing(next).table_reasons).toEqual(["reverseCost"]);
        expect(next.request.model).toBe(reverse.version);
        expect(next.work).toBe(2);
    });

    it("rejects mismatched versions and never substitutes ordinary for a detached custom attempt", () => {
        expect(() => open(request, reverse)).toThrow(/model/i);
        const custom = open({ ...request, model: reverse.version }, reverse);
        expect(() => listing(structuredClone(custom))).toThrow(/model/i);
    });
});
