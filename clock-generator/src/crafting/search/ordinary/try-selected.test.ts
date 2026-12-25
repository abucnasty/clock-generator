import { describe, expect, it } from "vitest";
import { LOSSES_NOT_TRIED_NOTE, withLossesTried } from "../../explain/losses-tried";
import type { LossesTried, UntriedLosses } from "../../trial/losses-of-one-clock";
import { expectedToQualify } from "../verification/eligibility";
import { advance, continuePass, open, type Request, type Row, type Run, type State } from "./planner";
import { TRY_SELECTED_MAKER, unmergedOffsetOf } from "./selected-check";

const task = (id: string, more = {}) => ({ id, label: id, only_when_needed: false, ...more });
const request: Request = { run: "r", attempt: 1, pass: 0, stage: "default", model: "ordinary-v1", data: "d",
    original: {}, effective: {}, options: {}, tasks: [], cycle: 120, deeper: false, exhaustive: false };
/** Only its count of a window cycle tells one clock here from another */
const untried = (items: number) => ({ expected_output_items: items }) as UntriedLosses;
/** A clock whose losses were not tried, as a search lists it */
const row = (id: string, wake_ups: number, more: Partial<Row> = {}, items = wake_ups): Row => ({
    id, label: id, origin: id, lineage: [], untried_losses: untried(items), verdict: "stable", assessment: { holds: true },
    ranking: { meets_target_rate: true, rate_off_target: 0, holds_expected_output: true, wake_ups_per_minute: wake_ups, recovery_ticks: null, window_count: 1 },
    qualification: { qualifies: false, failed_clause: "one_copy_recovery", labels: [], if_it_recovers: { lanes: [] } }, ...more,
});
/** The same clock as a maker lists it that tries its losses, and does not recover */
const failed = (id: string, wake_ups: number): Row => ({ ...row(id, wake_ups), untried_losses: undefined, verdict: "no recovery",
    ranking: { ...row(id, wake_ups).ranking, meets_target_rate: false }, qualification: { qualifies: false, labels: [] } });
const run = (signature: string, ...alternatives: Row[]): Run => ({ signature, alternatives });
const recovers = (ticks = 100): LossesTried => ({ proof_rows: [],
    disturbance_trial: { survives: true, broken_by: [], recovered_after_window_cycles: ticks / 10, recovered_after_ticks: ticks } as unknown as LossesTried["disturbance_trial"] });
const fails: LossesTried = { proof_rows: [], disturbance_trial: { survives: false, broken_by: ["x"], recovered_after_window_cycles: null } as unknown as LossesTried["disturbance_trial"] };

function made(s: State, id: string, made_run: Run | null) {
    const ticket = s.pending.find(t => t.id === id);
    if (!ticket) throw Error("not issued " + id);
    expect(advance(s, { kind: "reply", ticket, run: made_run, work: 1 })).toBe(true);
    return ticket;
}
/** Answers the one trial that is out, and gives the count that names its clock */
function tried(s: State, losses: LossesTried): number {
    expect(s.pending.map(t => t.id)).toEqual([TRY_SELECTED_MAKER]);
    const [ticket] = s.pending;
    expect(advance(s, { kind: "tried", ticket, losses, work: 1 })).toBe(true);
    return ticket.untried!.expected_output_items;
}
const selected = (s: State) => s.result?.alternatives[s.result.display!].id;

