import { describe, expect, it } from "vitest";
import type { FinishedClock, LongerRunResult, RatedClockLoss, SelectedClockCheck } from "../../trial/selected-clock-check";
import { advance, continuePass, dispatchInput, open, type Request, type Row, type Run, type State } from "./planner";
import { CHECK_SELECTED_MAKER, followChange, type CheckedRuns } from "./selected-check";

const task = (id: string, only_when_needed = false) => ({ id, label: id, only_when_needed });
const request: Request = { run: "r", attempt: 1, pass: 0, stage: "default", model: "ordinary-v1", data: "d",
    original: {}, effective: {}, options: {}, tasks: [], cycle: 120, deeper: false, exhaustive: false };
/** Only its count of a window cycle tells one clock here from another */
const finished = (items: number) => ({ expected_output_items: items }) as FinishedClock;
const row = (id: string, wake_ups: number, more: Partial<Row> = {}): Row => ({
    id, label: id, origin: id, lineage: [], finished: finished(wake_ups), verdict: "stable", assessment: { holds: true },
    ranking: { meets_target_rate: true, rate_off_target: 0, holds_expected_output: true, wake_ups_per_minute: wake_ups, window_count: 1 },
    qualification: { qualifies: true, labels: [] }, ...more,
});
const tighten_input = { period: 10, as_built_holds: true, wake_ups: 4 } as NonNullable<Row["tightenInput"]>;
const run = (signature: string, ...alternatives: Row[]): Run => ({ signature, alternatives });
const loss = (rate_off_target: number): RatedClockLoss => ({ start: "full", clock_tick: 3, output_items_per_window_cycle: 9, expected_output_items: 10, items_per_second: 1, rate_off_target });
const short = (rate_off_target = -0.1): SelectedClockCheck<RatedClockLoss> => ({ answer: "falls_short", loss: loss(rate_off_target) });
const holds = { answer: "holds" } as const;

function made(s: State, id: string, made_run: Run | null) {
    const ticket = s.pending.find(t => t.id === id);
    if (!ticket) throw Error("not issued " + id);
    expect(advance(s, { kind: "reply", ticket, run: made_run, work: 1 })).toBe(true);
}
/** Answers the one check that is out, and gives the count that names its clock */
function check(s: State, answer: SelectedClockCheck<RatedClockLoss>): number {
    expect(s.pending.map(t => t.id)).toEqual([CHECK_SELECTED_MAKER]);
    const [ticket] = s.pending;
    expect(advance(s, { kind: "checked", ticket, check: answer, work: 1 })).toBe(true);
    return ticket.finished!.expected_output_items;
}
const selected = (s: State) => s.result?.alternatives[s.result.display!].id;

