import { describe, expect, it } from "vitest";
import { lowestNeighbours, sourcesEndOf, type SourcesEnd } from "../../candidates/sources-end";
import { partGroups } from "../../candidates/coordinated-sources-groups";
import type { FinishedClock, SelectedClockCheck, RatedClockLoss } from "../../trial/selected-clock-check";
import { CHECK_SELECTED_MAKER, followChange } from "./selected-check";
import { advance, open, type Request, type Row, type Run, type State } from "./planner";

const COMPOSITION = "per-branch";
const STEP = "neighbour-clocks";
const task = (id: string, more = {}) => ({ id, label: id, only_when_needed: false, ...more });
const request: Request = { run: "r", attempt: 1, pass: 0, stage: "default", model: "ordinary-v1", data: "d", original: {}, effective: {}, options: {},
    tasks: [task(COMPOSITION, { coordinated_sources: true })], cycle: 120, deeper: false, exhaustive: false };
/** Its count and its id tell one clock here from another */
const finished = (id: string, wake_ups: number) => ({ expected_output_items: wake_ups, counter: { ticks: 120, scale: 1 }, swings: { id } }) as unknown as FinishedClock;
const row = (id: string, wake_ups: number, more: Partial<Row> = {}): Row => ({
    id, label: id, origin: id, lineage: [], finished: finished(id, wake_ups), verdict: "stable", assessment: { holds: true },
    ranking: { meets_target_rate: true, rate_off_target: 0, holds_expected_output: true, wake_ups_per_minute: wake_ups, window_count: 1 },
    qualification: { qualifies: true, labels: [] }, ...more,
});
const windows = { "inserter:1": [{ start: 0, end: 3 }] };
const tightenable = (id: string, wake_ups: number) => row(id, wake_ups, { tightenInput: { period: 120, as_built_holds: true, wake_ups, clock_windows: windows } as unknown as NonNullable<Row["tightenInput"]> });
const run = (signature: string, ...alternatives: Row[]): Run => ({ signature, alternatives });
const end = { choice: {}, groups: [], neighbours: [] } as unknown as SourcesEnd;
const holds = { answer: "holds" } as const;
const short: SelectedClockCheck<RatedClockLoss> = { answer: "falls_short", loss: { start: "full", clock_tick: 3, output_items_per_window_cycle: 9, expected_output_items: 10, items_per_second: 1, rate_off_target: -0.1 } };

const pending = (s: State) => s.pending.map(it => it.id);
function reply(s: State, id: string, made: Run | null, more: { sources_end?: SourcesEnd; neighbours?: Run[] } = {}) {
    const ticket = s.pending.find(it => it.id === id);
    if (!ticket) throw Error(`${id} is not pending: ${pending(s).join(", ")}`);
    expect(advance(s, { kind: "reply", ticket, run: made, work: 1, ...more })).toBe(true);
}
function check(s: State, answer: SelectedClockCheck<RatedClockLoss>): number {
    const ticket = s.pending.find(it => it.id === CHECK_SELECTED_MAKER)!;
    expect(advance(s, { kind: "checked", ticket, check: answer, work: 1 })).toBe(true);
    return ticket.finished!.expected_output_items;
}
const selected = (s: State) => { const { alternatives, display } = s.result!; return [alternatives[display!].id, alternatives[display!].ranking.wake_ups_per_minute]; };

/** Coordinated Sources has the selected clock, shortened from 20 to 10 wakeups and checked */
function own(more: Partial<Request> = {}, ends: SourcesEnd | undefined = end): State {
    const s = open({ ...request, ...more });
    reply(s, "primary", run("p", row("other", 30)));
    reply(s, COMPOSITION, run("c", tightenable("sources", 20)), { sources_end: ends });
    reply(s, "tighten-selected", run("t", row("sources", 10)));
    expect(check(s, holds)).toBe(10);
    return s;
}
/** Another strategy has the selected clock, with 10 wakeups */
function beside(): State {
    const s = open(request);
    reply(s, "primary", run("p", tightenable("other", 20)));
    reply(s, COMPOSITION, run("c", row("sources", 30)), { sources_end: end });
    reply(s, "tighten-selected", run("t", row("other", 10)));
    expect(check(s, holds)).toBe(10);
    return s;
}

