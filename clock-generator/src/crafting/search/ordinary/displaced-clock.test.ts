import { describe, expect, it } from "vitest";
import type { SourcesEnd } from "../../candidates/sources-end";
import type { PrescreenedTightening } from "../../generate/tighten-selected-task";
import type { FinishedClock, RatedClockLoss, SelectedClockCheck } from "../../trial/selected-clock-check";
import { byRank } from "../rank";
import { DISPLACED_CLOCK_MAKER, PRE_TIGHTEN_MAKER } from "./displaced-clock";
import { advance, open, ORDINARY_MODEL_VERSION, type Request, type Row, type Run, type State } from "./planner";
import { CHECK_SELECTED_MAKER, followChange } from "./selected-check";

const COMPOSITION = "per-branch";
const TIGHTEN = "tighten-selected";
const STEP = DISPLACED_CLOCK_MAKER;
const NEIGHBOURS = "neighbour-clocks";
const task = (id: string, more = {}) => ({ id, label: id, only_when_needed: false, ...more });
const request: Request = { run: "r", attempt: 1, pass: 0, stage: "default", model: ORDINARY_MODEL_VERSION, data: "d", original: {}, effective: {}, options: {},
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
function reply(s: State, id: string, made: Run | null, more: { sources_end?: SourcesEnd; neighbours?: Run[]; prescreened?: PrescreenedTightening } = {}) {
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

/** Coordinated Sources displaced a clock of 30 wakeups, its own clock is shortened from 20 to 10 and checked, and neighbours run first */
function displaced(primary: Run = run("p", tightenable("other", 30)), more: Partial<Request> = {}, neighbour_runs: Run[] = []): State {
    const s = open({ ...request, ...more });
    reply(s, "primary", primary);
    if (pending(s).includes(PRE_TIGHTEN_MAKER)) reply(s, PRE_TIGHTEN_MAKER, null);
    reply(s, COMPOSITION, run("c", tightenable("sources", 20)), { sources_end: end });
    reply(s, TIGHTEN, run("t", row("sources", 10)));
    expect(check(s, holds)).toBe(10);
    expect(pending(s)).toEqual([NEIGHBOURS]);
    reply(s, NEIGHBOURS, null, { neighbours: neighbour_runs });
    if (neighbour_runs.length > 0 && pending(s).includes(CHECK_SELECTED_MAKER)) check(s, holds);
    return s;
}

describe("the clock that Coordinated Sources displaced", () => {
    it.each(["node", "browser"] as const)("is selected after neighbours where it ends with fewer wakeups, on %s, and both stay listed", host => {
        const s = displaced(undefined, { host });
        expect(s.pending).toMatchObject([{ id: STEP, displaced: { slot: 0, offset: 0 }, input: { wake_ups: 30, fewer_wake_ups_than: 10_000 } }]);
        reply(s, STEP, run("d", row("other", 0)));
        expect(pending(s)).toEqual([CHECK_SELECTED_MAKER]);
        expect(check(s, holds)).toBe(0);
        expect(s.status).toBe("complete");
        expect(selected(s)).toEqual(["other", 0]);
        expect(listed(s)).toEqual([["other", 0], ["sources", 10]]);
        expect(s.changes).toEqual([{ kind: "displaced", slot: 0, offset: 0 }]);
    });

    it.each([
        ["cannot be shortened", null, undefined],
        ["ties on every ranking key", run("d", row("other", 10)), undefined],
        ["is not stable once shortened", run("d", row("other", 5, { verdict: "no recovery" })), undefined],
        ["falls short in the longer run", run("d", row("other", 5)), short],
        ["gets no answer from the longer run", run("d", row("other", 5)), { answer: "none" } as const],
    ])("changes nothing where it %s", (_, made, answer) => {
        const s = displaced();
        const before = structuredClone(s.runs);
        reply(s, STEP, made);
        if (answer) check(s, answer);
        expect(s.runs).toEqual(before);
        expect(s.changes).toEqual([]);
        expect(s.status).toBe("complete");
        expect(selected(s)).toEqual(["sources", 10]);
        expect(listed(s)).toEqual([["other", 30], ["sources", 10]]);
    });

    it("runs neighbours first so a neighbour with equal wakeups and better signals or tier is never blocked by displaced", () => {
        const base = row("sources", 5).ranking;
        // Neighbour reaches 5 wakeups with better signals (50) than displaced (5 wakeups, 100 signals).
        // Running neighbours first ensures the neighbour is selected at 5/50 and displaced (5/100) cannot worsen it.
        const s = displaced(undefined, {}, [run("n", row("sources", 5, { ranking: { ...base, signals_per_minute: 50 } }))]);
        expect(s.pending).toMatchObject([{ id: STEP, input: { fewer_wake_ups_than: 5_001 } }]);
        reply(s, STEP, run("d", row("other", 5, { ranking: { ...base, signals_per_minute: 100 } })));
        expect(s.status).toBe("complete");
        expect(selected(s)).toEqual(["sources", 5]);
        expect(s.result!.alternatives[s.result!.display!].ranking.signals_per_minute).toBe(50);
    });

    it("preserves a displaced contender that ties the winning neighbour on wakeups and beats it on signals, even with prescreened bound", () => {
        const base = row("sources", 5).ranking;
        const prescreened: PrescreenedTightening = { fewest_wake_ups: 5_000 };
        const s = open(request);
        reply(s, "primary", run("p", tightenable("other", 30)));
        reply(s, PRE_TIGHTEN_MAKER, null, { prescreened });
        reply(s, COMPOSITION, run("c", tightenable("sources", 20)), { sources_end: end });
        reply(s, TIGHTEN, run("t", row("sources", 10)));
        check(s, holds);
        reply(s, NEIGHBOURS, null, { neighbours: [run("n", row("sources", 5, { ranking: { ...base, signals_per_minute: 100 } }))] });
        check(s, holds);
        // Bound is 5_001 (<= 5 wakeups), so cached fewest_wake_ups 5_000 is forwarded instead of pruned.
        expect(s.pending).toMatchObject([{ id: STEP, input: { fewer_wake_ups_than: 5_001, prescreened } }]);
        reply(s, STEP, run("d", row("other", 5, { ranking: { ...base, signals_per_minute: 50 } })));
        expect(check(s, holds)).toBe(5);
        expect(s.status).toBe("complete");
        expect(selected(s)).toEqual(["other", 5]);
        expect(s.result!.alternatives[s.result!.display!].ranking.signals_per_minute).toBe(50);
    });

    it("still tries displaced when a neighbour reaches 0 wakeups with worse signals (e.g. deeper search)", () => {
        const base = row("sources", 0).ranking;
        const s = open({ ...request, deeper: true });
        reply(s, "primary", run("p", tightenable("other", 30)));
        reply(s, COMPOSITION, run("c", tightenable("sources", 20)), { sources_end: end });
        reply(s, TIGHTEN, run("t", row("sources", 10)));
        check(s, holds);
        reply(s, NEIGHBOURS, null, { neighbours: [run("n", row("sources", 0, { ranking: { ...base, signals_per_minute: 100 } }))] });
        check(s, holds);
        expect(s.pending).toMatchObject([{ id: STEP, input: { fewer_wake_ups_than: 1 } }]);
        reply(s, STEP, run("d", row("other", 0, { ranking: { ...base, signals_per_minute: 50 } })));
        expect(check(s, holds)).toBe(0);
        expect(s.status).toBe("complete");
        expect(selected(s)).toEqual(["other", 0]);
        expect(s.result!.alternatives[s.result!.display!].ranking.signals_per_minute).toBe(50);
    });

    it.each<[string, Partial<Row["ranking"]>, Partial<Row["ranking"]>]>([
        ["tier (runs_fast worse)", { runs_fast: 0.0005 }, {}],
        ["wakeups (higher)", { wake_ups_per_minute: 12 }, { wake_ups_per_minute: 10 }],
        ["signals (higher)", { wake_ups_per_minute: 10, signals_per_minute: 200 }, { wake_ups_per_minute: 10, signals_per_minute: 100 }],
        ["recovery_ticks (slower)", { wake_ups_per_minute: 10, signals_per_minute: 100, recovery_ticks: 500 }, { wake_ups_per_minute: 10, signals_per_minute: 100, recovery_ticks: 200 }],
        ["legacy recovery_window_cycles (slower)", { wake_ups_per_minute: 10, signals_per_minute: 100, recovery_window_cycles: 5 }, { wake_ups_per_minute: 10, signals_per_minute: 100, recovery_window_cycles: 2 }],
        ["period (longer)", { wake_ups_per_minute: 10, signals_per_minute: 100, recovery_ticks: 200, window_cycle_ticks: 240 }, { wake_ups_per_minute: 10, signals_per_minute: 100, recovery_ticks: 200, window_cycle_ticks: 120 }],
        ["window_count (more)", { wake_ups_per_minute: 10, signals_per_minute: 100, recovery_ticks: 200, window_cycle_ticks: 120, window_count: 5 }, { wake_ups_per_minute: 10, signals_per_minute: 100, recovery_ticks: 200, window_cycle_ticks: 120, window_count: 2 }],
        ["exact tie on all keys", { wake_ups_per_minute: 10, signals_per_minute: 100, recovery_ticks: 200, window_cycle_ticks: 120, window_count: 2 }, { wake_ups_per_minute: 10, signals_per_minute: 100, recovery_ticks: 200, window_cycle_ticks: 120, window_count: 2 }],
    ])("is never worse than without the displaced step on %s", (_name, displaced_patch, incumbent_patch) => {
        const make = (with_displaced: boolean) => {
            const s = open(request);
            reply(s, "primary", run("p", tightenable("other", 30)));
            reply(s, PRE_TIGHTEN_MAKER, null);
            reply(s, COMPOSITION, run("c", tightenable("sources", 20)), { sources_end: end });
            const inc = row("sources", 10, { ranking: { ...row("sources", 10).ranking, ...incumbent_patch } });
            reply(s, TIGHTEN, run("t", inc));
            check(s, holds);
            reply(s, NEIGHBOURS, null, { neighbours: [] });
            const cand = with_displaced ? run("d", row("other", displaced_patch.wake_ups_per_minute ?? 10,
                { ranking: { ...row("other", 10).ranking, ...displaced_patch } })) : null;
            reply(s, STEP, cand);
            if (pending(s).includes(CHECK_SELECTED_MAKER)) check(s, holds);
            return s.result!.alternatives[s.result!.display!];
        };
        const without = make(false);
        const with_step = make(true);
        expect(byRank(with_step.ranking, without.ranking)).toBeLessThanOrEqual(0);
        expect(with_step.id).toBe("sources");
    });

    it.each([
        ["signals (fewer)", { wake_ups_per_minute: 5, signals_per_minute: 50 }, { wake_ups_per_minute: 5, signals_per_minute: 100 }],
        ["recovery_ticks (faster)", { wake_ups_per_minute: 5, signals_per_minute: 100, recovery_ticks: 100 }, { wake_ups_per_minute: 5, signals_per_minute: 100, recovery_ticks: 200 }],
        ["legacy recovery_window_cycles (faster)", { wake_ups_per_minute: 5, signals_per_minute: 100, recovery_window_cycles: 1 }, { wake_ups_per_minute: 5, signals_per_minute: 100, recovery_window_cycles: 3 }],
        ["period (shorter)", { wake_ups_per_minute: 5, signals_per_minute: 100, recovery_ticks: 200, window_cycle_ticks: 60 }, { wake_ups_per_minute: 5, signals_per_minute: 100, recovery_ticks: 200, window_cycle_ticks: 120 }],
        ["window_count (fewer)", { wake_ups_per_minute: 5, signals_per_minute: 100, recovery_ticks: 200, window_cycle_ticks: 120, window_count: 1 }, { wake_ups_per_minute: 5, signals_per_minute: 100, recovery_ticks: 200, window_cycle_ticks: 120, window_count: 4 }],
    ])("takes displaced when it ties a winning neighbour on wakeups and strictly improves %s", (_name, displaced_patch, incumbent_patch) => {
        const s = open(request);
        reply(s, "primary", run("p", tightenable("other", 30)));
        reply(s, PRE_TIGHTEN_MAKER, null);
        reply(s, COMPOSITION, run("c", tightenable("sources", 20)), { sources_end: end });
        reply(s, TIGHTEN, run("t", row("sources", 10)));
        check(s, holds);
        const nb = row("sources", 5, { ranking: { ...row("sources", 5).ranking, ...incumbent_patch } });
        reply(s, NEIGHBOURS, null, { neighbours: [run("n", nb)] });
        check(s, holds);
        const cand = row("other", 5, { ranking: { ...row("other", 5).ranking, ...displaced_patch } });
        reply(s, STEP, run("d", cand));
        expect(check(s, holds)).toBe(5);
        expect(s.result!.alternatives[s.result!.display!].id).toBe("other");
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
        reply(s, PRE_TIGHTEN_MAKER, null);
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
        reply(s, PRE_TIGHTEN_MAKER, null);
        reply(s, COMPOSITION, run("c", tightenable("sources", 30)), { sources_end: end });
        reply(s, TIGHTEN, run("t", tightenable("other", 10)));
        check(s, holds);
        expect(pending(s)).toEqual([NEIGHBOURS]);
    });

    it("is not tried where the selected clock has no wakeups, or where none from before is stable", () => {
        const none = open(request);
        reply(none, "primary", run("p", tightenable("other", 30)));
        reply(none, PRE_TIGHTEN_MAKER, null);
        reply(none, COMPOSITION, run("c", row("sources", 0)));
        check(none, holds);
        expect(none.status).toBe("complete");
        const s = displaced(run("p", tightenable("other", 30, { verdict: "no recovery" })));
        expect(s.status).toBe("complete");
    });

    it.each([{ nested: true }, { exhaustive: true }, { stage: "improve" }, { stage: "find" }] as const)("is not tried in a search that shortens nothing: %o", more => {
        const s = open({ ...request, ...more });
        while (s.pending.length) {
            const [ticket] = s.pending;
            expect(ticket.id).not.toBe(STEP);
            expect(ticket.id).not.toBe(PRE_TIGHTEN_MAKER);
            if (ticket.finished) check(s, holds);
            else reply(s, ticket.id, ticket.id === COMPOSITION ? run("c", tightenable("sources", 20)) : run(ticket.id, tightenable("other", 30)), { sources_end: end });
        }
        expect(s.status).toBe("complete");
    });

    it("skips pre-tighten and runs Coordinated Sources when deeper is requested, even if a primary clock has 0 wakeups", () => {
        const s = open({ ...request, deeper: true });
        reply(s, "primary", run("p", row("other", 0)));
        expect(pending(s)).toEqual([COMPOSITION]);
        reply(s, COMPOSITION, run("c", row("sources", 0)), { sources_end: end });
        expect(check(s, holds)).toBe(0);
        expect(s.status).toBe("complete");
        expect(s.omissions.map(it => it.id)).not.toContain(COMPOSITION);
    });

    it("takes no late answer after a cancel", () => {
        const s = displaced();
        const [ticket] = s.pending;
        expect(advance(s, { kind: "cancel" })).toBe(true);
        expect(advance(s, { kind: "reply", ticket, run: run("d", row("other", 0)), work: 1 })).toBe(false);
        expect(s).toMatchObject({ status: "cancelled", pending: [] });
    });
});

describe("pre-composition shortening and zero-wakeup composition skip", () => {
    it("defers Coordinated Sources when pre-tighten confirms and checks a 0-wakeup clock", () => {
        const s = open(request);
        reply(s, "primary", run("p", tightenable("other", 30)));
        expect(pending(s)).toEqual([PRE_TIGHTEN_MAKER]);
        reply(s, PRE_TIGHTEN_MAKER, run("pt", row("other", 0)));
        expect(pending(s)).toEqual([CHECK_SELECTED_MAKER]);
        expect(check(s, holds)).toBe(0);
        expect(s.status).toBe("complete");
        expect(selected(s)).toEqual(["other", 0]);
        expect(s.omissions).toContainEqual({ id: COMPOSITION, reason: "zero-wakeups", status: "deferred" });
    });

    it("runs Coordinated Sources if the pre-tightened 0-wakeup clock fails its longer check", () => {
        const s = open(request);
        reply(s, "primary", run("p", tightenable("other", 30)));
        reply(s, PRE_TIGHTEN_MAKER, run("pt", row("other", 0)));
        expect(check(s, short)).toBe(0);
        expect(pending(s)).toEqual([COMPOSITION]);
        expect(s.omissions.map(it => it.id)).not.toContain(COMPOSITION);
        reply(s, COMPOSITION, run("c", row("sources", 5)));
        expect(check(s, holds)).toBe(5);
        expect(pending(s)).toEqual([STEP]);
        reply(s, STEP, null);
        expect(s.status).toBe("complete");
        expect(selected(s)).toEqual(["sources", 5]);
    });

    it("runs Coordinated Sources if an already-0-wakeup clock fails its longer check", () => {
        const s = open(request);
        reply(s, "primary", run("p", row("zero", 0)));
        expect(pending(s)).toEqual([CHECK_SELECTED_MAKER]);
        expect(check(s, short)).toBe(0);
        expect(pending(s)).toEqual([COMPOSITION]);
        reply(s, COMPOSITION, run("c", row("sources", 5)));
        expect(check(s, holds)).toBe(5);
        expect(selected(s)).toEqual(["sources", 5]);
    });

    it("runs Coordinated Sources if an already-0-wakeup clock gets no answer from its longer check", () => {
        const s = open(request);
        reply(s, "primary", run("p", row("zero", 0)));
        expect(pending(s)).toEqual([CHECK_SELECTED_MAKER]);
        expect(check(s, { answer: "none" })).toBe(0);
        expect(pending(s)).toEqual([COMPOSITION]);
        expect(s.omissions.map(it => it.id)).not.toContain(COMPOSITION);
        reply(s, COMPOSITION, run("c", row("sources", 5)));
        expect(s.status).toBe("complete");
    });

    it("runs Coordinated Sources if an already-0-wakeup clock has no finished longer check", () => {
        const s = open(request);
        reply(s, "primary", run("p", row("zero", 0, { finished: undefined })));
        expect(pending(s)).toEqual([COMPOSITION]);
        expect(s.omissions.map(it => it.id)).not.toContain(COMPOSITION);
    });

    it.each<[string, Partial<Row["ranking"]>]>([
        ["rounded (tier 1)", { runs_fast: 0.0005 }],
        ["recovery untried (tier 2)", { recovery_untried: true }],
    ])("does not defer Coordinated Sources for a 0-wakeup clock outside tier 0 (%s)", (_label, patch) => {
        const s = open(request);
        reply(s, "primary", run("p", row("non_tier0", 0, { ranking: { ...row("non_tier0", 0).ranking, ...patch } })));
        expect(pending(s)).toEqual([COMPOSITION]);
        expect(s.omissions.map(it => it.id)).not.toContain(COMPOSITION);
    });

    it("skips displaced without re-screening when prescreened bound cannot beat the post-neighbours winner", () => {
        const s = open(request);
        reply(s, "primary", run("p", tightenable("other", 30)));
        reply(s, PRE_TIGHTEN_MAKER, null, { prescreened: { fewest_wake_ups: 15_000 } });
        reply(s, COMPOSITION, run("c", tightenable("sources", 20)), { sources_end: end });
        reply(s, TIGHTEN, run("t", row("sources", 10)));
        check(s, holds);
        reply(s, NEIGHBOURS, null, { neighbours: [] });
        expect(s.status).toBe("complete");
        expect(selected(s)).toEqual(["sources", 10]);
    });

    it("forwards prescreened checkpoints to displaced when their bound is below the post-neighbours winner", () => {
        const prescreened: PrescreenedTightening = { fewest_wake_ups: 5_000 };
        const s = open(request);
        reply(s, "primary", run("p", tightenable("other", 30)));
        reply(s, PRE_TIGHTEN_MAKER, null, { prescreened });
        reply(s, COMPOSITION, run("c", tightenable("sources", 20)), { sources_end: end });
        reply(s, TIGHTEN, run("t", row("sources", 10)));
        check(s, holds);
        reply(s, NEIGHBOURS, null, { neighbours: [] });
        expect(s.pending).toMatchObject([{ id: STEP, input: { prescreened } }]);
    });

    it("keeps a carried held clock in improve while still running Coordinated Sources, and falls back to held if a better clock fails its check", () => {
        const held_row = row("other", 0, { finished: undefined, ranking: { ...row("other", 0).ranking, signals_per_minute: 50 } });
        const deeper_request: Request = {
            ...request,
            host: "browser",
            deeper: true,
            held: { run: run("held", held_row), source_task: "primary" },
        };
        const s = open(deeper_request);
        expect(s.request.stage).toBe("improve");
        reply(s, "primary", run("p", row("other", 30)));
        expect(pending(s)).toEqual([COMPOSITION]);
        // Coordinated Sources finds a strictly better 0-wakeup clock (fewer signals), which fails its longer check.
        const better = row("sources", 0, { ranking: { ...row("sources", 0).ranking, signals_per_minute: 30 } });
        reply(s, COMPOSITION, run("c", better));
        expect(pending(s)).toEqual(["check-selected"]);
        check(s, short);
        expect(s.status).toBe("complete");
        expect(selected(s)).toEqual(["other", 0]);
        expect(s.result?.alternatives.map(it => it.id)).toEqual(["sources", "other"]);
    });

    it("prefers a strictly better checked clock over held in improve", () => {
        const held_row = row("other", 0, { finished: undefined, ranking: { ...row("other", 0).ranking, signals_per_minute: 50 } });
        const deeper_request: Request = {
            ...request,
            host: "browser",
            deeper: true,
            held: { run: run("held", held_row), source_task: "primary" },
        };
        const s = open(deeper_request);
        reply(s, "primary", run("p", row("other", 30)));
        const better = row("sources", 0, { ranking: { ...row("sources", 0).ranking, signals_per_minute: 30 } });
        reply(s, COMPOSITION, run("c", better));
        check(s, holds);
        expect(s.status).toBe("complete");
        expect(selected(s)).toEqual(["sources", 0]);
    });

    it("still keeps a carried held clock when primary makes no clock", () => {
        const held_row = row("swings", 0, { finished: undefined });
        const s = open({
            ...request,
            host: "browser",
            deeper: true,
            tasks: [task("swings-1"), task(COMPOSITION, { coordinated_sources: true })],
            held: { run: run("held", held_row), source_task: "swings-1", modified: true },
        });
        reply(s, "primary", null);
        reply(s, "swings-1", run("sw", row("swings", 30)));
        reply(s, COMPOSITION, run("c", row("sources", 15)));
        expect(s.status).toBe("complete");
        expect(selected(s)).toEqual(["swings", 0]);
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