describe("the check of the clock a search selects", () => {
    it("comes last and changes nothing for a clock that holds", () => {
        const s = open({ ...request, tasks: [task("a")] });
        made(s, "primary", run("p", row("slow", 20)));
        expect(s.pending.map(t => t.id)).toEqual(["a"]);
        made(s, "a", run("a", row("fast", 10)));
        expect(s.status).toBe("running");
        expect(check(s, holds)).toBe(10);
        expect(s).toMatchObject({ status: "complete", changes: [] });
        expect(selected(s)).toBe("fast");
    });

    it("goes back to the clock before the tightening, checks that one, and then the next", () => {
        const s = open({ ...request, tasks: [task("a")] });
        made(s, "primary", run("p", row("slow", 20)));
        made(s, "a", run("a", row("fast", 10, { tightenInput: tighten_input })));
        made(s, "tighten-selected", run("t", row("fast", 5)));
        expect(check(s, short())).toBe(5);
        expect(check(s, short())).toBe(10);
        expect(check(s, holds)).toBe(20);
        expect(selected(s)).toBe("slow");
        expect(s.changes.map(it => it.kind)).toEqual(["untightened", "marked"]);
        // the clock of the search stays in the list, and is tightened only once
        expect(s.result!.alternatives.map(it => [it.id, it.ranking.wake_ups_per_minute, it.ranking.meets_target_rate])).toEqual([["slow", 20, true], ["fast", 10, false]]);
        expect(s.receipts.filter(it => "ticket" in it && it.ticket.id === "tighten-selected")).toHaveLength(1);
    });

    it("keeps the clock before the tightening where that one holds", () => {
        const s = open(request);
        made(s, "primary", run("p", row("fast", 10, { tightenInput: tighten_input })));
        made(s, "tighten-selected", run("t", row("fast", 5)));
        check(s, short());
        check(s, holds);
        expect(s.result!.alternatives.map(it => it.ranking.wake_ups_per_minute)).toEqual([10]);
    });

    it("keeps every clock where none passes, and selects the one closest to the setpoint", () => {
        const s = open(request);
        made(s, "primary", run("p", row("first", 10), row("second", 20), row("third", 30)));
        check(s, short(-0.3));
        check(s, short(-0.1));
        check(s, short(-0.2));
        expect(s.status).toBe("complete");
        expect(s.result!.order.map(at => s.result!.alternatives[at].id)).toEqual(["second", "third", "first"]);
        expect(s.result!.recommendation).toBeNull();
        expect(s.result!.alternatives.map(it => it.qualification?.failed_clause)).toEqual(["stability", "stability", "stability"]);
    });

    it("keeps a clock whose check gave no answer, and says so of it alone", () => {
        const s = open(request);
        made(s, "primary", run("p", row("first", 10), row("second", 20)));
        check(s, { answer: "none" });
        expect(s).toMatchObject({ status: "complete", changes: [{ kind: "marked", longer_run: { answer: "none" } }] });
        expect(selected(s)).toBe("first");
        expect(s.result!.alternatives.map(it => it.ranking.meets_target_rate)).toEqual([true, true]);
        expect(s.result!.alternatives.map(it => it.assessment)).toEqual([{ holds: true, longer_run: { answer: "none" } }, { holds: true }]);
    });

    it("checks the clock that is exported: with its close windows merged, then without the merge", () => {
        const s = open(request);
        made(s, "primary", { ...run("p", row("clock", 10)), merged_windows: { 0: row("clock", 9) } });
        expect(check(s, short())).toBe(9);
        expect(check(s, holds)).toBe(10);
        expect(s.result!.alternatives.map(it => it.ranking)).toMatchObject([{ wake_ups_per_minute: 10, meets_target_rate: true }]);
    });

    it("checks a selected clock that meets the setpoint and does not recover, and no clock that misses it", () => {
        const s = open(request);
        made(s, "primary", run("p", row("no recovery", 10, { verdict: "no recovery" })));
        expect(check(s, holds)).toBe(10);
        const off = open(request);
        const missing = row("off", 10, { verdict: "unstable" });
        made(off, "primary", run("p", { ...missing, ranking: { ...missing.ranking, meets_target_rate: false } }));
        expect(off.status).toBe("complete");
    });

    it.each(["nested", "exhaustive"] as const)("is not made in a search that is %s", kind => {
        const s = open({ ...request, [kind]: true });
        made(s, "primary", run("p", row("clock", 10)));
        expect(s.status).toBe("complete");
    });

    it("is made in Search deeper, which tightens nothing", () => {
        const s = open({ ...request, stage: "improve" });
        made(s, "primary", run("p", row("first", 10, { tightenInput: tighten_input }), row("second", 20)));
        expect(check(s, short())).toBe(10);
        expect(check(s, holds)).toBe(20);
        expect(selected(s)).toBe("second");
    });

    it("ends with the search when that is cancelled, and takes no late answer", () => {
        const s = open(request);
        made(s, "primary", run("p", row("clock", 10)));
        const [ticket] = s.pending;
        expect(advance(s, { kind: "reply", ticket, run: null, work: 1 })).toBe(false);
        advance(s, { kind: "cancel" });
        expect(advance(s, { kind: "checked", ticket, check: holds, work: 1 })).toBe(false);
        expect(s).toMatchObject({ status: "cancelled", unknown: true });
    });

    it("takes no answer to an earlier check for a later one", () => {
        const s = open(request);
        made(s, "primary", run("p", row("first", 10), row("second", 20)));
        const [ticket] = s.pending;
        check(s, short());
        expect(advance(s, { kind: "checked", ticket, check: holds, work: 1 })).toBe(false);
        expect(check(s, holds)).toBe(20);
    });
});

describe("the check while Find searches", () => {
    const find = { ...request, stage: "find" as const, tasks: [task("a"), task("b")] };

    it("comes before Find stops, and Find goes on after a refusal", () => {
        const s = open(find);
        made(s, "primary", run("p", row("first", 10)));
        expect(s.found).toBeUndefined();
        expect(check(s, short())).toBe(10);
        expect(s.pending.map(t => t.id)).toEqual(["a"]);
        made(s, "a", run("a", row("second", 20)));
        expect(check(s, holds)).toBe(20);
        expect(s.found).toMatchObject({ id: "a", slot: 1, clock: "second" });
        expect(s.status).toBe("complete");
        expect(s.omissions).toContainEqual({ id: "b", status: "deferred", reason: "found" });
        // the selected clock is the one checked: it is not checked twice
        expect(s.checks).toHaveLength(2);
    });

    it("goes on to the searches that a refused clock had closed", () => {
        const s = open({ ...find, tasks: [task("other", true)] });
        made(s, "primary", run("p", row("first", 10)));
        check(s, short());
        expect(s.pending.map(t => t.id)).toEqual(["other"]);
    });
});