describe("when the settings next to Coordinated Sources are tried", () => {
    it("is once the selected clock has passed its longer run, with what that clock was shortened from only where another strategy has it", () => {
        expect(own().pending).toMatchObject([{ id: STEP, neighbours: { end, selected_wake_ups: 10_000 } }]);
        expect(beside().pending[0].neighbours!.selected_wake_ups).toBe(10_000);
        expect(own().pending[0].neighbours!.beside).toBeUndefined();
        expect(beside().pending[0].neighbours!.beside).toEqual({ shortened: { period: 120, clock_windows: windows } });
    });

    it("is not where the selected clock has no wakeups", () => {
        const s = open(request);
        reply(s, "primary", run("p", row("other", 0)));
        reply(s, COMPOSITION, null, { sources_end: end });
        check(s, holds);
        expect(s).toMatchObject({ status: "complete", pending: [] });
    });

    it("is not where no search got to the settings of the sources", () => {
        const s = open(request);
        reply(s, "primary", run("p", row("other", 10)));
        reply(s, COMPOSITION, null);
        check(s, holds);
        expect(s).toMatchObject({ status: "complete", pending: [] });
    });

    it("is not where the windows of Coordinated Sources' own clock could not be shortened", () => {
        const s = open(request);
        reply(s, "primary", run("p", row("other", 30)));
        reply(s, COMPOSITION, run("c", tightenable("sources", 20)), { sources_end: end });
        reply(s, "tighten-selected", null);
        check(s, holds);
        expect(s).toMatchObject({ status: "complete", pending: [] });
    });

    it("is not where the longer run refused the shortened clock of Coordinated Sources twice", () => {
        const s = open(request);
        reply(s, "primary", run("p", row("other", 30)));
        reply(s, COMPOSITION, run("c", tightenable("sources", 20)), { sources_end: end });
        reply(s, "tighten-selected", run("t", row("sources", 10)));
        check(s, short);
        reply(s, "tighten-selected", null);
        expect(check(s, holds)).toBe(20);
        expect(s).toMatchObject({ status: "complete", pending: [] });
        expect(selected(s)).toEqual(["sources", 20]);
    });

    it("is, after the second shortening of Coordinated Sources' clock where that one holds", () => {
        const s = open(request);
        reply(s, "primary", run("p", row("other", 30)));
        reply(s, COMPOSITION, run("c", tightenable("sources", 20)), { sources_end: end });
        reply(s, "tighten-selected", run("t", row("sources", 10)));
        check(s, short);
        reply(s, "tighten-selected", run("t2", row("sources", 15)));
        check(s, holds);
        expect(pending(s)).toEqual([STEP]);
    });

    it.each([{ nested: true }, { exhaustive: true }, { stage: "improve" }, { stage: "find" }] as const)("is not in a search that shortens nothing: %o", more => {
        const s = open({ ...request, ...more });
        while (s.pending.length) {
            const [ticket] = s.pending;
            expect(ticket.id).not.toBe(STEP);
            if (ticket.finished) check(s, holds);
            else reply(s, ticket.id, ticket.id === COMPOSITION ? run("c", tightenable("sources", 20)) : run(ticket.id, row("other", 30)), { sources_end: end });
        }
        expect(s.status).toBe("complete");
    });
});