describe("the losses of the clock a search selects", () => {
    it("are tried on that clock alone, and the others stay not tried", () => {
        const s = open({ ...request, tasks: [task("a")] });
        made(s, "primary", run("p", row("slow", 20)));
        made(s, "a", run("a", row("fast", 10)));
        expect(tried(s, recovers())).toBe(10);
        expect(s.status).toBe("complete");
        expect(selected(s)).toBe("fast");
        expect(s.result!.alternatives.map(it => [it.id, it.untried_losses !== undefined, it.qualification!.qualifies, it.ranking.recovery_ticks]))
            .toEqual([["slow", true, false, null], ["fast", false, true, 100]]);
        expect(s.result!.recommendation).toBe(1);
        expect(s.changes.map(it => it.kind)).toEqual(["tried"]);
    });

    it("come before the longer run, which only a clock that recovers gets", () => {
        const s = open({ ...request });
        made(s, "primary", run("p", row("clock", 10, { finished: { expected_output_items: 10 } as Row["finished"] })));
        tried(s, recovers());
        expect(s.pending.map(t => t.id)).toEqual(["check-selected"]);
    });

    it("make the slot of a clock that does not recover again, with every loss tried, and then the next clock is tried", () => {
        const s = open({ ...request, tasks: [task("a"), task("b")] });
        made(s, "primary", run("p", row("slow", 20)));
        made(s, "a", run("a", row("fast", 10)));
        made(s, "b", run("b", row("middle", 15)));
        expect(tried(s, fails)).toBe(10);
        expect(s.pending).toMatchObject([{ id: "a", try: 2, every_loss: true }]);
        made(s, "a", run("a", failed("fast", 10)));
        expect(tried(s, recovers())).toBe(15);
        expect(selected(s)).toBe("middle");
        expect(s.result!.alternatives.find(it => it.id === "fast")!.verdict).toBe("no recovery");
    });

    it("select the clock that the slot falls back to where that one is still the best", () => {
        const s = open({ ...request, tasks: [task("a")] });
        made(s, "primary", run("p", row("slow", 20)));
        made(s, "a", run("a", row("fast", 10)));
        tried(s, fails);
        made(s, "a", run("a", row("fast", 12, { untried_losses: undefined, qualification: { qualifies: true, labels: [] } })));
        expect(s.status).toBe("complete");
        expect(s.result!.alternatives.map(it => it.ranking.wake_ups_per_minute)).toEqual([20, 12]);
    });

    it.each([["the primary clock, which every step reads", "primary"], ["a clock that a later group of tasks was admitted by", "a"]])(
        "make the pass again with every loss tried where %s does not recover", (_what, slot) => {
            const tasks = [task("a"), task("later", { only_when_needed: true, fallback: true })];
            const s = open({ ...request, tasks });
            made(s, "primary", run("p", row("first", slot === "primary" ? 5 : 20)));
            made(s, "a", run("a", row("second", 10)));
            // the fallback is not made: a clock that is counted on to recover qualifies
            expect(s.batches.find(it => it.group === "fallback")).toMatchObject({ admitted: [], skipped: [{ id: "later" }] });
            tried(s, fails);
            expect(s).toMatchObject({ status: "next-pass", again: true, pending: [] });
            const next = continuePass(s, { tasks, cycle: 120 });
            expect(next.request).toMatchObject({ pass: 1, every_loss: true });
            made(next, "primary", run("p", failed("first", 5)));
            made(next, "a", run("a", failed("second", 10)));
            expect(next.pending.map(t => t.id)).toEqual(["later"]);
        });

    it("are tried on every clock that ties with it on all that ranks before the recovery", () => {
        const s = open({ ...request, tasks: [task("a"), task("b")] });
        made(s, "primary", run("p", row("p", 10, {}, 1)));
        made(s, "a", run("a", row("a", 10, {}, 2)));
        made(s, "b", run("b", row("b", 11, {}, 3)));
        expect(tried(s, recovers(300))).toBe(1);
        expect(tried(s, recovers(200))).toBe(2);
        expect(s.status).toBe("complete");
        expect(selected(s)).toBe("a");
    });

    it("are known before the clock is tightened, which reads them", () => {
        const s = open(request);
        const tighten_input = { period: 10, as_built_holds: true, wake_ups: 10, disturbance_trial: null, description: "It holds." + LOSSES_NOT_TRIED_NOTE } as NonNullable<Row["tightenInput"]>;
        made(s, "primary", run("p", row("clock", 10, { tightenInput: tighten_input })));
        tried(s, recovers());
        expect(s.pending).toMatchObject([{ id: "tighten-selected", input: { disturbance_trial: { survives: true }, description: "It holds." } }]);
    });

    it("are tried with the close windows merged too, and a merge that recovers later is made again", () => {
        const s = open({ ...request, tasks: [task("a")] });
        made(s, "primary", run("p", row("slow", 20)));
        made(s, "a", { ...run("a", row("clock", 10, {}, 1)), merged_windows: { 0: row("clock", 10, {}, 2) } });
        expect(tried(s, recovers(100))).toBe(1);
        expect(tried(s, recovers(200))).toBe(2);
        expect(s.pending).toMatchObject([{ id: "a", try: 2, every_loss: true }]);
    });

    it.each(["nested", "exhaustive"] as const)("are not asked for in a search that is %s", kind => {
        const s = open({ ...request, [kind]: true });
        made(s, "primary", run("p", row("clock", 10)));
        expect(s.status).toBe("complete");
    });

    it("take no other kind of answer", () => {
        const s = open(request);
        made(s, "primary", run("p", row("clock", 10)));
        const [ticket] = s.pending;
        expect(advance(s, { kind: "reply", ticket, run: null, work: 1 })).toBe(false);
        expect(advance(s, { kind: "checked", ticket, check: { answer: "holds" }, work: 1 })).toBe(false);
    });
});

describe("a clock whose losses are not tried", () => {
    it("never qualifies, but is counted on", () => {
        const { qualification } = row("clock", 10);
        expect(qualification!.qualifies).toBe(false);
        expect(expectedToQualify(qualification)).toBe(true);
    });

    it("says so until they are", () => {
        const clock = { ...row("clock", 10), description: "Holds." + LOSSES_NOT_TRIED_NOTE,
            assessment: { holds: true, disturbance_trial: null, recovery_not_checked: true as const } };
        expect(withLossesTried(clock, recovers())).toMatchObject({ description: "Holds.", assessment: { disturbance_trial: { survives: true } } });
        expect(withLossesTried(clock, recovers()).assessment).not.toHaveProperty("recovery_not_checked");
    });

    it("does not qualify where a lane its copies share was left out of the trials", () => {
        const clock = row("clock", 10, { qualification: { qualifies: false, labels: [], if_it_recovers: { lanes: ["1/1"] } } });
        expect(withLossesTried(clock, recovers()).qualification!.qualifies).toBe(false);
    });
});

it("finds the clock without the merge, in a child run too", () => {
    const tree = { signature: "p", alternatives: ["a", "b"], merged_windows: { 1: "b+" }, also: [{ signature: "c", alternatives: ["c"], merged_windows: { 0: "c+" } }] };
    expect([0, 1, 2, 3, 4].map(at => unmergedOffsetOf(tree, at))).toEqual([undefined, undefined, 1, undefined, 3]);
});