describe("a clock whose confirmation was cut", () => {
    const with_search = { ...request, tasks: [task("derived", true)] };
    /** A stable clock is on offer, and the search after it makes a clock with more wake-ups, whose confirmation is cut */
    function refusedIncumbent() {
        const s = open(with_search);
        made(s, "primary", run("p", row("incumbent", 10)));
        expect(dispatchInput(s, s.pending[0]).confirmation_cut?.incumbent.id).toBe("incumbent");
        made(s, "derived", run("d", row("cut", 20, { confirmation_cut: true })));
        expect(check(s, short())).toBe(10);
        return s;
    }

    it("is not made again while the clock it was cut against is selected", () => {
        const s = open(with_search);
        made(s, "primary", run("p", row("incumbent", 10)));
        made(s, "derived", run("d", row("cut", 20, { confirmation_cut: true })));
        check(s, holds);
        expect(s.status).toBe("complete");
    });

    it("is confirmed in full before its check", () => {
        const s = refusedIncumbent();
        expect(s.pending).toMatchObject([{ id: "derived", slot: 1, try: 2 }]);
        expect(dispatchInput(s, s.pending[0]).confirmation_cut).toBeUndefined();
        made(s, "derived", run("d2", row("full", 20)));
        expect(check(s, holds)).toBe(20);
        expect(selected(s)).toBe("full");
    });

    it("is left for the next where the full confirmation refuses it", () => {
        const s = open(with_search);
        made(s, "primary", run("p", row("incumbent", 10), row("last", 30)));
        made(s, "derived", run("d", row("cut", 20, { confirmation_cut: true })));
        check(s, short());
        const refused = row("full", 20, { verdict: "unstable" });
        made(s, "derived", run("d2", { ...refused, ranking: { ...refused.ranking, meets_target_rate: false } }));
        expect(check(s, holds)).toBe(30);
        expect(selected(s)).toBe("last");
    });

    it("stays made again when a tightened clock goes back after it", () => {
        const s = open(with_search);
        made(s, "primary", run("p", row("incumbent", 10, { tightenInput: tighten_input })));
        made(s, "derived", run("d", row("cut", 20, { confirmation_cut: true })));
        made(s, "tighten-selected", run("t", row("incumbent", 5)));
        check(s, short());
        check(s, short());
        made(s, "derived", run("d2", row("full", 20)));
        check(s, holds);
        expect(s.result!.alternatives.map(it => it.id)).toEqual(["incumbent", "full"]);
    });
});

describe("a clock that was not checked further, since a stable clock has fewer wake-ups", () => {
    const with_tasks = { ...request, host: "node" as const, tasks: [task("derived", true), task("shifted-swings", true)] };
    /** The reply of a maker whose clock with `wake_ups` a minute was dropped */
    function dropped(s: State, id: string, wake_ups: number) {
        const ticket = s.pending.find(t => t.id === id)!;
        expect(advance(s, { kind: "reply", ticket, run: null, beaten: wake_ups, work: 1 })).toBe(true);
    }
    const toBeat = (s: State, id: string) => dispatchInput(s, s.pending.find(t => t.id === id)!).confirmation_cut?.incumbent.id;

    it("stays dropped where the clock that beat it passes the check", () => {
        const s = open(with_tasks);
        made(s, "primary", run("p", row("best", 10)));
        expect(toBeat(s, "derived")).toBe("best");
        dropped(s, "derived", 20);
        made(s, "shifted-swings", null);
        expect(check(s, holds)).toBe(10);
        expect(s.status).toBe("complete");
        expect(s.result!.alternatives.map(it => it.id)).toEqual(["best"]);
    });

    it("is made again and checked before the next selection where that clock is refused", () => {
        const s = open(with_tasks);
        made(s, "primary", run("p", row("best", 10), row("worst", 90)));
        dropped(s, "derived", 20);
        dropped(s, "shifted-swings", 30);
        expect(check(s, short())).toBe(10);
        expect(s.pending).toMatchObject([{ id: "derived", slot: 1, try: 2 }, { id: "shifted-swings", slot: 2, try: 2 }]);
        // made again, a clock is checked in full
        expect(toBeat(s, "derived")).toBeUndefined();
        made(s, "derived", run("a", row("second", 20)));
        made(s, "shifted-swings", run("b", row("third", 30)));
        expect(check(s, short())).toBe(20);
        expect(check(s, holds)).toBe(30);
        expect(selected(s)).toBe("third");
    });

    it("stays dropped where another stable clock beats it too, until that one is refused as well", () => {
        const s = open(with_tasks);
        made(s, "primary", run("p", row("first", 10), row("second", 15)));
        dropped(s, "derived", 20);
        dropped(s, "shifted-swings", 12);
        check(s, short());
        expect(s.pending).toMatchObject([{ id: "shifted-swings", try: 2 }]);
        made(s, "shifted-swings", null);
        expect(check(s, short())).toBe(15);
        expect(s.pending).toMatchObject([{ id: "derived", try: 2 }]);
        made(s, "derived", run("a", row("third", 20)));
        expect(check(s, holds)).toBe(20);
        expect(selected(s)).toBe("third");
    });

    it("stays dropped where only the tightened clock is refused", () => {
        const s = open({ ...with_tasks, tasks: [task("derived", true)] });
        made(s, "primary", run("p", row("best", 10, { tightenInput: tighten_input })));
        dropped(s, "derived", 20);
        made(s, "tighten-selected", run("t", row("best", 5)));
        check(s, short());
        expect(check(s, holds)).toBe(10);
        expect(s.status).toBe("complete");
    });

    it("has nothing to beat in a nested or exhaustive search, or without a clock that qualifies for Find", () => {
        for (const more of [{ nested: true }, { exhaustive: true }]) {
            const s = open({ ...with_tasks, ...more });
            made(s, "primary", run("p", row("best", 10)));
            expect(toBeat(s, "derived")).toBeUndefined();
        }
        const s = open(with_tasks);
        made(s, "primary", run("p", row("best", 10, { qualification: { qualifies: false, labels: [] } })));
        expect(toBeat(s, "derived")).toBeUndefined();
    });

    it.each(["node", "browser"] as const)("has only the clock from the start of the searches to beat on %s", host => {
        const s = open({ ...with_tasks, host, tasks: [task("a"), task("shifted-swings", true), task("derived", true)] });
        made(s, "primary", run("p", row("best", 10)));
        expect(toBeat(s, "a")).toBeUndefined();
        made(s, "a", run("a", row("better", 8)));
        expect(toBeat(s, "shifted-swings")).toBe("better");
        made(s, "shifted-swings", run("f", row("fewest", 6)));
        expect(toBeat(s, "derived")).toBe("better");
    });
});