describe("the clock the step selects", () => {
    it.each(["node", "browser"] as const)("is the one with the fewest wakeups that passes the longer run, on %s", host => {
        const s = own({ host });
        reply(s, STEP, null, { neighbours: [run("a", row("sources", 7)), run("b", row("sources", 5))] });
        // only one longer run is asked for at a time
        expect(pending(s)).toEqual([CHECK_SELECTED_MAKER]);
        expect(check(s, holds)).toBe(5);
        expect(s.status).toBe("complete");
        expect(selected(s)).toEqual(["sources", 5]);
        expect(s.changes).toEqual([{ kind: "neighbour", slot: 2, index: 1 }]);
        // the clock it replaces is of the same strategy and leaves the list
        expect(s.result!.alternatives.map(it => it.ranking.wake_ups_per_minute)).toEqual([30, 5]);
    });

    it("takes the place of Coordinated Sources in the list where another strategy had the selected clock, which stays listed", () => {
        const s = beside();
        reply(s, STEP, null, { neighbours: [run("a", row("sources", 7))] });
        check(s, holds);
        expect(selected(s)).toEqual(["sources", 7]);
        expect(s.result!.alternatives.map(it => [it.id, it.ranking.wake_ups_per_minute])).toEqual([["other", 10], ["sources", 7]]);
    });

    it.each([10, 10.0004, 11])("stays the same at a tie and below a thousandth of a difference: %s", wake_ups => {
        // the ranking alone would put this clock first for its signals
        const better = row("sources", wake_ups);
        const s = own();
        const before = structuredClone(s.runs);
        reply(s, STEP, null, { neighbours: [run("a", { ...better, ranking: { ...better.ranking, signals_per_minute: 0, window_count: 0 } })] });
        expect(s).toMatchObject({ status: "complete", changes: [], neighbours: { outcomes: [{ outcome: "not_fewer" }] } });
        expect(s.runs).toEqual(before);
        expect(selected(s)).toEqual(["sources", 10]);
    });

    it("is the next one where the longer run refuses the first, and the one before the step where it refuses all", () => {
        const neighbours = [run("a", row("sources", 7)), run("b", row("sources", 5))];
        const next = own();
        reply(next, STEP, null, { neighbours });
        expect(check(next, short)).toBe(5);
        expect(check(next, holds)).toBe(7);
        expect(selected(next)).toEqual(["sources", 7]);
        const none = own();
        const before = structuredClone(none.runs);
        reply(none, STEP, null, { neighbours });
        check(none, short);
        // a run without an answer does not say that the clock passes
        check(none, { answer: "none" });
        expect(none.neighbours!.outcomes.map(it => it.outcome)).toEqual(["falls_short", "unanswered"]);
        expect(none).toMatchObject({ status: "complete", changes: [] });
        expect(none.runs).toEqual(before);
        expect(selected(none)).toEqual(["sources", 10]);
    });

    it("is never a clock that is not stable, and says which key of the ranking alone keeps one back", () => {
        const s = own();
        const untried = row("sources", 6);
        reply(s, STEP, null, { neighbours: [run("a", row("sources", 5, { verdict: "no recovery" })),
            run("b", { ...untried, ranking: { ...untried.ranking, recovery_untried: true } })] });
        expect(s.status).toBe("complete");
        expect(s.neighbours!.outcomes).toEqual([{ index: 0, wake_ups: 5, outcome: "not_stable" }, { index: 1, wake_ups: 6, outcome: "ranked_after", reason: "tier" }]);
        expect(selected(s)).toEqual(["sources", 10]);
    });

    it("is the exported one with its close windows merged", () => {
        const s = own();
        reply(s, STEP, null, { neighbours: [{ ...run("a", row("sources", 7)), merged_windows: { 0: row("sources", 6) } }] });
        expect(check(s, holds)).toBe(6);
        expect(selected(s)).toEqual(["sources", 6]);
    });

    it("has a wait the output belt allows, where the search has one", () => {
        const limit = { wait: 2, swing_ticks: 7, through_count: 1, placement: { belt: 1, tiles: 2, sender: "a", receiver: "b", copy: 1, upstream_copy: 2 } };
        const s = open({ ...request, output: { limit, wait: 0 } });
        const at = (it: Row, judged_output_wait: number) => ({ ...it, judged_output_wait });
        reply(s, "primary", run("p", at(row("other", 30), 0)));
        reply(s, COMPOSITION, run("c", at(tightenable("sources", 20), 0)), { sources_end: end });
        reply(s, "tighten-selected", run("t", at(row("sources", 10), 0)));
        check(s, holds);
        expect(s.pending[0].neighbours!.output).toEqual({ limit, wait: 0 });
        reply(s, STEP, null, { neighbours: [run("a", at(row("sources", 5), 2)), run("b", at(row("sources", 7), 0))] });
        expect(check(s, holds)).toBe(7);
        expect(s).toMatchObject({ status: "complete", output: { report: { wait: 0 } } });
    });

    it("takes no answer without the clocks", () => {
        const s = own();
        expect(advance(s, { kind: "reply", ticket: s.pending[0], run: null, work: 1 })).toBe(false);
    });
});

