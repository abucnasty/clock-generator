import { describe, expect, it } from "vitest";
import type { SourcesEnd } from "../../candidates/sources-end";
import type { FinishedClock, RatedClockLoss, SelectedClockCheck } from "../../trial/selected-clock-check";
import { advance, open, type Request, type Row, type Run, type State } from "./planner";
import { CHECK_SELECTED_MAKER, followChange } from "./selected-check";

const COMPOSITION = "per-branch";
const TIGHTEN = "tighten-selected";
const STEP = "displaced-clock";
const NEIGHBOURS = "neighbour-clocks";
const task = (id: string, more = {}) => ({ id, label: id, only_when_needed: false, ...more });
const request: Request = { run: "r", attempt: 1, pass: 0, stage: "default", model: "ordinary-v1", data: "d", original: {}, effective: {}, options: {},
    tasks: [task(COMPOSITION, { coordinated_sources: true })], cycle: 120, deeper: false, exhaustive: false };
const row = (id: string, wake_ups: number, more: Partial<Row> = {}): Row => ({
    id, label: id, origin: id, lineage: [], verdict: "stable", assessment: { holds: true },
    finished: { expected_output_items: wake_ups, counter: { ticks: 120, scale: 1 }, swings: { id } } as unknown as FinishedClock,
    ranking: { meets_target_rate: true, rate_off_target: 0, holds_expected_output: true, wake_ups_per_minute: wake_ups, window_count: 1 },
    qualification: { qualifies: true, labels: [] }, ...more,
});
const tightenable = (id: string, wake_ups: number, more: Partial<Row> = {}) => row(id, wake_ups, { ...more,
    tightenInput: { period: 120, as_built_holds: true, wake_ups, clock_windows: { [id]: [{ start: 0, end: 3 }] } } as unknown as NonNullable<Row["tightenInput"]> });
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
const listed = (s: State) => s.result!.alternatives.map(it => [it.id, it.ranking.wake_ups_per_minute]);
const selected = (s: State) => listed(s)[s.result!.display!];

/** Coordinated Sources displaced a clock of 30 wakeups, and its own clock is shortened from 20 to 10 and checked */
function displaced(primary: Run = run("p", tightenable("other", 30)), more: Partial<Request> = {}): State {
    const s = open({ ...request, ...more });
    reply(s, "primary", primary);
    reply(s, COMPOSITION, run("c", tightenable("sources", 20)), { sources_end: end });
    reply(s, TIGHTEN, run("t", row("sources", 10)));
    expect(check(s, holds)).toBe(10);
    return s;
}