describe("the check and the output waits", () => {
    const limit = { wait: 2, swing_ticks: 7, through_count: 1, placement: { belt: 1, tiles: 2, sender: "a", receiver: "b", copy: 1, upstream_copy: 2 } };

    it.each(["node", "browser"] as const)("judges the wait again after a refusal on %s, and checks no clock twice", host => {
        const s = open({ ...request, host, output: { limit, wait: 0 } });
        const later = row("later", 20, { judged_output_wait: 2 });
        made(s, "primary", run("p", row("now", 10, { judged_output_wait: 0 }), later));
        expect(check(s, short())).toBe(10);
        expect(s.status).toBe("next-pass");
        const next = continuePass(s, { tasks: [], cycle: 120, output: { limit, wait: 2 } });
        made(next, "primary", run("p", row("now", 10, { judged_output_wait: 0 }), later));
        expect(check(next, holds)).toBe(20);
        expect(selected(next)).toBe("later");
        expect(next.output?.report?.wait).toBe(2);
    });

    it("checks no clock of a pass that is made again", () => {
        const s = open({ ...request, host: "node", output: { limit, wait: 0 } });
        made(s, "primary", run("p", row("later", 20, { judged_output_wait: 2 })));
        expect(s).toMatchObject({ status: "next-pass", checks: [] });
    });
});

it("changes a host's own clocks as it changed its rows", () => {
    interface Own { name: string }
    const own: CheckedRuns<Own> = {
        runs: [{ signature: "t", alternatives: [{ name: "tightened" }] }, null],
        untightened: [{ signature: "p", alternatives: [{ name: "a" }], merged_windows: { 0: { name: "a merged" } },
            also: [{ signature: "s", alternatives: [{ name: "b" }] }] }, null],
    };
    const mark = (clock: Own, longer_run: LongerRunResult) => ({ name: `${clock.name} ${longer_run.answer === "none" ? "none" : longer_run.loss.rate_off_target}` });
    const back = followChange(own, { kind: "untightened" }, mark);
    expect(back.runs).toBe(own.untightened);
    const unanswered = followChange(back, { kind: "marked", slot: 0, offset: 1, longer_run: { answer: "none" } }, mark);
    expect(unanswered.runs[0]!.merged_windows).toEqual({ 0: { name: "a merged none" } });
    const plain = followChange(back, { kind: "marked", slot: 0, offset: 1, longer_run: { answer: "falls_short", loss: loss(-1) } }, mark);
    expect(plain.runs[0]).toEqual({ signature: "p", alternatives: [{ name: "a" }], also: [{ signature: "s", alternatives: [{ name: "b" }] }] });
    const last = followChange(plain, { kind: "marked", slot: 3, offset: 1, longer_run: { answer: "falls_short", loss: loss(-2) } }, mark, () => 0);
    expect(last.runs[0]!.also![0].alternatives).toEqual([{ name: "b -2" }]);
});