const DOUBLED = "doubled-period";
/** A clock on twice the period with a clock listed after it in its slot. Its own mark lets the step shorten it, and no other tightening */
const doubled = (wake_ups: number, more: Partial<Row> = {}) => row("doubled", wake_ups,
    { doubled_input: { id: "doubled", period: 240, as_built_holds: true, wake_ups, clock_windows: windows } as unknown as NonNullable<Row["doubled_input"]>, ...more });

/** The search of a build with a clock on twice the period, up to the step: "other" has 20 wakeups, and 10 once it is shortened */
function besideDoubled(clock: Row, { more = {}, ends }: { more?: Partial<Request>; ends?: SourcesEnd } = {}): State {
    const s = open({ ...request, tasks: [task(DOUBLED), ...request.tasks], ...more });
    while (s.pending.length && !s.pending.some(it => it.id === STEP)) {
        const { id, finished: checked, input } = s.pending[0];
        if (checked) check(s, holds);
        else if (input) reply(s, id, run("t", row(input.id ?? "other", 10)));
        else if (id === DOUBLED) reply(s, id, { ...run("d", clock), also: [run("d2", row("beside", 40))] });
        else reply(s, id, id === COMPOSITION ? run("c", row("sources", 30)) : run("p", { ...tightenable("other", 20),
            tightenInput: { ...tightenable("other", 20).tightenInput!, id: "other" } }), { sources_end: ends });
    }
    return s;
}
const listed = (s: State) => s.result!.alternatives.map(it => [it.id, it.ranking.wake_ups_per_minute]);

describe("the clock on twice the period that ties with the selected clock before the shortening", () => {
    it("is asked for alone, and beside the settings of Coordinated Sources where there are some", () => {
        const tied = { slot: 1, offset: 0, input: { id: "doubled", period: 240 } };
        const [alone] = besideDoubled(doubled(20)).pending;
        expect(alone).toMatchObject({ id: STEP, neighbours: { selected_wake_ups: 10_000, tied } });
        expect(alone.neighbours).not.toHaveProperty("end");
        expect(besideDoubled(doubled(20), { ends: end }).pending[0].neighbours).toMatchObject({ end, tied });
    });

    it.each<[string, Row, Partial<Request>]>([
        ["has more wakeups", doubled(20.001), {}],
        ["is selected itself, with fewer wakeups", doubled(19), {}],
        ["is selected itself at a tie, by its signals", doubled(20, { ranking: { ...doubled(20).ranking, signals_per_minute: 0 } }), {}],
        ["is not stable", doubled(20, { verdict: "no recovery" }), {}],
        ["may not be shortened", row("doubled", 20), {}],
        ["is in Find", doubled(20), { stage: "find" }],
        ["is in Improve", doubled(20), { stage: "improve" }],
        ["is in a nested search", doubled(20), { nested: true }],
        ["is in an exhaustive search", doubled(20), { exhaustive: true }],
    ])("is not asked for where it %s", (_, clock, more) => {
        const s = besideDoubled(clock, { more });
        expect(s.status).toBe("complete");
        expect(s.receipts.map(it => "ticket" in it && it.ticket.id)).not.toContain(STEP);
        if (clock.ranking.wake_ups_per_minute! < 20 || clock.ranking.signals_per_minute === 0) expect(selected(s)).toEqual(["doubled", clock.ranking.wake_ups_per_minute]);
    });

    it.each(["node", "browser"] as const)("takes its own slot, and the clocks beside it and that of Coordinated Sources stay, on %s", host => {
        const s = besideDoubled(doubled(20), { more: { host }, ends: end });
        reply(s, STEP, null, { neighbours: [run("a", row("sources", 7)), run("e", row("doubled", 5))] });
        expect(check(s, holds)).toBe(5);
        expect(s.changes).toEqual([{ kind: "neighbour", slot: 1, index: 1, offset: 0 }]);
        expect(selected(s)).toEqual(["doubled", 5]);
        expect(listed(s)).toEqual([["other", 10], ["doubled", 5], ["beside", 40], ["sources", 30]]);
    });

    it("gives way to a neighbour of Coordinated Sources with fewer wakeups, and is next where that one falls short", () => {
        const neighbours = [run("a", row("sources", 4)), run("e", row("doubled", 5))];
        const first = besideDoubled(doubled(20), { ends: end });
        reply(first, STEP, null, { neighbours });
        expect(check(first, holds)).toBe(4);
        expect(listed(first)).toEqual([["other", 10], ["doubled", 20], ["beside", 40], ["sources", 4]]);
        const next = besideDoubled(doubled(20), { ends: end });
        reply(next, STEP, null, { neighbours });
        check(next, short);
        expect(check(next, holds)).toBe(5);
        expect(listed(next)).toEqual([["other", 10], ["doubled", 5], ["beside", 40], ["sources", 30]]);
    });

    it("leaves the selected clock and the list as they are where its longer run falls short", () => {
        const s = besideDoubled(doubled(20));
        const before = structuredClone(s.runs);
        reply(s, STEP, null, { neighbours: [run("e", row("doubled", 5))] });
        expect(check(s, short)).toBe(5);
        expect(s).toMatchObject({ status: "complete", changes: [], neighbours: { outcomes: [{ outcome: "falls_short" }] } });
        expect(s.runs).toEqual(before);
        expect(selected(s)).toEqual(["other", 10]);
    });
});