describe("the clock that Coordinated Sources displaced", () => {
    it.each(["node", "browser"] as const)("is selected where it ends with fewer wakeups, on %s, and both stay listed", host => {
        const s = displaced(undefined, { host });
        expect(s.pending).toMatchObject([{ id: STEP, displaced: { slot: 0, offset: 0 }, input: { wake_ups: 30, fewer_wake_ups_than: 10_000 } }]);
        reply(s, STEP, run("d", row("other", 0)));
        expect(pending(s)).toEqual([CHECK_SELECTED_MAKER]);
        expect(check(s, holds)).toBe(0);
        // no clock can have fewer than none, so no neighbour is tried
        expect(s.status).toBe("complete");
        expect(selected(s)).toEqual(["other", 0]);
        expect(listed(s)).toEqual([["other", 0], ["sources", 10]]);
        expect(s.changes).toEqual([{ kind: "displaced", slot: 0, offset: 0 }]);
    });

    it.each([
        ["cannot be shortened", null, undefined],
        ["ends with as many wakeups", run("d", row("other", 10)), undefined],
        ["is not stable once shortened", run("d", row("other", 5, { verdict: "no recovery" })), undefined],
        ["falls short in the longer run", run("d", row("other", 5)), short],
        ["gets no answer from the longer run", run("d", row("other", 5)), { answer: "none" } as const],
    ])("changes nothing where it %s, and the neighbours are tried as before", (_, made, answer) => {
        const s = displaced();
        const before = structuredClone(s.runs);
        reply(s, STEP, made);
        if (answer) check(s, answer);
        expect(s.runs).toEqual(before);
        expect(s.changes).toEqual([]);
        expect(s.pending).toMatchObject([{ id: NEIGHBOURS, neighbours: { selected_wake_ups: 10_000 } }]);
        expect(s.pending[0].neighbours!.beside).toBeUndefined();
        reply(s, NEIGHBOURS, null, { neighbours: [] });
        expect(selected(s)).toEqual(["sources", 10]);
        expect(listed(s)).toEqual([["other", 30], ["sources", 10]]);
    });

    it("is what the neighbours have to beat once it is selected", () => {
        const s = displaced();
        reply(s, STEP, run("d", row("other", 5)));
        check(s, holds);
        expect(s.pending).toMatchObject([{ id: NEIGHBOURS, neighbours: { selected_wake_ups: 5_000, beside: {} } }]);
        reply(s, NEIGHBOURS, null, { neighbours: [run("n", row("sources", 3))] });
        check(s, holds);
        expect(selected(s)).toEqual(["sources", 3]);
        expect(listed(s)).toEqual([["other", 5], ["sources", 3]]);
    });

    it("is the best stable one from before, and leaves the others of its run as they were", () => {
        const s = displaced({ ...run("p", tightenable("unstable", 1, { verdict: "unstable", ranking: { ...row("", 1).ranking, meets_target_rate: false } }), tightenable("worse", 40)),
            also: [run("child", tightenable("other", 30))] });
        expect(s.pending).toMatchObject([{ id: STEP, displaced: { slot: 0, offset: 2 }, input: { wake_ups: 30 } }]);
        reply(s, STEP, run("d", row("other", 0)));
        check(s, holds);
        expect(listed(s)).toEqual([["unstable", 1], ["worse", 40], ["other", 0], ["sources", 10]]);
    });

    it("is shortened where the clock of Coordinated Sources is refused in both of its longer runs", () => {
        const s = open(request);
        reply(s, "primary", run("p", tightenable("other", 30)));
        reply(s, COMPOSITION, run("c", tightenable("sources", 20)));
        reply(s, TIGHTEN, null);
        expect(check(s, short)).toBe(20);
        expect(check(s, holds)).toBe(30);
        expect(s.pending).toMatchObject([{ id: STEP, input: { fewer_wake_ups_than: 30_000 } }]);
        reply(s, STEP, run("d", row("other", 5)));
        check(s, holds);
        expect(selected(s)).toEqual(["other", 5]);
    });

    it("is not shortened a second time where it had the selected clock itself", () => {
        const s = open(request);
        reply(s, "primary", run("p", tightenable("other", 20)));
        reply(s, COMPOSITION, run("c", tightenable("sources", 30)), { sources_end: end });
        reply(s, TIGHTEN, run("t", tightenable("other", 10)));
        check(s, holds);
        expect(pending(s)).toEqual([NEIGHBOURS]);
    });

    it("is not tried where the selected clock has no wakeups, or where none from before is stable", () => {
        const none = open(request);
        reply(none, "primary", run("p", tightenable("other", 30)));
        reply(none, COMPOSITION, run("c", row("sources", 0)));
        check(none, holds);
        expect(none.status).toBe("complete");
        expect(pending(displaced(run("p", tightenable("other", 30, { verdict: "no recovery" }))))).toEqual([NEIGHBOURS]);
    });

    it.each([{ nested: true }, { exhaustive: true }, { stage: "improve" }, { stage: "find" }] as const)("is not tried in a search that shortens nothing: %o", more => {
        const s = open({ ...request, ...more });
        while (s.pending.length) {
            const [ticket] = s.pending;
            expect(ticket.id).not.toBe(STEP);
            if (ticket.finished) check(s, holds);
            else reply(s, ticket.id, ticket.id === COMPOSITION ? run("c", tightenable("sources", 20)) : run(ticket.id, tightenable("other", 30)), { sources_end: end });
        }
        expect(s.status).toBe("complete");
    });

    it("takes no late answer after a cancel", () => {
        const s = displaced();
        const [ticket] = s.pending;
        expect(advance(s, { kind: "cancel" })).toBe(true);
        expect(advance(s, { kind: "reply", ticket, run: run("d", row("other", 0)), work: 1 })).toBe(false);
        expect(s).toMatchObject({ status: "cancelled", pending: [] });
    });
});

it("puts a host's own clock where the planner put its row", () => {
    const own = [null, { signature: "p", alternatives: [{ id: "a", of: "host" }, { id: "b", of: "host" }] }];
    const made = { signature: "d", alternatives: [{ id: "b", of: "step" }] };
    const change = { kind: "displaced", slot: 7, offset: 1 } as const;
    expect(followChange({ runs: own, displaced: made }, change, it => it, () => 1).runs)
        .toEqual([null, { signature: "d", alternatives: [{ id: "a", of: "host" }, { id: "b", of: "step" }] }]);
    expect(() => followChange({ runs: own }, change, it => it, () => 1)).toThrow("was not made");
});