it("puts a host's own clock where the planner put its row", () => {
    const own_runs = [{ signature: "p", alternatives: ["other"] }, null, { signature: "c", alternatives: ["sources"] }];
    const neighbours = [{ signature: "a", alternatives: ["first"] }, { signature: "b", alternatives: ["second"] }];
    const change = { kind: "neighbour", slot: 7, index: 1 } as const;
    expect(followChange({ runs: own_runs, neighbours }, change, it => it, () => 2)).toEqual({ runs: [own_runs[0], null, neighbours[1]] });
    expect(() => followChange({ runs: own_runs }, change, it => it, () => 2)).toThrow("No clock was made");
});

describe("the neighbours that are tried", () => {
    const at = (start: number) => [{ start, end: start + 1 }];
    const arms = [{ id: "in", source: "belt", sink: "press" }, { id: "out", source: "press", sink: "chest" }];
    const parts = [0, 1, 2].map(index => ({ name: String(index), window_cycle_ticks: 20, windows: { in: at(index), out: at(index) } }));
    const groups = partGroups(arms, parts, 20);
    const endWith = (counts: Record<string, number | null>) => sourcesEndOf(parts[0], groups, new Map([["belt", 1], ["press", 0]]),
        choice => counts[`${choice.get("press")}${choice.get("belt")}`]);
    const lowest = (of: SourcesEnd, count = (): number | null => { throw Error("Counted again"); }) => lowestNeighbours(of, count).map(it => [it.source, it.setting, it.wake_ups]);

    it("are the two with the fewest wakeups that hold the long run, with the counts of the search", () => {
        const made = endWith({ 11: null, 21: 8, "00": 7, "02": 9 });
        expect(made.neighbours).toEqual([{ source: "press", setting: 1, wake_ups: null }, { source: "press", setting: 2, wake_ups: 8 },
            { source: "belt", setting: 0, wake_ups: 7 }, { source: "belt", setting: 2, wake_ups: 9 }]);
        expect(lowest(made)).toEqual([["belt", 0, 7], ["press", 2, 8]]);
        expect(JSON.parse(JSON.stringify(made))).toEqual(made);
    });

    it("keep the metered takers of each setting, which the steps after the search read", () => {
        const metered = partGroups(arms, parts.map((part, index) => index === 1 ? { ...part, metered_takers: ["out"] } : part), 20);
        const { groups: kept } = sourcesEndOf(parts[0], metered, new Map([["belt", 0], ["press", 0]]), () => 1);
        expect(kept.map(group => group.choices.map(it => it.parts[0].metered_takers))).toEqual(metered.map(group => group.choices.map(it => it.parts[0].metered_takers)));
        expect(kept[1].choices[1].parts[0].metered_takers).toEqual(["out"]);
    });

    it("are the first in the order of the sources and their settings on equal counts", () => {
        expect(lowest(endWith({ 11: 5, 21: 5, "00": 4.9999, "02": 4.9999 }))).toEqual([["press", 1, 5], ["press", 2, 5]]);
    });

    it("are counted where the search did not", () => {
        expect(lowest(endWith({ 11: 5, 21: 6, "00": 7 }), () => 1)).toEqual([["belt", 2, 1], ["press", 1, 5]]);
    });
});
