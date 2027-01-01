import type { AsBuiltStabilityCheck } from "../assessment";
import { describe, expect, it, vi } from "vitest";
import { acceptsTightenedClock, runTightenSelectedTask, tightenSelectedInputOf } from "../alternatives/alternatives-tasks";
import { type ClockAlternative } from "../alternatives/alternatives-types";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { ConfigSchema } from "../../config/schema";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { fuelRoomTicks, laneHandRoomTicks, type SerializableClockWindows } from "../clock/clock";
import { test_config_paths } from "../../../tests/configs/paths";
import { quiet } from "../generate-blueprint-test-helpers";
import { blueprintFileFor, splitClockWindows } from "../installation";
import { encodeBlueprintFileBrowser } from "../../blueprints/serde-browser";
import { Duration, OpenRange } from "../../data-types";
import { itemRef, recipeRef } from "../../data/item-ref";
import { FactorioInserterState as State } from "../../state/factorio-state-names";
import * as proposals from "./tighten-verified-clock-proposals";
import * as tightening from "./tighten-verified-clock";
import * as checks from "../trial/trial-as-built";
import * as trials from "../trial/trial";
import * as wakeLedger from "../wake-ups/wake-ledger";
import * as wakeUpsFromStarts from "../wake-ups/wake-ups-from-starts";
import type { InserterHandSeries, StockRecording } from "../wake-ups/machine-stock";
import type { InserterCounters } from "../wake-ups/inserter-counters";
import { clockWindowsOf, rangesOfWindowPart, windowRangesOf } from "../run-log/timetable";
import * as unclocked from "../plan/unclocked-run";
import { editedGroupsHoldMargin, marginOf, preTightenInPasses, tightenInPasses, tightenVerifiedClock } from "./tighten-verified-clock";
import { canCloseWindow, hasLateOpenings, withLateOpenings, proposeTightenedWindows, repeatClassesOf } from "./tighten-verified-clock-proposals";
import { costKey } from "../search";
import { screenTightening } from "../search/ordinary/tightening";
import { replaceAlternativeInRuns, type TightenSelectedInput } from "./tighten-selected-task";
import * as trialCore from "../trial/trial-core";
import * as trialLongRun from "../trial/trial-long-run";
import * as unclockedRunBuild from "../plan/unclocked-run-build";
import * as unclockedRunTypes from "../plan/unclocked-run-types";

/** The tightening's screen is the check that discards on cost after its long run */
const isTighteningScreen = (through: unknown): through is (wakeups: number, run: checks.AsBuiltRun) => boolean => typeof through === "function";

const trace = (held: number[]): InserterHandSeries => ({
    inserter_id: "inserter:1", held, held_item: [], status: [],
    factorio_state: held.map(() => State.WORKING),
});

/** A hand series over three periods whose windows open on a sleep, pick up on its last tick and the next, and close asleep. */
function sleepySeries(inserter_id: string, period: number, ranges: readonly { start: number; end: number }[],
    opening_sleep = 2, held_at: readonly number[] = []): InserterHandSeries {
    const series = { ...trace(Array<number>(3 * period).fill(0)), inserter_id };
    for (let tick = 0; tick < series.held.length; tick++) {
        const phase = tick % period;
        const window = ranges.find(it => it.start <= phase && phase <= it.end);
        series.factorio_state[tick] = window === undefined ? State.DISABLED_BY_CONTROL_BEHAVIOR
            : phase < window.start + opening_sleep || phase === window.end ? State.WAITING_FOR_SOURCE_ITEMS : State.WORKING;
        if (window !== undefined && (phase === window.start + opening_sleep || phase === window.start + opening_sleep + 1)) {
            series.held[tick] = 1;
        }
        if (held_at.includes(phase)) series.held[tick] = 1;
    }
    return series;
}

const ledgerRow = (inserter_id: string, input = { machine: 1, inserter: 0 }) => ({
    inserter_id, input: { belt: 0, ...input }, output: { machine: 0, inserter: 0, belt: 0 }, ghost: { input: 0, output: 0 }, empty_hand_enabled_ticks: { pickup: 0, rest: 0 },
});

const wakeUpsOf = (ticks: number, wake_ups_per_minute: number) =>
    ({ ticks, wake_ups_per_minute, uncounted_per_minute: { "arm away": 0 }, inserters: [], true_starts_unknown: [] });

const coordinatedSelected = (period: number, clock_windows: SerializableClockWindows, wake_ups: number,
    wired_inserters: number[]): TightenSelectedInput => ({
    id: "coordinated_sources", maker: "coordinated-sources", label: "", description: "", verdict: "stable", belt: null,
    period, clock_windows, wake_ups, as_built_holds: true,
    used_lcm: 1, used_terminal_swing_count: 1, fuel_hand_room_ticks: {}, wired_inserters,
    disturbance_trial: null, shared_lane_losses: undefined,
    strategy: {
        id: null, tuning_method: null, output_swings: 1, routing: { router: "coordinated_sources" },
        settings: { output_count: { kind: "output_swings", count: 1 }, window_cycle: [], belt_pickups: [] },
    },
} as TightenSelectedInput);

const holdingShifts = () => vi.spyOn(trialCore, "runClockOnBuild").mockImplementation(() =>
    ({ stability_check: { holds: true } }) as ReturnType<typeof trialCore.runClockOnBuild>);

/** Export stubs that put the windows they get on a clock with these decider groups. */
function stubExport(period: number, deciders: number[][]) {
    const plan = vi.spyOn(unclockedRunBuild, "unclockedRun").mockImplementation(() =>
        ({ run: { duration: { ticks: period }, stability_check: {} } }) as unknown as ReturnType<typeof unclockedRunBuild.unclockedRun>);
    const clock = vi.spyOn(unclocked, "clockOfPlan").mockImplementation(() => ({}) as ReturnType<typeof unclocked.clockOfPlan>);
    const exported = vi.spyOn(unclocked, "exportClock").mockImplementation((_plan, _clock, windows) => ({
        clock_windows: windowRangesOf(windows), schedule: { inserter_combinators: deciders.map(inserter_ids => ({ inserter_ids: [...inserter_ids] })) },
    }) as unknown as ReturnType<typeof unclocked.exportClock>);
    return [plan, clock, exported];
}

describe("closing-edge proposals", () => {
    it("keeps both segments of a wrapped window attached to its true closing edge", () => {
        const windows = clockWindowsOf([{ start: 0, end: 5 }, { start: 9, end: 11 }, { start: 19, end: 23 }], 24);
        expect(windows).toEqual([{ start: 9, ticks: 3 }, { start: 19, ticks: 11 }]);
        expect(rangesOfWindowPart(windows[1], 0, 8, 24))
            .toEqual([{ start: 19, end: 23 }, { start: 0, end: 3 }]);
    });

    it("refuses the automation science closing edge without enough hand room", () => {
        // Clock positions 48, 49 and 50 carry 0, 4 and 8 items in the unsafe trace.
        const recorded = trace([0, 8, 16, 0, 0, 0, 0, 4, 8, 12]);
        expect(canCloseWindow(recorded, 1, 8, true, 4)).toBe(false);
        expect(canCloseWindow(recorded, 1, 7, true, 4)).toBe(true);
    });

    it("rejects the first partial stack taken on the same tick as an actual belt switch-off", () => {
        const recorded = trace([0, 8, 16, 0, 0, 4, 4]);
        recorded.factorio_state[5] = State.DISABLED_BY_CONTROL_BEHAVIOR;
        recorded.at_pickup = [false, true, true, false, false, true, false];
        expect(canCloseWindow(recorded, 1, 5, true, 0)).toBe(false);
    });

    it("still refuses an interrupted pickup on a two-lane same-item belt with no extra hand room", async () => {
        const sample = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
        const config = { ...sample, belts: sample.belts.map(belt => ({
            ...belt, lanes: [belt.lanes[0], belt.lanes[0]],
        })) } as typeof sample;
        const belt_input = config.inserters.find(it => it.source.type === "belt")!;
        const room = laneHandRoomTicks(createEntityRegistryFromConfig(config)).get(`inserter:${belt_input.id}`) ?? 0;
        expect(room).toBe(0);
        expect(canCloseWindow(trace([0, 8, 16, 0, 0, 0, 0, 4, 8, 12]), 1, 8, true, room)).toBe(false);
    });
});

describe("zero-wake tightening", () => {
    it.each([
        { source: "machine", held_at_close: 1, margin: false, reason: "a hand still holding an item at the second edited close" },
        { source: "machine", held_at_close: 0, margin: true, reason: "a failed one-tick margin" },
        { source: "belt", held_at_close: 0, margin: true, reason: "a failed one-tick margin" },
    ])("rejects a $source input with $reason", async ({ source, held_at_close, margin }) => {
        const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
        const index = config.inserters.findIndex(it => it.source.type === source);
        const inserter_id = config.inserters[index].id ?? index + 1;
        const id = `inserter:${inserter_id}`;
        const period = 24;
        const windows = [{ start: 1, end: 8 }, { start: 12, end: 19 }];
        const stockAt = (trim: number, held_at_second_close: number) => {
            const series = { ...trace(Array<number>(2 * period).fill(0)), inserter_id: id };
            for (let tick = 0; tick < series.held.length; tick++) {
                const phase = tick % period;
                const window = windows.find(it => it.start <= phase && phase <= it.end - trim);
                series.factorio_state[tick] = window === undefined ? State.DISABLED_BY_CONTROL_BEHAVIOR
                    : phase === window.end ? State.WAITING_FOR_SOURCE_ITEMS : State.WORKING;
                if (phase === 2 || phase === 13) series.held[tick] = 1;
                if (phase === windows[1].end - trim + 1) series.held[tick] = held_at_second_close;
            }
            return { ticks: series.held.length, machines: [], inserters: [series] };
        };
        const stock = stockAt(0, 0);
        const check = { holds: true, actual_output_items: 16, start_phases_checked: 1, first_judged_tick: period };
        const zero = { ...check, wake_ups: wakeUpsOf(period, 0) };
        const trial_result = {} as checks.AsBuiltRun["result"];
        const closing = (trim: number) => windows.map(it => ({ start: it.start, end: it.end - trim }));
        const matches = (ranges: ReturnType<typeof windowRangesOf>, trim: number) =>
            JSON.stringify(ranges[id]) === JSON.stringify(closing(trim));
        const replay = vi.spyOn(checks, "verifiedCheck").mockImplementation((_kind, _, ranges, ...rest) => {
            const holds = matches(windowRangesOf(ranges), 1) && isTighteningScreen(rest.at(-1));
            return { result: trial_result, check: { ...zero, holds }, stock: stockAt(holds ? 1 : 2, holds ? held_at_close : 0) };
        });
        const ledger = vi.spyOn(wakeLedger, "ledgerOfStock").mockReturnValue({
            from_tick: period, to_tick: stock.ticks, ticks: period, wake_ups: 1, wake_ups_per_minute: 150,
            rows: [ledgerRow(id)],
        });
        try {
            expect(tightenVerifiedClock({ config, selected: coordinatedSelected(period, { [id]: windows }, 150, [inserter_id]),
                options: {}, logger: quiet, recorded: { stock, check } })).toBeNull();
            expect(replay.mock.calls.some(([, , ranges]) => matches(windowRangesOf(ranges), 1))).toBe(true);
            const proofs = replay.mock.calls.filter(([, ...args]) =>
                !isTighteningScreen(args.at(-1)) && matches(windowRangesOf(args[1]), 2));
            expect(proofs).toHaveLength(margin ? 1 : 0);
            // a period of at most twice the dozen screens every phase of the period
            expect(replay.mock.calls.every(([, , , , , phases]) => phases === period)).toBe(true);
        } finally {
            ledger.mockRestore();
            replay.mockRestore();
        }
    });
});

it("screens all whole-group proposals breadth first, then fallback", () => {
    const groups = Array.from({ length: 10 }, (_, index) => ({
        ids: [`inserter:${index}`, `inserter:${index + 20}`], cands: [[{ start: 0, end: 1 }], [{ start: 1, end: 2 }]],
        fallback: [{ ids: [`inserter:${index}`], cands: [[{ start: 0, end: 1 }]] }],
    }));
    const screen = vi.fn((_windows: Record<string, unknown>) => null);
    expect(screenTightening({}, groups, 10, screen)).toEqual([]);
    expect(screen).toHaveBeenCalledTimes(31);
    expect(Object.keys(screen.mock.calls[0][0])).toHaveLength(20);
    expect(screen.mock.calls[1][0]).toEqual({ "inserter:0": groups[0].cands[0], "inserter:20": groups[0].cands[0] });
    expect(Object.keys(screen.mock.calls[2][0])).toEqual(groups[1].ids);
    expect(Object.keys(screen.mock.calls[21][0])).toEqual(["inserter:0"]);
});

it("keeps screening a whole group after a partial win and discards ties", () => {
    const id = "inserter:1";
    const baseline = { [id]: [{ start: 1, end: 12 }] };
    const partial = [{ start: 1, end: 11 }];
    const tied = [{ start: 1, end: 10 }];
    const tighter = [{ start: 1, end: 9 }];
    const fallback = [{ start: 1, end: 8 }];
    const screen = vi.fn((windows: SerializableClockWindows, _below: number) =>
        windows[id] === tighter ? 63.75 : 67.5);
    expect(screenTightening(baseline, [{
        ids: [id], cands: [partial, tied, tighter], fallback: [{ ids: [id], cands: [fallback] }],
    }], 71.25, screen)).toEqual([{ [id]: tighter }, { [id]: partial }]);
    expect(screen.mock.calls).toEqual([
        [{ [id]: partial }, 71.25],
        [{ [id]: tied }, 67.5],
        [{ [id]: tighter }, 67.5],
    ]);
});

it("returns distinct confirmation checkpoints newest first with a first single-group fallback", () => {
    const groups = Array.from({ length: 4 }, (_, index) => ({
        ids: [`inserter:${index}`], cands: [[{ start: 0, end: 1 }]],
    }));
    const checkpoints = screenTightening({}, groups, 10, windows => {
        const changed = Object.keys(windows).length;
        return changed === groups.length ? null : 10 - changed;
    });
    expect(checkpoints.map(windows => Object.keys(windows).length)).toEqual([3, 2, 1]);
});

it("keeps an independent group that ties a combined edit for confirmation", () => {
    const ranges = [{ start: 0, end: 1 }];
    const groups = [
        { ids: ["inserter:1"], cands: [ranges] },
        { ids: ["inserter:2"], cands: [ranges] },
    ];
    const checkpoints = screenTightening({}, groups, 10, windows => windows["inserter:2"] === undefined ? null : 5);
    expect(checkpoints).toEqual([{ "inserter:2": ranges }, { "inserter:1": ranges, "inserter:2": ranges }]);
});

it.each([false, true])("keeps the base shortlist when the late sweep cannot run (late proposals: %s)", late => {
    const a = "inserter:1";
    const b = "inserter:2";
    const first = [{ start: 2, end: 9 }];
    const second = [{ start: 3, end: 9 }];
    const other = [{ start: 18, end: 25 }];
    const baseline = { [a]: [{ start: 1, end: 9 }], [b]: [{ start: 17, end: 25 }] };
    const groups = [{ ids: [a], cands: [first, second], ...(late && { late_open_cands: [second] }) }, { ids: [b], cands: [other] }];
    const checkpoints = screenTightening(baseline, groups, 10, windows => {
        if (windows[b] === other) return 9;
        return windows[a] === second ? 6 : 8;
    });
    expect(checkpoints).toEqual([{ ...baseline, [a]: second }, { ...baseline, [a]: first }]);
});

it("tightens only the edges that moved when proving the zero-wake margin", () => {
    const baseline = { "inserter:1": [{ start: 2, end: 9 }, { start: 12, end: 19 }, { start: 22, end: 30 }] };
    const edited = { "inserter:1": [{ start: 4, end: 9 }, { start: 12, end: 18 }, { start: 23, end: 29 }] };
    expect(marginOf(baseline, edited, 32)).toEqual({
        "inserter:1": [{ start: 5, end: 9 }, { start: 12, end: 17 }, { start: 24, end: 28 }],
    });
    expect(marginOf({ "inserter:1": [{ start: 1, end: 2 }, { start: 5, end: 7 }] },
        { "inserter:1": [{ start: 1, end: 1 }, { start: 5, end: 7 }] }, 8)).toBeNull();
});

it("unwraps a closing margin and rejects a split within a wrapped window", () => {
    const baseline = { "inserter:1": [{ start: 0, end: 3 }, { start: 26, end: 31 }] };
    expect(marginOf(baseline, { "inserter:1": [{ start: 0, end: 0 }, { start: 26, end: 31 }] }, 32))
        .toEqual({ "inserter:1": [{ start: 26, end: 31 }] });
    expect(marginOf(baseline, { "inserter:1": [{ start: 1, end: 3 }, { start: 26, end: 30 }] }, 32)).toBeNull();
});

it.each([-1, 1, 0])("requires both edited-group shifts to hold (failed shift %s)", async failed => {
    const config = await loadConfigFromFile(config_paths.ACCUMULATOR_320);
    const unchanged = [{ start: 11, end: 14 }];
    const windows = { "inserter:1": [{ start: 4, end: 8 }], "inserter:2": unchanged };
    const run = vi.spyOn(trialCore, "runClockOnBuild").mockImplementation((_, moved) => {
        const ranges = windowRangesOf(moved);
        const shift = ranges["inserter:1"][0].start - 4;
        return { stability_check: { holds: shift !== failed && JSON.stringify(ranges["inserter:2"]) === JSON.stringify(unchanged) } } as ReturnType<typeof trialCore.runClockOnBuild>;
    });
    try {
        expect(editedGroupsHoldMargin(config, windows, [["inserter:1"]], 24, quiet, {})).toBe(failed === 0);
        expect(run).toHaveBeenCalledTimes(failed === -1 ? 1 : 2);
    } finally {
        run.mockRestore();
    }
});

it("replaces a child run and its signature in place", () => {
    const keep = { signature: "first", alternatives: [{ id: "other" }] };
    const old = { signature: "old", alternatives: [{ id: "winner" }] };
    const fresh = { signature: "new", alternatives: [{ id: "winner", value: 1 }] };
    expect(replaceAlternativeInRuns([null, { ...keep, also: [old] }], fresh))
        .toEqual([null, { ...keep, also: [fresh] }]);
});

it("groups symmetric carryover edits, ranks by wakes, and excludes fixed or unclocked controls", async () => {
    const config = await loadConfigFromFile(config_paths.ACCUMULATOR_320);
    const windows = [{ start: 0, end: 5 }, { start: 10, end: 12 }];
    const sleepless = (id: string, carry: boolean): InserterHandSeries => {
        const held = Array<number>(42).fill(0);
        if (carry) held.fill(16, 29, 31);
        const factorio_state: string[] = held.map((_, tick) => tick >= 24 && tick < 30 || tick >= 34 && tick <= 36 ? State.WORKING : State.DISABLED_BY_CONTROL_BEHAVIOR);
        if (carry) factorio_state[28] = State.WAITING_FOR_MORE_ITEMS;
        if (id === "inserter:5") {
            factorio_state.fill(State.DISABLED_BY_CONTROL_BEHAVIOR);
            factorio_state[38] = State.WAITING_FOR_SOURCE_ITEMS;
            factorio_state.fill(State.WORKING, 39, 41);
            held[39] = 1;
        }
        return { ...trace(held), inserter_id: id, factorio_state };
    };
    const ids = ["inserter:6", "inserter:8", "inserter:5", "inserter:2", "inserter:3", "drill:1", "inserter:4"];
    const wakes = vi.spyOn(wakeLedger, "ledgerOfStock").mockReturnValue({
        from_tick: 1, to_tick: 42, ticks: 41, wake_ups: 24, wake_ups_per_minute: 24,
        rows: ids.map((id, index) => ledgerRow(id, { machine: index === 2 ? 0 : 6, inserter: index === 2 ? 2 : 0 })),
    });
    try {
        const result = proposeTightenedWindows({ config, selected: {
            period: 24, clock_windows: Object.fromEntries(ids.map((id, i) =>
                [id, i === 2 ? [{ start: 14, end: 16 }] : i === 6 ? [] : windows])),
            fuel_hand_room_ticks: { "inserter:2": 4 }, always_on_reasons: { "inserter:3": { kind: "not_planned" } },
        } as unknown as TightenSelectedInput,
        stock: { ticks: 42, machines: [], inserters: ids.map((id, i) => sleepless(id, i !== 2)) },
        check: { holds: true, actual_output_items: 16, start_phases_checked: 1 } });
        expect(result.map(group => group.ids)).toEqual([["inserter:6", "inserter:8"], ["inserter:5"]]);
        expect(result[0].cands).toContainEqual([{ start: 0, end: 4 }, { start: 10, end: 11 }]);
        expect(result[1].cands).toContainEqual([{ start: 15, end: 16 }]);
        const burner = await loadConfigFromFile(test_config_paths.AGRICULTURAL_SCIENCE_50_FUEL_ON_NEAR_LANE);
        const protected_ids = [...fuelRoomTicks(createEntityRegistryFromConfig(burner)).keys()];
        expect(protected_ids.length).toBeGreaterThan(0);
        wakes.mockReturnValue({
            ...wakes.mock.results[0].value,
            rows: protected_ids.map(inserter_id => ({
                ...wakes.mock.results[0].value.rows[2], inserter_id,
            })),
        });
        expect(proposeTightenedWindows({ config: burner, selected: {
            period: 24, clock_windows: Object.fromEntries(protected_ids.map(id => [id, windows])), fuel_hand_room_ticks: {},
        } as TightenSelectedInput,
        stock: { ticks: 42, machines: [], inserters: protected_ids.map(id => sleepless(id, true)) },
        check: { holds: true, actual_output_items: 16, start_phases_checked: 1 } })).toEqual([]);
    } finally {
        wakes.mockRestore();
    }
});

describe("stock-guided proposals", () => {
    const period = 32;
    const ids = ["inserter:6", "inserter:8"];
    const windows = [{ start: 1, end: 13 }, { start: 17, end: 29 }];
    const seriesOf = (id: string, delay: number, ranges: typeof windows, span: number,
        sleep_at_close: boolean, mixed_closes: boolean): InserterHandSeries => {
        const series = { ...trace(Array<number>(span * 3).fill(0)), inserter_id: id };
        series.factorio_state.fill(State.DISABLED_BY_CONTROL_BEHAVIOR);
        for (const window of clockWindowsOf(ranges, span)) {
            for (let open = span + window.start; open + window.ticks < series.held.length; open += span) {
                const off = open + window.ticks;
                const pickup = open + Math.min(delay, window.ticks - 1);
                series.factorio_state.fill(State.WAITING_FOR_SOURCE_ITEMS, open, pickup);
                series.factorio_state.fill(State.WORKING, pickup, off);
                series.held.fill(1, pickup, Math.min(pickup + 2, off));
                if (sleep_at_close) series.factorio_state[open + window.ticks - 1] = State.WAITING_FOR_SOURCE_ITEMS;
                if (mixed_closes) {
                    if (open < 2 * span) series.held.fill(1, off - 3, off + 1);
                    else series.factorio_state.fill(State.WAITING_FOR_SOURCE_ITEMS, off - 2, off);
                }
            }
        }
        return series;
    };
    const proposals = async (opts: {
        lifted?: boolean; cycles?: number; drill?: boolean; wrapped?: boolean; sleep_at_close?: boolean;
        window_count?: number; mixed_closes?: boolean; metered?: boolean; ranges?: typeof windows;
        staggered?: boolean; metered_input?: boolean; metered_output?: boolean; opening_delay?: number;
    } = {}, slice_three?: WeakSet<{ start: number; end: number }>) => {
        const base = await loadConfigFromFile(config_paths.ACCUMULATOR_320);
        const chest_id = 1;
        const config = opts.drill ? { ...base,
            chests: [{ id: chest_id, type: "infinity-chest" as const, item_filter: [{ item_name: { name: "battery", quality: "normal" as const }, request_count: 16 }] }],
            inserters: base.inserters.map(inserter =>
            ids.includes(`inserter:${inserter.id}`) ? { ...inserter, source: { type: "chest" as const, id: chest_id } } : inserter) } : base;
        const ranges = opts.ranges ?? (opts.window_count !== undefined
            ? Array.from({ length: opts.window_count }, (_, index) => ({ start: 16 * index + 1, end: 16 * index + 13 }))
            : opts.wrapped ? [{ start: 0, end: 5 }, { start: 26, end: 31 }] : windows);
        const span = opts.window_count === undefined ? period : 16 * opts.window_count;
        const stock = { ticks: span * 3, machines: [], inserters: ids.map((id, index) =>
            seriesOf(id, opts.opening_delay ?? (index === 0 && opts.window_count === undefined ? 8 : 6), ranges, span,
                opts.sleep_at_close ?? false, opts.mixed_closes ?? false)) };
        const ledger = vi.spyOn(wakeLedger, "ledgerOfStock").mockReturnValue({
            from_tick: span, to_tick: stock.ticks, ticks: 2 * span, wake_ups: 2, wake_ups_per_minute: 2,
            rows: ids.map(id => ledgerRow(id)),
        });
        try {
            return proposeTightenedWindows({ config, stock, selected: {
                period: span, clock_windows: { ...Object.fromEntries(ids.map(id => [id, ranges])), "drill:1": ranges },
                fuel_hand_room_ticks: {},
                ...(opts.lifted && { region_layer: { lifted: [ids[0]] } }),
                ...(opts.drill && { chest_drills: [{ planned: true, enabled_ticks: 1, chest_id }] }),
                ...(opts.metered && { metered_takers: ids }),
                ...(opts.staggered && { staggered_input_windows: {
                    [ids[0]]: { kind: "staggered", role: "input", reference: ids[0], shift_ticks: 0, service_ticks: 16 },
                } }),
                ...(opts.metered_input && { metered_input_windows: {
                    [ids[0]]: { kind: "bounded", form: "padded", service_ticks: 16, observed_ticks: 6, items_taken: 4 },
                } }),
                ...(opts.metered_output && { metered_output_windows: {
                    [ids[0]]: { kind: "bounded", service_ticks: 16, observed_ticks: 6, items_taken: 4 },
                } }),
            } as unknown as TightenSelectedInput, check: {
                holds: true, actual_output_items: 16, start_phases_checked: 1, first_judged_tick: span,
                long_run_cycle_window_cycles: opts.cycles,
            } }, slice_three);
        } finally {
            ledger.mockRestore();
        }
    };

    it("splits asymmetric machine-woken twins and uses opening, swing-tail and leave-one cuts in order", async () => {
        const groups = await proposals();
        expect(groups.map(group => group.ids)).toEqual(ids.map(id => [id]));
        const [{ cands, fallback }] = groups;
        expect(cands).toContainEqual([{ start: 9, end: 9 }, { start: 25, end: 25 }]);
        expect(cands).toContainEqual([{ start: 9, end: 13 }, { start: 25, end: 29 }]);
        expect(cands).toContainEqual([{ start: 1, end: 9 }, { start: 17, end: 25 }]);
        expect(cands).toContainEqual([{ start: 9, end: 13 }, windows[1]]);
        const ticks = cands.map(ranges => ranges.reduce((sum, range) => sum + range.end - range.start + 1, 0));
        expect(ticks).toEqual([...ticks].sort((a, b) => a - b));
        expect(fallback?.every(group => group.ids.length === 1)).toBe(true);
        expect(fallback?.length).toBeGreaterThan(0);
    });

    it("keeps lifted twins together even in per-window fallback", async () => {
        const groups = await proposals({ lifted: true });
        expect(groups.map(group => group.ids)).toEqual([ids]);
        expect(groups[0].fallback?.every(group => group.ids.length === 2)).toBe(true);
    });

    it.each(["lifted", "metered", "staggered", "metered_input", "metered_output"] as const)(
        "keeps Slice 3 opening delays of a one-cycle %s group uniform across service intervals", async flag => {
            const slice_three = new WeakSet<{ start: number; end: number }>();
            const [group] = await proposals({ [flag]: true }, slice_three);
            const fallback = group.fallback?.filter(proposal => proposal.replace !== undefined) ?? [];
            const ordinary = fallback.filter(proposal => !proposal.after_usual);
            expect(ordinary.map(proposal => proposal.replace)).toEqual([[windows[0]], [windows[1]]]);
            expect(ordinary.every(proposal => proposal.cands.flat().every(range => !slice_three.has(range)))).toBe(true);
            const repeats = fallback.filter(proposal => proposal.after_usual);
            expect(repeats.map(proposal => proposal.replace)).toEqual([windows]);
            for (const candidate of repeats[0].cands) {
                expect(candidate).toHaveLength(2);
                expect([candidate[1].start - candidate[0].start, candidate[1].end - candidate[0].end]).toEqual([16, 16]);
                expect(candidate.every(range => slice_three.has(range))).toBe(true);
            }
        });

    it("keeps ordinary cuts and skips Slice 3 delays where a staggered group lacks its recorded repeat", async () => {
        const slice_three = new WeakSet<{ start: number; end: number }>();
        const ranges = [{ start: 1, end: 13 }, { start: 17, end: 28 }];
        const [group] = await proposals({ staggered: true, ranges }, slice_three);
        const fallback = group.fallback?.filter(proposal => proposal.replace !== undefined) ?? [];
        expect(fallback.map(it => it.replace)).toEqual(ranges.map(window => [window]));
        expect(fallback.every(proposal => proposal.cands.flat().every(range => !slice_three.has(range)))).toBe(true);
    });

    it.each([24, 25])("limits per-window fallback for a group with %s windows", async window_count => {
        const [group] = await proposals({ window_count });
        expect(group.ids).toEqual(ids);
        const fallback = group.fallback ?? [];
        const per_window = fallback.filter(proposal => proposal.replace !== undefined);
        expect(per_window).toHaveLength(window_count === 24 ? 24 : 0);
        for (const proposal of per_window) {
            // at most four usual cuts, then at most five opening delays of that window
            const [window] = proposal.replace!;
            expect(proposal.cands.length).toBeLessThanOrEqual(4 + 5);
            expect(proposal.cands.slice(4).every(([range]) => range.end === window.end && range.start > window.start)).toBe(true);
            expect(new Set(proposal.cands.map(ranges => JSON.stringify(ranges))).size).toBe(proposal.cands.length);
        }
        const per_inserter = fallback.filter(proposal => proposal.replace === undefined);
        expect(per_inserter.map(proposal => proposal.ids)).toEqual(ids.map(id => [id]));
        expect(per_inserter.every(proposal => proposal.cands.length > 0 && proposal.fallback === undefined)).toBe(true);
    });

    it("proposes the minimum, maximum and one-tick-extra sleep or carry cuts before swing-tail cuts", async () => {
        const [group] = await proposals({ window_count: 1, mixed_closes: true });
        expect(group.cands.slice(0, 3)).toEqual([
            [{ start: 1, end: 9 }],
            [{ start: 1, end: 10 }],
            [{ start: 1, end: 11 }],
        ]);
    });

    it("keeps multi-cycle groups whole and tries windows that do not repeat one at a time with the same edit for every inserter", async () => {
        // the second window a tick shorter: the two do not repeat each half period
        const uneven = [windows[0], { start: 17, end: 28 }];
        const groups = await proposals({ cycles: 2, ranges: uneven });
        expect(groups.map(group => group.ids)).toEqual([ids]);
        const fallback = groups[0].fallback ?? [];
        expect(fallback.map(proposal => proposal.replace)).toEqual([[uneven[0]], [uneven[1]]]);
        expect(fallback.every(proposal => proposal.ids === groups[0].ids)).toBe(true);
        // an opening delay of 8 ticks: later than the first pickup of either inserter
        expect(fallback[0].cands).toContainEqual([{ start: 9, end: 13 }]);
        expect(fallback[1].cands).toContainEqual([{ start: 25, end: 28 }]);
        expect(groups).toEqual(await proposals({ cycles: 2, ranges: uneven }));
    });

    it("screens each window's opening delays after its usual per-window cuts", async () => {
        // inserter 8 picks up 6 ticks after its windows open: its usual cuts open 1, 3, 5 or 6 ticks later, never 4 or 8
        const group = (await proposals()).find(it => it.ids.length === 1 && it.ids[0] === ids[1])!;
        const [first] = (group.fallback ?? []).filter(proposal => proposal.replace !== undefined);
        const delay = (step: number) => [{ start: windows[0].start + step, end: windows[0].end }];
        for (const step of [8, 4]) {
            expect(first.cands.slice(0, 4)).not.toContainEqual(delay(step));
            expect(first.cands.slice(4)).toContainEqual(delay(step));
        }
    });

    it("makes each per-window edit alike in every service interval on a multi-cycle clock, with or without metered turns", async () => {
        const groups = await proposals({ cycles: 2 });
        expect(groups.map(group => group.ids)).toEqual([ids]);
        const fallback = groups[0].fallback ?? [];
        expect(await proposals({ cycles: 2, metered: true })).toEqual(groups);
        // the two windows repeat every 16 ticks: one per-window proposal replaces both
        expect(fallback.map(proposal => proposal.replace)).toEqual([windows]);
        for (const cand of fallback[0].cands) {
            expect(cand).toHaveLength(2);
            expect([cand[1].start - cand[0].start, cand[1].end - cand[0].end]).toEqual([16, 16]);
        }
        expect(fallback[0].cands).toContainEqual([{ start: 9, end: 13 }, { start: 25, end: 29 }]);
        // A one-cycle group with no service decisions can edit one window at a time.
        const one_cycle = (await proposals())[0].fallback?.filter(proposal => proposal.replace !== undefined) ?? [];
        expect(one_cycle.map(proposal => proposal.replace)).toEqual([[windows[0]], [windows[1]]]);
    });

    it("tags the usual multi-cycle cut that introduces a mod-16 clock", async () => {
        const ranges = [{ start: 8, end: 13 }, { start: 26, end: 29 }];
        const slice_three = new WeakSet<{ start: number; end: number }>();
        const [group] = await proposals({ cycles: 2, ranges, opening_delay: 2 }, slice_three);
        const first = group.fallback?.find(it => it.replace?.[0].start === 8);
        const cut = first?.cands.slice(0, 4).find(([window]) => window.start === 10 && window.end === 13);
        expect(cut).toBeDefined();
        const modulusOf = (windows: typeof ranges) => splitClockWindows(windows.map(it => OpenRange.from(it.start, it.end)), 32)?.modulus;
        expect(modulusOf(ranges)).toBeUndefined();
        expect(modulusOf([...cut!, ranges[1]])).toBe(16);
        expect(cut!.every(range => slice_three.has(range))).toBe(true);
    });

    it.each([
        { kind: "P4 delay", delay: 1, sleep: false, retained: { start: 0, end: 0 } },
        { kind: "usual opening cut", delay: 8, sleep: false, retained: { start: 0, end: 0 } },
        { kind: "usual closing cut", delay: 1, sleep: true, retained: { start: 24, end: 31 } },
    ])("tags a multi-cycle $kind that leaves one segment of a wrapped window", async ({ kind, delay, sleep, retained }) => {
        const ranges = [{ start: 0, end: 0 }, { start: 2, end: 9 }, { start: 16, end: 16 }, { start: 24, end: 31 }];
        expect(clockWindowsOf(ranges, period)).toContainEqual({ start: 24, ticks: 9 });
        const slice_three = new WeakSet<{ start: number; end: number }>();
        const [group] = await proposals({ cycles: 2, ranges, opening_delay: delay, sleep_at_close: sleep }, slice_three);
        const wrapped = group.fallback?.find(it => it.replace?.some(range => range.start === 24));
        const index = wrapped?.cands.findIndex(part => part.length === 1
            && part[0].start === retained.start && part[0].end === retained.end) ?? -1;
        expect(index).toBeGreaterThanOrEqual(0);
        if (kind === "P4 delay") {
            expect(index).toBeGreaterThanOrEqual(4);
            const modulusOf = (windows: typeof ranges) =>
                splitClockWindows(windows.map(it => OpenRange.from(it.start, it.end)), period)?.modulus;
            expect(modulusOf(ranges)).toBeUndefined();
            expect(modulusOf([retained, ranges[1], ranges[2]])).toBe(16);
            const still_wrapped = wrapped!.cands.find(part =>
                part.length === 2 && part[0].start === 0 && part[0].end === 0 && part[1].start === 28);
            expect(still_wrapped).toBeDefined();
            expect(still_wrapped!.every(range => slice_three.has(range))).toBe(true);
        } else {
            expect(index).toBeLessThan(4);
        }
        expect(slice_three.has(wrapped!.cands[index][0])).toBe(true);
    });

    it("finds the windows that repeat each service interval", () => {
        expect(repeatClassesOf([{ start: 1, ticks: 13 }, { start: 17, ticks: 13 }], 32)).toEqual([[0, 1], [0, 1]]);
        expect(repeatClassesOf([{ start: 1, ticks: 13 }, { start: 17, ticks: 12 }], 32)).toEqual([[0], [1]]);
        // two windows a turn, three turns of 108 ticks
        const turns = [14, 60, 122, 168, 230, 276].map(start => ({ start, ticks: 20 }));
        expect(repeatClassesOf(turns, 324)).toEqual([[0, 2, 4], [1, 3, 5], [0, 2, 4], [1, 3, 5], [0, 2, 4], [1, 3, 5]]);
        expect(repeatClassesOf([{ start: 1, ticks: 13 }], 32)).toEqual([[0]]);
    });

    it("only closes planned drill takers and never proposes changes to drill windows", async () => {
        const groups = await proposals({ drill: true });
        expect(groups.flatMap(group => group.ids)).toEqual(ids);
        expect(groups[0].cands.length).toBeGreaterThan(0);
        expect(groups.every(group => group.cands.every(ranges => ranges.every((range, i) => range.start === windows[i].start)))).toBe(true);
    });

    it("tries a sleep-only closing cut before deeper cuts with the same wake-up savings", async () => {
        const [group] = await proposals({ sleep_at_close: true });
        const id = ids[0];
        const baseline = { [id]: windows };
        const gentle = [{ start: 1, end: 12 }, { start: 17, end: 28 }];
        const deep = [{ start: 1, end: 9 }, { start: 17, end: 25 }];
        const [best] = screenTightening(baseline, [group], 2, candidate =>
            [gentle, deep].some(ranges => JSON.stringify(candidate[id]) === JSON.stringify(ranges)) ? 1 : null);
        expect(best).toEqual({ [id]: gentle });
        expect(marginOf(baseline, best, period)).toEqual({ [id]: [{ start: 1, end: 11 }, { start: 17, end: 27 }] });
    });

    it("screens a half closing cut when deeper and shallower cuts fail", async () => {
        const [group] = await proposals();
        const id = ids[0];
        const half_close = [{ start: 1, end: 11 }, { start: 17, end: 27 }];
        const [best] = screenTightening({ [id]: windows }, [group], 2, candidate =>
            JSON.stringify(candidate[id]) === JSON.stringify(half_close) ? 1 : null);
        expect(best).toEqual({ [id]: half_close });
    });

    it("rejoins wrapped windows and permits a single non-wrapping result", async () => {
        const [group] = await proposals({ wrapped: true });
        expect(group.cands).toContainEqual([{ start: 2, end: 5 }]);
        for (const ranges of group.cands) expect(clockWindowsOf(ranges, period)).toHaveLength(1);
    });
});

describe("late openings and carry backoff", () => {
    type Ranges = { start: number; end: number }[];
    const stockOf = (id: string, span: number, ranges: Ranges, hands: (held: number[], open: number, off: number) => void) => {
        const series = { ...trace(Array<number>(span * 3).fill(0)), inserter_id: id };
        series.factorio_state.fill(State.DISABLED_BY_CONTROL_BEHAVIOR);
        for (const window of clockWindowsOf(ranges, span)) {
            for (let open = span + window.start; open + window.ticks < series.held.length; open += span) {
                series.factorio_state.fill(State.WORKING, open, open + window.ticks);
                hands(series.held, open, open + window.ticks);
            }
        }
        return series;
    };
    const propose = async (id: string, span: number, ranges: Ranges, hands: (held: number[], open: number, off: number) => void,
        slice_three?: WeakSet<Ranges[number]>) => {
        // inserter 6 of the accumulator build takes from a machine into a machine, inserter 1 puts onto a belt
        const config = await loadConfigFromFile(config_paths.ACCUMULATOR_320);
        const stock = { ticks: span * 3, machines: [], inserters: [stockOf(id, span, ranges, hands)] };
        const ledger = vi.spyOn(wakeLedger, "ledgerOfStock").mockReturnValue({
            from_tick: span, to_tick: stock.ticks, ticks: 2 * span, wake_ups: 2, wake_ups_per_minute: 2,
            rows: [ledgerRow(id)],
        });
        try {
            return proposeTightenedWindows({ config, stock, selected: {
                period: span, clock_windows: { [id]: ranges }, fuel_hand_room_ticks: {},
            } as unknown as TightenSelectedInput, check: {
                holds: true, actual_output_items: 16, start_phases_checked: 1, first_judged_tick: span,
            } }, slice_three);
        } finally {
            ledger.mockRestore();
        }
    };
    // one window of 13 ticks with one hand picked up 6 ticks after it opens
    const one_window = [{ start: 1, end: 13 }];
    const earlyHand = (held: number[], open: number) => held.fill(1, open + 6, open + 8);

    it("proposes late openings, shortest first, for a one-window group from a machine into a machine", async () => {
        const slice_three = new WeakSet<Ranges[number]>();
        const [group] = await propose("inserter:6", 16, one_window, earlyHand, slice_three);
        expect(group.late_open_cands).toEqual([
            [{ start: 13, end: 13 }], [{ start: 7, end: 7 }], [{ start: 12, end: 13 }], [{ start: 11, end: 13 }],
            [{ start: 10, end: 13 }], [{ start: 8, end: 13 }], [{ start: 7, end: 13 }],
        ]);
        expect(group.late_open_cands?.flat().filter(range => slice_three.has(range)).map(range => range.start)).toEqual([13, 12, 11, 10, 8]);
    });

    it("tags a late opening that leaves only the head of a wrapped window", async () => {
        const slice_three = new WeakSet<Ranges[number]>();
        const [group] = await propose("inserter:6", 32, [{ start: 0, end: 0 }, { start: 24, end: 31 }], earlyHand, slice_three);
        const delayed = group.late_open_cands?.find(part => part.length === 1 && part[0].start === 0);
        expect(delayed).toEqual([{ start: 0, end: 0 }]);
        expect(slice_three.has(delayed![0])).toBe(true);
    });

    it("proposes no late openings for an inserter that puts onto a belt or for a group of more windows", async () => {
        const [belt] = await propose("inserter:1", 16, one_window, earlyHand);
        expect(belt.late_open_cands).toBeUndefined();
        const [two] = await propose("inserter:6", 32, [{ start: 1, end: 13 }, { start: 17, end: 29 }], earlyHand);
        expect(two.late_open_cands).toBeUndefined();
    });

    it("screens late openings from the start after the usual sweep, when two or more groups have them", () => {
        const a = "inserter:1";
        const b = "inserter:2";
        const A = [{ start: 0, end: 5 }];
        const B = [{ start: 10, end: 15 }];
        const LA = [{ start: 4, end: 5 }];
        const LB = [{ start: 14, end: 15 }];
        const groups = [
            { ids: [a], cands: [A], late_open_cands: [LA] },
            { ids: [b], cands: [B], late_open_cands: [LB] },
        ];
        const costs = new Map([
            [JSON.stringify({ [a]: A, [b]: B }), 6],
            [JSON.stringify({ [a]: A }), 8],
            [JSON.stringify({ [a]: LA }), 7],
            [JSON.stringify({ [a]: LA, [b]: LB }), 2],
        ]);
        const screen = vi.fn((windows: SerializableClockWindows) => costs.get(JSON.stringify(windows)) ?? null);
        expect(screenTightening({}, groups, 10, screen)).toEqual([{ [a]: LA, [b]: LB }, { [a]: A, [b]: B }, { [a]: A }]);
        // the usual sweep comes first: the joint edit, then each group
        expect(screen.mock.calls[0][0]).toEqual({ [a]: A, [b]: B });
        expect(screen.mock.calls[1][0]).toEqual({ [a]: A });
        expect(screen.mock.calls[2][0]).toEqual({ [a]: LA });
    });

    it("keeps late openings in one branch and drops them in the other", () => {
        const cut = [{ start: 0, end: 4 }];
        const late = [{ start: 5, end: 5 }];
        const groups = [
            { ids: ["inserter:1"], cands: [cut], late_open_cands: [late], fallback: [{ ids: ["inserter:1"], cands: [cut] }] },
            { ids: ["inserter:2"], cands: [], late_open_cands: [late] },
        ];
        expect(withLateOpenings(groups, true)).toEqual(groups);
        // without them, a group with nothing left to screen is dropped
        expect(withLateOpenings(groups, false)).toEqual([
            { ids: ["inserter:1"], cands: [cut], fallback: [{ ids: ["inserter:1"], cands: [cut] }] },
        ]);
    });

    it("tells late openings that could change the screening: late openings on two groups", () => {
        const cut = [{ start: 0, end: 4 }];
        const late = [{ start: 5, end: 5 }];
        expect(hasLateOpenings([{ ids: ["inserter:1"], cands: [cut] }])).toBe(false);
        expect(hasLateOpenings([{ ids: ["inserter:1"], cands: [cut], late_open_cands: [late] }])).toBe(false);
        expect(hasLateOpenings([
            { ids: ["inserter:1"], cands: [cut], late_open_cands: [late] },
            { ids: ["inserter:2"], cands: [cut], late_open_cands: [late] },
        ])).toBe(true);
    });

    it("screens no late openings when only one group has them", () => {
        const a = "inserter:1";
        const screen = vi.fn((_windows: SerializableClockWindows) => null);
        screenTightening({}, [{ ids: [a], cands: [[{ start: 0, end: 5 }]], late_open_cands: [[{ start: 4, end: 5 }]] }], 10, screen);
        expect(screen.mock.calls.map(([windows]) => windows)).toEqual([{ [a]: [{ start: 0, end: 5 }] }]);
    });

    // two windows of 90 ticks: one hand picked up 2 ticks after each opens, and a second hand 72 ticks before each closes
    // that is still in the hand at switch-off
    const carry_windows = [{ start: 1, end: 90 }, { start: 101, end: 190 }];
    const carried = (held: number[], open: number, off: number) => {
        held.fill(1, open + 2, open + 4);
        held.fill(1, off - 72, off + 3);
    };

    it("backs a long carried closing cut off in steps of 64, 48, 32 and 16 ticks", async () => {
        const slice_three = new WeakSet<Ranges[number]>();
        const [{ cands }] = await propose("inserter:6", 200, carry_windows, carried, slice_three);
        for (const step of [64, 48, 32, 16]) {
            const cut = carry_windows.map(({ start, end }) => ({ start, end: end - step }));
            const candidate = cands.find(ranges => JSON.stringify(ranges) === JSON.stringify(cut));
            expect(candidate).toEqual(cut);
            expect(candidate!.every(range => slice_three.has(range))).toBe(true);
        }
    });

    it("keeps eight per-window cuts when a hand is carried more than 16 ticks", async () => {
        const slice_three = new WeakSet<Ranges[number]>();
        const [{ fallback }] = await propose("inserter:6", 200, carry_windows, carried, slice_three);
        const per_window = fallback?.filter(proposal => proposal.replace !== undefined) ?? [];
        // eight usual cuts, then the opening delays
        for (const proposal of per_window) {
            const [window] = proposal.replace!;
            expect(proposal.cands.length).toBeGreaterThan(8);
            expect(proposal.cands.length).toBeLessThanOrEqual(8 + 5);
            expect(proposal.cands.slice(0, 4).flat().every(range => !slice_three.has(range))).toBe(true);
            expect(proposal.cands.slice(4, 8).flat().every(range => slice_three.has(range))).toBe(true);
            expect(proposal.cands.slice(8).every(([range]) => range.end === window.end && range.start > window.start)).toBe(true);
        }
    });
});

it.each(["copies recovery", "one-copy survival", "copies survival", "one-copy not tried",
    "copies not tried", "shared lanes", "sampled starts", "equal cost", "verdict", "holds",
])("rejects a tightened clock with degraded %s", failure => {
    const loss = { survives: true, recovered_after_window_cycles: 2,
        on_copies: { survives: true, recovered_after_window_cycles: 3 } };
    const selected = { verdict: "stable", wake_ups: 10, disturbance_trial: loss,
        as_built_holds: true, clock_windows: {}, wired_inserters: [] } as unknown as TightenSelectedInput;
    const counted = { inserters: [] } as unknown as InserterCounters;
    const replacement = {
        verdict: "stable", ranking: { wake_ups_per_minute: 5 },
        assessment: { holds: true, disturbance_trial: structuredClone(loss), wake_ups_from_starts: { mean: 5 } },
        result: { schedule: { inserter_combinators: [] }, stability_check: { as_built: { counters: counted } } },
    };
    const accepts = () => acceptsTightenedClock(selected, replacement as unknown as ClockAlternative, true, counted);
    expect(accepts()).toBe(true);
    switch (failure) {
        case "copies recovery": replacement.assessment.disturbance_trial.on_copies.recovered_after_window_cycles++; break;
        case "one-copy survival": replacement.assessment.disturbance_trial.survives = false; break;
        case "copies survival": replacement.assessment.disturbance_trial.on_copies.survives = false; break;
        case "one-copy not tried": Object.assign(replacement.assessment.disturbance_trial, { not_tried: ["loss"] }); break;
        case "copies not tried": Object.assign(replacement.assessment.disturbance_trial.on_copies, { not_tried: "limit" }); break;
        case "shared lanes": Object.assign(replacement.assessment, { shared_lane_losses: [{}] }); break;
        case "sampled starts": Reflect.deleteProperty(replacement.assessment, "wake_ups_from_starts"); break;
        case "equal cost": replacement.ranking.wake_ups_per_minute = 10; break;
        case "verdict": replacement.verdict = "fragile"; break;
        case "holds": replacement.assessment.holds = false; break;
    }
    expect(accepts()).toBe(false);
});

it("accepts slower one-copy settling with survival and faster copies settling", () => {
    const selected = { verdict: "stable", wake_ups: 300, disturbance_trial: {
        survives: true, recovered_after_window_cycles: 2,
        on_copies: { survives: true, recovered_after_window_cycles: 43 },
    }, clock_windows: {}, wired_inserters: [] } as unknown as TightenSelectedInput;
    const counted = { inserters: [] } as unknown as InserterCounters;
    const replacement = {
        verdict: "stable", ranking: { wake_ups_per_minute: 0 },
        result: { schedule: { inserter_combinators: [] }, stability_check: { as_built: { counters: counted } } },
        assessment: { holds: true, disturbance_trial: {
            survives: true, recovered_after_window_cycles: 3,
            on_copies: { survives: true, recovered_after_window_cycles: 6 },
        } },
    } as unknown as ClockAlternative;
    expect(acceptsTightenedClock(selected, replacement, false, counted)).toBe(true);
});

it("skips zero wakes, fractional periods, fluids and specialized clock protocols before recording", () => {
    const clock = {
        strategy: { routing: { router: "single" } }, assessment: { wake_ups_per_minute: 100 },
        result: { simulation_duration: { ticks: 72 }, output_cycle_plan: {}, schedule: { inserter_combinators: [] },
            stability_check: { as_built: { holds: true, long_run_proven: true } } },
    } as unknown as ClockAlternative;
    const input = tightenSelectedInputOf(clock);
    expect(input).toBeDefined();
    expect(input).not.toHaveProperty("long_run_proven");
    expect(input).not.toHaveProperty("has_wake_ups_from_starts");
    for (const overrides of [{ loop_windows: {} }, { output_witness: {} }, { secondary_planning: {} },
        { primitive_round_robin_polling: {} }, { output_cycle_plan: { exhaust: {} } },
        { simulation_duration: { ticks: 72.5 } }, { stability_check: { as_built: { holds: false } } }]) {
        expect(tightenSelectedInputOf({ ...clock, result: { ...clock.result, ...overrides } } as ClockAlternative)).toBeUndefined();
    }
    expect(tightenSelectedInputOf({ ...clock, assessment: { ...clock.assessment, wake_ups_per_minute: 0 } })).toBeUndefined();
    expect(tightenSelectedInputOf({ ...clock, assessment: { ...clock.assessment, product_kind: "fluid" } })).toBeUndefined();
});

it("carries the decisions of the steps that made the windows into the tightener's input", () => {
    const decisions = {
        metered_input_windows: { "inserter:12": { kind: "bounded" } }, metered_output_windows: { "inserter:1": { kind: "bounded" } },
        staggered_input_windows: { "inserter:2": { kind: "staggered" } }, region_copies: { "inserter:2": { kind: "retained" } },
    };
    const clock = {
        strategy: { routing: { router: "single" } }, assessment: { wake_ups_per_minute: 100 },
        result: { simulation_duration: { ticks: 72 }, output_cycle_plan: {}, schedule: { inserter_combinators: [] },
            stability_check: { as_built: { holds: true } }, ...decisions },
    } as unknown as ClockAlternative;
    expect(tightenSelectedInputOf(clock)).toMatchObject(decisions);
});

describe("tiered fallback", () => {
    const a = "inserter:1";
    const b = "inserter:2";
    const baseline = { [a]: [{ start: 0, end: 9 }, { start: 12, end: 21 }], [b]: [{ start: 0, end: 9 }, { start: 12, end: 21 }] };
    const window_cut = [{ start: 0, end: 8 }];
    const member_cuts = Array.from({ length: 5 }, (_, index) => [{ start: 0, end: 8 - index }, { start: 12, end: 21 }]);
    const group = () => ({
        ids: [a, b], cands: [[{ start: 0, end: 7 }, { start: 12, end: 19 }]],
        fallback: [
            { ids: [a, b], cands: [window_cut], replace: [{ start: 0, end: 9 }] },
            { ids: [a], cands: member_cuts },
            { ids: [b], cands: member_cuts },
        ],
    });
    const byMember = (windows: SerializableClockWindows) => member_cuts.includes(windows[a]) || member_cuts.includes(windows[b]);

    it("skips the per-inserter fallback of a group that improved per window", () => {
        const screen = vi.fn((windows: SerializableClockWindows, _below: number) =>
            windows[a]?.some(range => range.end === 8) && windows[b]?.some(range => range.end === 8) ? 5 : null);
        expect(screenTightening(baseline, [group()], 10, screen)).toHaveLength(1);
        expect(screen.mock.calls.some(([windows]) => byMember(windows))).toBe(false);
        expect(screen).toHaveBeenCalledTimes(2);
    });

    it("screens every per-inserter proposal of a group that improved in neither tier", () => {
        const screen = vi.fn((_windows: SerializableClockWindows, _below: number) => null);
        expect(screenTightening(baseline, [group()], 10, screen)).toEqual([]);
        expect(screen.mock.calls.filter(([windows]) => byMember(windows))).toHaveLength(2 * member_cuts.length);
        expect(screen).toHaveBeenCalledTimes(2 + 2 * member_cuts.length);
    });
});

/** A machine-fed input of the automation science build whose windows open on a two-tick sleep and close asleep. */
async function machineInput(period: number, opening_sleep = 2) {
    const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
    const index = config.inserters.findIndex(it => it.source.type === "machine");
    const inserter_id = config.inserters[index].id ?? index + 1;
    const id = `inserter:${inserter_id}`;
    const stockFor = (ranges: readonly { start: number; end: number }[], held_at: readonly number[] = []): StockRecording =>
        ({ ticks: 3 * period, machines: [], inserters: [sleepySeries(id, period, ranges, opening_sleep, held_at)] });
    const checkOf = (per_minute: number, holds = true) =>
        ({ holds, actual_output_items: 16, start_phases_checked: 1, first_judged_tick: period, wake_ups: wakeUpsOf(period, per_minute) });
    const selectedOf = (ranges: readonly { start: number; end: number }[], wake_ups: number) =>
        coordinatedSelected(period, { [id]: [...ranges] }, wake_ups, [inserter_id]);
    /** The input to tighten these windows from a recording of them. */
    const inputOf = (ranges: readonly { start: number; end: number }[], per_minute: number) => ({ config,
        selected: selectedOf(ranges, per_minute), options: {}, logger: quiet, recorded: { stock: stockFor(ranges), check: checkOf(per_minute) } });
    const ledger = vi.spyOn(wakeLedger, "ledgerOfStock").mockReturnValue({
        from_tick: period, to_tick: 3 * period, ticks: 2 * period, wake_ups: 1, wake_ups_per_minute: 150, rows: [ledgerRow(id)],
    });
    return { config, id, inserter_id, stockFor, checkOf, selectedOf, inputOf, ledger };
}

const enabledOf = (ranges: readonly { start: number; end: number }[]) => ranges.reduce((sum, it) => sum + it.end - it.start + 1, 0);

/**
 * Two passes through the worker task: from `baseline` the first pass finds `first`, and from that one the second finds `second`.
 * `switch_ons` are the switch-ons a minute of the first inserter in each of the three.
 */
function throughWorker(sends_blueprint: boolean, switch_ons: readonly [number, number, number], work: (fixture: {
    tighten: (from?: Partial<TightenSelectedInput>) => ClockAlternative | undefined;
    baseline: SerializableClockWindows; first: SerializableClockWindows; second: SerializableClockWindows;
    exported: () => SerializableClockWindows[]; ids: string[];
}) => void): void {
    const period = 32;
    const [a, b, c] = ["inserter:1", "inserter:2", "inserter:3"];
    const config = ConfigSchema.parse({
        setpoint: { item: itemRef("electronic-circuit"), items_per_second: 2, copies: 1 },
        belts: [],
        machines: [{ id: 1, recipe: recipeRef("electronic-circuit"), prototype: "assembling-machine-3", crafting_speed: 1.25, productivity: 0 }],
        inserters: [
            { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 1, filters: [itemRef("iron-plate")] },
            { id: 2, source: { type: "chest", id: 2 }, sink: { type: "machine", id: 1 }, stack_size: 3, filters: [itemRef("copper-cable")] },
            { id: 3, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 3 }, stack_size: 1, filters: [itemRef("electronic-circuit")] },
        ],
        chests: [
            { id: 1, type: "infinity-chest", item_filter: [{ item_name: itemRef("iron-plate"), request_count: 192 }] },
            { id: 2, type: "infinity-chest", item_filter: [{ item_name: itemRef("copper-cable"), request_count: 192 }] },
            { id: 3, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
        ],
    });
    const options = { logger: quiet, fuel_consumption_view: false };
    const model = unclockedRunBuild.unclockedRun(config, options);
    const clock = unclocked.clockOfPlan(model, { lane_hand_room: "never" });
    const plan = { ...model, run: { ...model.run, duration: Duration.ofTicks(period) } };
    const baseline = {
        [a]: [{ start: 1, end: 6 }, { start: 17, end: 23 }],
        [b]: [{ start: 8, end: 13 }, { start: 26, end: 29 }],
        [c]: [0, 8, 16, 24].map(start => ({ start, end: start + 1 })),
    };
    // Pass one takes the extra four-tick opening delay, preserving the modulo count. Pass two can make an
    // ordinary cut that creates a 16-tick repeat on b. The earlier extra edit still subjects the clock to the gate.
    const first = { ...baseline, [a]: [{ start: 5, end: 6 }, baseline[a][1]] };
    const second = { ...first, [b]: [{ start: 10, end: 13 }, baseline[b][1]] };
    const rangesOf = (windows: SerializableClockWindows) =>
        new Map(Object.entries(windows).map(([id, ranges]) => [id, ranges.map(it => OpenRange.from(it.start, it.end))]));
    const original = unclocked.exportClock(plan, clock, rangesOf(baseline), options);
    const count = original.modulo_blueprint!.entities.length;
    expect(unclocked.exportClock(plan, clock, rangesOf(first), options).modulo_blueprint!.entities).toHaveLength(count);
    expect(unclocked.exportClock(plan, clock, rangesOf(second), options).modulo_blueprint!.entities).toHaveLength(count + 1);

    const strategy = { id: "takt_batches", tuning_method: "observed", output_swings: 1, routing: { router: "direct" },
        settings: { output_count: { kind: "output_swings", count: 1 }, window_cycle: [], belt_pickups: [] } } as const;
    const selected = {
        id: "takt_batches_observed", maker: "swings-1", label: "", description: "", verdict: "stable", strategy,
        period, clock_windows: baseline, wake_ups: 30, as_built_holds: true, wired_inserters: [1, 2, 3],
        belt: original.belt,
        used_lcm: original.used_lcm, used_terminal_swing_count: original.used_terminal_swing_count,
        fuel_hand_room_ticks: original.fuel_hand_room_ticks, disturbance_trial: null, shared_lane_losses: undefined,
        ...(sends_blueprint && { baseline_blueprint: encodeBlueprintFileBrowser(blueprintFileFor(original)) }),
    } as unknown as TightenSelectedInput;
    const stockOf = (id: string, windows: SerializableClockWindows): StockRecording => {
        const series = { ...trace(Array<number>(3 * period).fill(0)), inserter_id: id };
        for (let tick = 0; tick < series.held.length; tick++) {
            const position = tick % period;
            const range = windows[id].find(it => it.start <= position && position <= it.end);
            if (range === undefined) series.factorio_state[tick] = State.DISABLED_BY_CONTROL_BEHAVIOR;
            else if (position === range.start + 2) series.held[tick] = 1;
        }
        return { ticks: series.held.length, machines: [], inserters: [series] };
    };
    const countersOf = (stage: number) => ({ ticks: period, wired_inserters: 3, unwired_inserters: 0, copies: 1, deciders: null,
        inserters: [a, b, c].map(inserter_id => ({ inserter_id, switch_ons_per_minute: inserter_id === a ? switch_ons[stage] : 100 })) }) as InserterCounters;
    const makePlan = vi.spyOn(unclockedRunBuild, "unclockedRun").mockReturnValue(plan);
    const planClock = vi.spyOn(unclocked, "clockOfPlan").mockReturnValue(clock);
    const exporter = vi.spyOn(unclocked, "exportClock");
    const recovery = vi.spyOn(trials, "disturbanceTrialVerdictOf").mockReturnValue({ disturbance_trial: null });
    const shifts = vi.spyOn(trialCore, "runClockOnBuild").mockReturnValue({ stability_check: { holds: true } } as ReturnType<typeof trialCore.runClockOnBuild>);
    const ledger = vi.spyOn(wakeLedger, "ledgerOfStock").mockImplementation(stock => ({
        from_tick: period, to_tick: stock.ticks, ticks: 2 * period, wake_ups: 1, wake_ups_per_minute: 150,
        rows: stock.inserters.map(({ inserter_id }) => ledgerRow(inserter_id)),
    }));
    const by_windows = new Map([baseline, first, second].map((windows, index) => [JSON.stringify(windows), index]));
    const replay = vi.spyOn(checks, "verifiedCheck").mockImplementation((_kind, _config, candidate) => {
        const windows = windowRangesOf(candidate);
        const stage = by_windows.get(JSON.stringify(windows));
        return { result: original, check: { holds: stage !== undefined, actual_output_items: original.stability_check.expected_output_items,
            start_phases_checked: 1, first_judged_tick: period, long_run_cycle_window_cycles: stage === 0 ? 2 : 1, counters: countersOf(stage ?? 0),
            wake_ups: wakeUpsOf(period, 30 - 10 * (stage ?? 0)) },
        stock: stockOf(stage === 0 ? a : b, windows) };
    });
    try {
        work({ baseline, first, second, ids: [a, b, c],
            tighten: from => runTightenSelectedTask(config, { ...selected, ...from }, options)?.alternatives[0],
            exported: () => exporter.mock.results.map(it => it.value.clock_windows) });
    } finally {
        for (const spy of [replay, ledger, shifts, recovery, exporter, planClock, makePlan]) spy.mockRestore();
    }
}

it.each([true, false])("refuses an added modulo combinator on pass two through the worker task (blueprint sent: %s)", sends_blueprint => {
    throughWorker(sends_blueprint, [100, 100, 100], ({ tighten, exported, first, second }) => {
        const tightened = tighten();
        // the last clock is tried first; its first pass's edit still subjects it to the gate, so the first pass's clock is taken
        expect(exported()).toEqual([second, first]);
        expect(tightened?.result.clock_windows).toEqual(first);
        expect(tighten({ clock_windows: first, wake_ups: 20 })?.result.clock_windows).toEqual(second);
    });
});

it.each([
    { outcome: "refuses a last clock that sends as many signals as the first pass's but more than the untightened one", switch_ons: [100, 125, 125], taken: undefined },
    { outcome: "falls back to the first pass's clock when only the last one sends more signals", switch_ons: [100, 100, 125], taken: "first" },
    { outcome: "takes a last clock without more signals though the first pass's clock sends more", switch_ons: [100, 125, 100], taken: "second" },
] as const)("$outcome", ({ switch_ons, taken }) => {
    throughWorker(true, switch_ons, ({ tighten, ids: [a, b], ...windows }) => {
        const { first, second } = windows;
        // ordinary edits, so the count of combinators does not decide
        const edits = vi.spyOn(proposals, "proposeTightenedWindows").mockImplementation(({ selected }) =>
            JSON.stringify(selected.clock_windows) === JSON.stringify(first)
                ? [{ ids: [b], cands: [second[b]] }] : [{ ids: [a], cands: [first[a]] }]);
        try {
            expect(tighten()?.result.clock_windows).toEqual(taken && windows[taken]);
        } finally {
            edits.mockRestore();
        }
    });
});

describe("tightening retention", () => {
    it("requests edits in order, feeds back the last improvement and never requests the tail after zero", () => {
        const events: string[] = [];
        const cands = [8, 7, 6, 5].map(end => [{ start: 1, end }]);
        cands.forEach((ranges, index) => Object.defineProperty(cands, index, { get() {
            events.push(`edit ${index}`);
            return ranges;
        } }));
        const checkpoints = screenTightening({}, [{ ids: ["a", "b"], cands }], 10, ({ a, b }, below) => {
            expect(b).toBe(a);
            events.push(`screen ${a[0].end} against ${below}`);
            return a[0].end === 6 ? 0 : 5;
        });
        expect(events).toEqual(["edit 0", "screen 8 against 10", "edit 1", "screen 7 against 5", "edit 2", "screen 6 against 5"]);
        expect(checkpoints.map(({ a }) => a[0].end)).toEqual([6, 8]);
    });

    it("keeps the ordinary retention rule in the ordinary planner", async () => {
        const ordinary_path = "../search/ordinary/tightening.ts";
        const ordinary: typeof import("../search/ordinary/tightening") = await import(/* @vite-ignore */ ordinary_path);
        expect(ordinary.screenTightening).toBe(screenTightening);
        expect(ordinary.ordinaryTightening(5, 5)).toBe(false);
        expect(ordinary.ordinaryTightening(4, 5)).toBe(true);
    });

    it.each([150, 151])("stops reading proposals after zero and rejects confirmation at %i", async confirmation => {
        const period = 24;
        const { id, stockFor, checkOf, inputOf, ledger } = await machineInput(period);
        const original = [{ start: 1, end: 8 }, { start: 11, end: 18 }];
        const cut = [{ start: 1, end: 7 }, { start: 11, end: 17 }];
        const cands = [cut, original];
        Object.defineProperty(cands, 1, { get() { throw new Error("read past zero"); } });
        const edits = vi.spyOn(proposals, "proposeTightenedWindows").mockReturnValue([{ ids: [id], cands }]);
        const phases: number[] = [];
        const replay = vi.spyOn(checks, "verifiedCheck").mockImplementation((kind, ...args) => {
            const count = args[4]!;
            expect(kind).toBe(phases.length === 2 ? "confirm" : "screen");
            phases.push(count);
            return { result: {} as checks.AsBuiltRun["result"],
                check: checkOf(count === trialCore.FULL_CHECK_START_PHASES ? confirmation : 0),
                stock: stockFor(windowRangesOf(args[1])[id]) };
        });
        const margin = holdingShifts();
        const plan = vi.spyOn(unclockedRunBuild, "unclockedRun").mockImplementation(() => { throw new Error("unexpected export"); });
        try {
            expect(tightenVerifiedClock(inputOf(original, 150))).toBeNull();
            expect(phases).toEqual([period, period, trialCore.FULL_CHECK_START_PHASES]);
            expect(margin).toHaveBeenCalledTimes(2);
            expect(plan).not.toHaveBeenCalled();
        } finally {
            for (const spy of [plan, margin, replay, edits, ledger]) spy.mockRestore();
        }
    });

    it("keeps an equal edit only under an injected rule and still requires its own confirmation", async () => {
        const period = 24;
        const { id, inserter_id, stockFor, checkOf, inputOf, ledger } = await machineInput(period);
        const original = [{ start: 1, end: 8 }, { start: 11, end: 18 }];
        const cut = [{ start: 1, end: 7 }, { start: 11, end: 17 }];
        const input = inputOf(original, 150);
        const edits = vi.spyOn(proposals, "proposeTightenedWindows").mockReturnValue([{ ids: [id], cands: [cut] }]);
        const events: string[] = [];
        let confirmed = false;
        const replay = vi.spyOn(checks, "verifiedCheck").mockImplementation((kind, ...args) => {
            expect(windowRangesOf(args[1])).toEqual({ [id]: cut });
            expect(args[2]).toBe(period);
            const through: unknown = args[11];
            if (isTighteningScreen(through)) {
                expect(kind).toBe("screen");
                expect(args[4]).toBe(period);
                const long_run = { result: {} as checks.AsBuiltRun["result"], check: checkOf(150), stock: stockFor(cut) };
                expect(through(149, long_run)).toBe(false);
                expect(through(151, long_run)).toBe(true);
                expect(through(149.999, long_run)).toBe(false);
                expect(through(149.9999, long_run)).toBe(edits.mock.calls.length === 1);
                events.length = 0;
                if (through(150, long_run)) {
                    events.push("discard");
                    return null;
                }
                events.push("screen");
            } else {
                expect(kind).toBe("confirm");
                expect(through).toBeUndefined();
                expect(args[4]).toBe(trialCore.FULL_CHECK_START_PHASES);
                events.push("confirm");
            }
            return { result: {} as checks.AsBuiltRun["result"], check: checkOf(150, through !== undefined || confirmed), stock: stockFor(cut) };
        });
        const margin = vi.spyOn(trialCore, "runClockOnBuild").mockImplementation(() => {
            events.push("shift");
            return { stability_check: { holds: true } } as ReturnType<typeof trialCore.runClockOnBuild>;
        });
        const plan = vi.spyOn(unclockedRunBuild, "unclockedRun").mockReturnValue(
            { run: { duration: { ticks: period }, stability_check: {} } } as unknown as ReturnType<typeof unclockedRunBuild.unclockedRun>);
        const clock = vi.spyOn(unclocked, "clockOfPlan").mockReturnValue({} as ReturnType<typeof unclocked.clockOfPlan>);
        const exporter = vi.spyOn(unclocked, "exportClock").mockImplementation((_plan, _clock, windows) => ({
            clock_windows: windowRangesOf(windows), schedule: { inserter_combinators: [{ inserter_ids: [inserter_id] }] },
        }) as unknown as ReturnType<typeof unclocked.exportClock>);
        try {
            expect(tightenVerifiedClock(input)).toBeNull();
            expect(events).toEqual(["discard"]);
            expect(plan).not.toHaveBeenCalled();
            expect(tightening.tightenWithRetention).toBeTypeOf("function");
            const allowTie = (cost: number, incumbent: number) => cost <= incumbent;
            events.length = 0;
            expect(tightening.tightenWithRetention(input, allowTie)).toBeNull();
            expect(events).toEqual(["shift", "shift", "screen", "confirm"]);
            expect(plan).not.toHaveBeenCalled();
            confirmed = true;
            events.length = 0;
            expect(tightening.tightenWithRetention(input, allowTie)?.clock_windows).toEqual({ [id]: cut });
            expect(events).toEqual(["shift", "shift", "screen", "confirm"]);
            expect(exporter).toHaveBeenCalledTimes(1);
            expect(edits).toHaveBeenCalledTimes(3);
        } finally {
            for (const spy of [exporter, clock, plan, margin, replay, edits, ledger]) spy.mockRestore();
        }
    });
});

describe("the start phases of a screen", () => {
    it.each([[20, 20], [24, 24], [25, trialCore.AS_BUILT_START_PHASES], [32, trialCore.AS_BUILT_START_PHASES]])(
        "screens a period of %s ticks from %s start phases", async (period, phases) => {
            const { stockFor, checkOf, inputOf, ledger } = await machineInput(period);
            const windows = [{ start: 1, end: 8 }, { start: 11, end: 18 }];
            const replay = vi.spyOn(checks, "verifiedCheck").mockImplementation(() =>
                ({ result: {} as checks.AsBuiltRun["result"], check: checkOf(150, false), stock: stockFor(windows) }));
            try {
                expect(tightenVerifiedClock(inputOf(windows, 150))).toBeNull();
                expect(replay.mock.calls.length).toBeGreaterThan(0);
                expect(replay.mock.calls.every(([, ...args]) => args[4] === phases)).toBe(true);
            } finally {
                replay.mockRestore();
                ledger.mockRestore();
            }
        });

    it("does not let a cut that fails only an odd start phase reach confirmation", async () => {
        const period = 24;
        const { stockFor, checkOf, inputOf, ledger } = await machineInput(period);
        const windows = [{ start: 1, end: 8 }, { start: 11, end: 18 }];
        // holds from the twelve even starts, fails from an odd one
        const replay = vi.spyOn(checks, "verifiedCheck").mockImplementation((_kind, ...args) =>
            ({ result: {} as checks.AsBuiltRun["result"], check: checkOf(100, (args[4] ?? 0) < period), stock: stockFor(windows) }));
        const margin = holdingShifts();
        try {
            expect(tightenVerifiedClock(inputOf(windows, 150))).toBeNull();
            expect(replay.mock.calls.some(([, ...args]) => args[4] === trialCore.FULL_CHECK_START_PHASES)).toBe(false);
        } finally {
            margin.mockRestore();
            replay.mockRestore();
            ledger.mockRestore();
        }
    });
});

describe("second stock pass", () => {
    const period = 32;
    const original = [{ start: 1, end: 12 }, { start: 17, end: 28 }];
    // one inserter: no late openings on two groups, so the passes run once, without them
    const run = async (accepts: (pass: number, offer: number) => boolean, { decisions = {}, zero = false, proven, refuses }: {
        decisions?: Partial<TightenSelectedInput>; zero?: boolean;
        /** Whether a step with this many enabled ticks is refused */ refuses?: (enabled: number) => boolean;
        /** Whether the long run of a clock with this many enabled ticks is proven */ proven?: (enabled: number) => boolean } = {}) => {
        const fixture = await machineInput(period, 0);
        const { config, id, inserter_id, stockFor, checkOf, selectedOf, ledger } = fixture;
        const costOf = (ranges: readonly { start: number; end: number }[]) =>
            zero && enabledOf(ranges) < enabledOf(original) ? 0 : 5 * enabledOf(ranges);
        const confirmed: StockRecording[] = [];
        const screened: StockRecording[] = [];
        const replay = vi.spyOn(checks, "verifiedCheck").mockImplementation((_kind, _config, windows, ...rest) => {
            const ranges = windowRangesOf(windows)[id];
            const stock = stockFor(ranges);
            if (rest[2] === trialCore.FULL_CHECK_START_PHASES) confirmed.push(stock);
            else screened.push(stock);
            // the first pass holds down to two thirds of the windows, and its stock shows room for the second
            const holds = ledger.mock.calls.length > 1 || 3 * enabledOf(ranges) >= 2 * enabledOf(original);
            return { result: {} as checks.AsBuiltRun["result"], check: { ...checkOf(costOf(ranges), holds),
                ...(proven !== undefined && { long_run_proven: proven(enabledOf(ranges)) }) }, stock };
        });
        const margin = holdingShifts();
        const stubs = stubExport(period, [[inserter_id]]);
        const first = { ...selectedOf(original, costOf(original)), ...decisions };
        // what each clock was held to, in the order the passes offered their clocks
        const passes: TightenSelectedInput[] = [];
        const offered: { pass: number; clock_windows: SerializableClockWindows }[] = [];
        const accepted: { clock_windows: SerializableClockWindows; selected: TightenSelectedInput; made: unclockedRunTypes.BlueprintGenerationResult }[] = [];
        const nextOf = vi.fn((accepted: { clock_windows: SerializableClockWindows }) => {
            const ranges = accepted.clock_windows[id];
            return selectedOf(ranges, costOf(ranges));
        });
        try {
            const result = tightenInPasses({ config, selected: first, options: {}, logger: quiet,
                ...(refuses && { refuses: windows => refuses(enabledOf(windows[id])) }) }, (made, selected) => {
                if (!passes.includes(selected)) passes.push(selected);
                offered.push({ pass: passes.indexOf(selected), clock_windows: made.clock_windows });
                if (!accepts(passes.indexOf(selected), offered.length - 1)) return null;
                accepted.push({ clock_windows: made.clock_windows, selected, made });
                return accepted.at(-1)!;
            }, nextOf);
            return { result, first, passes, offered, nextOf, confirmed, screened, replay: replay.mock.calls, stocks: ledger.mock.calls.map(it => it[0]), id, accepted };
        } finally {
            for (const spy of [replay, margin, ...stubs, ledger]) spy.mockRestore();
        }
    };
    const captures = (calls: unknown[][]) => calls.filter(args => args.at(-1) === "long-run");

    it("tightens again from the screened stock of the first pass and confirms only the last clock", async () => {
        const { result, first, passes, nextOf, confirmed, screened, replay, stocks, id } = await run(() => true);
        expect(captures(replay)).toHaveLength(1);
        expect(confirmed).toHaveLength(1);
        expect(stocks).toHaveLength(2);
        expect(screened).toContain(stocks[1]);
        expect(stocks[1]).not.toBe(stocks[0]);
        // held to the selected clock on every count but the wake-ups, which are those of the first pass's clock
        expect(passes).toEqual([{ ...first, wake_ups: passes[0].wake_ups }]);
        expect(passes[0].wake_ups).toBeLessThan(first.wake_ups);
        expect(5 * enabledOf(result!.clock_windows[id])).toBeLessThan(passes[0].wake_ups);
        expect(nextOf).not.toHaveBeenCalled();
    });

    describe("where the selected clock's long run is proven", () => {
        const selected = enabledOf(original);

        it("takes no clock whose long run is only a sample", async () => {
            const { result, offered, stocks } = await run(() => true, { proven: enabled => enabled === selected });
            expect(result).toBeNull();
            expect(offered).toEqual([]);
            // the second pass still started from a sampled clock
            expect(stocks).toHaveLength(2);
        });

        it("still finds a proven clock through a sampled one in the middle", async () => {
            const { result: cheapest, passes, id } = await run(() => true);
            const [middle, fewest] = [passes[0].wake_ups / 5, enabledOf(cheapest!.clock_windows[id])];
            // every clock but the middle one and the one with the fewest wake-ups is proven
            const { result, stocks } = await run(() => true, { proven: enabled => enabled !== middle && enabled !== fewest });
            const taken = enabledOf(result!.clock_windows[id]);
            expect(stocks).toHaveLength(2);
            expect(taken).toBeGreaterThan(fewest);
            expect(taken).toBeLessThan(middle);
        });

        it("takes no sampled clock where the first pass's clock is confirmed before the second", async () => {
            const several = vi.spyOn(wakeUpsFromStarts, "hasStockTheClockDoesNotSet").mockReturnValue(true);
            const isProven = (enabled: number) => 3 * enabled >= 2 * selected;
            try {
                const { result, id } = await run(() => true, { proven: isProven });
                expect(isProven(enabledOf(result!.clock_windows[id]))).toBe(true);
            } finally {
                several.mockRestore();
            }
        });
    });

    it("tightens a selected clock with a sampled long run as before", async () => {
        const { result: usual, id } = await run(() => true);
        const { result } = await run(() => true, { proven: () => false });
        expect(result!.clock_windows[id]).toEqual(usual!.clock_windows[id]);
    });

    it("takes no refused step in either pass, and still finds a clock between the refused one and the selected one", async () => {
        const { result: usual, passes, id } = await run(() => true);
        const [middle, fewest] = [passes[0].wake_ups / 5, enabledOf(usual!.clock_windows[id])];
        const asked: number[] = [];
        const { result, offered } = await run(() => true, { refuses: enabled => {
            asked.push(enabled);
            return enabled === middle || enabled === fewest;
        } });
        const taken = enabledOf(result!.clock_windows[id]);
        expect(asked).toEqual(expect.arrayContaining([middle, taken]));
        expect(offered.map(it => enabledOf(it.clock_windows[id]))).not.toContain(fewest);
        expect(taken).toBeGreaterThan(fewest);
        expect(taken).toBeLessThan(enabledOf(original));
        expect((await run(() => true, { refuses: () => true })).result).toBeNull();
    });

    it("gives no clock when none of either pass is accepted", async () => {
        const { result, offered, nextOf, replay, stocks } = await run(() => false);
        expect(result).toBeNull();
        expect(offered.map(it => it.pass)).toEqual([...offered.map(it => it.pass)].sort());
        expect(new Set(offered.map(it => it.pass))).toEqual(new Set([0, 1]));
        expect(nextOf).not.toHaveBeenCalled();
        expect(captures(replay)).toHaveLength(1);
        expect(stocks).toHaveLength(2);
    });

    it("runs no second pass once the first reaches zero wake-ups", async () => {
        const { result, first, confirmed, stocks } = await run(() => true, { zero: true });
        expect(confirmed).toHaveLength(1);
        expect(stocks).toHaveLength(1);
        expect(result?.selected).toBe(first);
    });

    it("goes back to the first pass's clock when none of the second is accepted", async () => {
        const { result, first, passes, offered, nextOf, stocks, id } = await run(pass => pass === 1);
        expect(passes).toHaveLength(2);
        expect(stocks).toHaveLength(2);
        expect(result?.selected).toBe(first);
        // the clock the second pass started from: nothing is left to tighten
        expect(5 * enabledOf(result!.clock_windows[id])).toBe(passes[0].wake_ups);
        expect(offered.filter(it => it.pass === 1)).toHaveLength(1);
        expect(nextOf).not.toHaveBeenCalled();
    });

    it.each([true, false])("tightens again from another clock of the first pass when its cheapest is refused (accepted: %s)", async again => {
        // each pass closes every window one tick earlier, then two
        const stocks: StockRecording[] = [];
        const edits = vi.spyOn(proposals, "proposeTightenedWindows").mockImplementation(({ selected, stock }) => {
            stocks.push(stock);
            return Object.entries(selected.clock_windows).map(([id, ranges]) =>
                ({ ids: [id], cands: [1, 2].map(ticks => ranges.map(it => ({ start: it.start, end: it.end - ticks }))) }));
        });
        try {
            let first_pass = 0;
            const { result, first, passes, offered, confirmed, nextOf, accepted } = await run(pass =>
                pass === 1 ? ++first_pass === 2 : pass === 2 && again);
            expect(nextOf).toHaveBeenCalledTimes(1);
            const next = nextOf.mock.results[0].value as TightenSelectedInput;
            expect(passes).toEqual([{ ...first, wake_ups: passes[0].wake_ups }, first, next]);
            expect(next.wake_ups).toBeGreaterThan(passes[0].wake_ups);
            expect(stocks).toHaveLength(3);
            // the clock taken from the first pass is the second one it offered: its confirmation gives the stock to go on from
            expect(stocks[2]).toBe(confirmed[offered.findIndex(it => it.pass === 1) + 1]);
            expect(result?.selected).toBe(again ? next : first);
            expect(result).toBe(accepted.at(-1));
        } finally {
            edits.mockRestore();
        }
    });

    it("confirms the first pass's clock before the second pass where wake-ups are counted from several starts", async () => {
        const several = vi.spyOn(wakeUpsFromStarts, "hasStockTheClockDoesNotSet").mockReturnValue(true);
        try {
            const { result, first, passes, nextOf, confirmed, stocks, id } = await run(() => true);
            expect(nextOf).toHaveBeenCalledTimes(1);
            expect(passes).toEqual([first, nextOf.mock.results[0].value]);
            expect(stocks).toHaveLength(2);
            expect(stocks[1]).toBe(confirmed[0]);
            expect(result?.selected).toBe(passes[1]);
            expect(enabledOf(result!.clock_windows[id])).toBeLessThan(enabledOf(passes[1].clock_windows[id]));
        } finally {
            several.mockRestore();
        }
    });

    describe("where the clock has to have fewer wakeups than the selected one", () => {
        it("confirms nothing when neither pass screens a clock with fewer", async () => {
            const { offered, result, id } = await run(() => true);
            const fewest = costKey({ wake_ups_per_minute: 5 * enabledOf(result!.clock_windows[id]) });
            expect(offered).toHaveLength(1);
            const skipped = await run(() => true, { decisions: { fewer_wake_ups_than: fewest } });
            expect(skipped).toMatchObject({ result: null, confirmed: [], offered: [] });
            // both passes were screened
            expect(skipped.stocks).toHaveLength(2);
        });

        it("takes the same clock when only the second pass screens one with fewer", async () => {
            const { result, passes, id } = await run(() => true);
            const fewest = costKey({ wake_ups_per_minute: 5 * enabledOf(result!.clock_windows[id]) });
            expect(costKey({ wake_ups_per_minute: passes[0].wake_ups })).toBeGreaterThan(fewest + 1);
            const bounded = await run(() => true, { decisions: { fewer_wake_ups_than: fewest + 1 } });
            expect(bounded.result!.clock_windows).toEqual(result!.clock_windows);
        });

        it("confirms all the same where the wakeups are the mean of several starts", async () => {
            const several = vi.spyOn(wakeUpsFromStarts, "hasStockTheClockDoesNotSet").mockReturnValue(true);
            try {
                const { result, confirmed } = await run(() => true, { decisions: { fewer_wake_ups_than: 1 } });
                expect(confirmed.length).toBeGreaterThan(0);
                expect(result).not.toBeNull();
            } finally {
                several.mockRestore();
            }
        });

        it("keeps a first-pass checkpoint above the limit when a later pass from it can reach below the limit (live and prescreened)", async () => {
            // Original has 24 enabled ticks (cost 120). Each pass proposes -1 tick (B: 22 enabled -> 110) and -2 ticks (A: 20 enabled -> 100).
            // Set limit = 105: A (100 < 105) and its second pass (80/90) fail acceptance; B (110 >= 105) holds, and a second pass from B reaches 100/90 (< 105) and holds.
            const edits = vi.spyOn(proposals, "proposeTightenedWindows").mockImplementation(({ selected }) =>
                Object.entries(selected.clock_windows).map(([wid, ranges]) =>
                    ({ ids: [wid], cands: [1, 2].map(ticks => ranges.map(it => ({ start: it.start, end: it.end - ticks }))) })));
            const limit = costKey({ wake_ups_per_minute: 105 });
            try {
                // Live tightenInPasses path
                let first_pass = 0;
                const live = await run(pass => pass === 1 ? ++first_pass === 2 : pass === 2, { decisions: { fewer_wake_ups_than: limit } });
                expect(live.result).not.toBeNull();
                expect(5 * enabledOf(live.result!.clock_windows[live.id])).toBeLessThan(105);

                // Prescreened reuse path (preTightenInPasses -> tightenInPasses with prescreened)
                const fixture = await machineInput(period, 0);
                const { config, id, inserter_id, stockFor, checkOf, selectedOf, ledger } = fixture;
                const replay = vi.spyOn(checks, "verifiedCheck").mockImplementation((_kind, _config, windows) => {
                    const ranges = windowRangesOf(windows)[id];
                    return { result: {} as checks.AsBuiltRun["result"], check: checkOf(5 * enabledOf(ranges), true), stock: stockFor(ranges) };
                });
                const margin = holdingShifts();
                const stubs = stubExport(period, [[inserter_id]]);
                try {
                    const selected = selectedOf(original, 5 * enabledOf(original));
                    const pre = preTightenInPasses({ config, selected, options: {}, logger: quiet },
                        made => made, made => selectedOf(made.clock_windows[id], 5 * enabledOf(made.clock_windows[id])));
                    expect(pre.value).toBeNull();
                    expect(pre.prescreened).toBeDefined();
                    let first_prescreened = 0;
                    const seen_from: TightenSelectedInput[] = [];
                    const reused = tightenInPasses(
                        { config, selected: { ...selected, fewer_wake_ups_than: limit, prescreened: pre.prescreened }, options: {}, logger: quiet },
                        (made, from) => {
                            if (!seen_from.includes(from)) seen_from.push(from);
                            const pass_index = seen_from.indexOf(from);
                            if (pass_index === 0) return null; // second pass from A refused
                            if (pass_index === 1) return ++first_prescreened === 2 ? made : null; // A refused, B accepted
                            return made; // second pass from B accepted
                        },
                        made => selectedOf(made.clock_windows[id], 5 * enabledOf(made.clock_windows[id])),
                    );
                    expect(reused).not.toBeNull();
                    expect(5 * enabledOf(reused!.clock_windows[id])).toBeLessThan(105);
                } finally {
                    for (const spy of [replay, margin, ...stubs, ledger]) spy.mockRestore();
                }
            } finally {
                edits.mockRestore();
            }
        });
    });

    describe("pre-composition tightening and prescreened reuse", () => {
        it("returns a 0-wakeup clock directly when pre-tighten reaches 0", async () => {
            const fixture = await machineInput(period, 0);
            const { config, id, inserter_id, stockFor, checkOf, selectedOf, ledger } = fixture;
            const replay = vi.spyOn(checks, "verifiedCheck").mockImplementation((_kind, _config, windows) => {
                const ranges = windowRangesOf(windows)[id];
                const wake = enabledOf(ranges) < enabledOf(original) ? 0 : 5 * enabledOf(ranges);
                return { result: {} as checks.AsBuiltRun["result"], check: checkOf(wake, true), stock: stockFor(ranges) };
            });
            const margin = holdingShifts();
            const stubs = stubExport(period, [[inserter_id]]);
            try {
                const out = preTightenInPasses({ config, selected: selectedOf(original, 5 * enabledOf(original)), options: {}, logger: quiet },
                    made => made, () => undefined, () => 0);
                expect(out.value).not.toBeNull();
                expect(out.prescreened).toBeUndefined();
            } finally {
                for (const spy of [replay, margin, ...stubs, ledger]) spy.mockRestore();
            }
        });

        it("returns prescreened checkpoints when none reaches 0, and reuses them without re-screening", async () => {
            const fixture = await machineInput(period, 0);
            const { config, id, inserter_id, stockFor, checkOf, selectedOf, ledger } = fixture;
            let pass_two_holds = false;
            const replay = vi.spyOn(checks, "verifiedCheck").mockImplementation((_kind, _config, windows) => {
                const ranges = windowRangesOf(windows)[id];
                const wake = 5 * enabledOf(ranges);
                if (ledger.mock.calls.length > 1) pass_two_holds = true;
                const holds = pass_two_holds || 3 * enabledOf(ranges) >= 2 * enabledOf(original);
                return { result: {} as checks.AsBuiltRun["result"], check: checkOf(wake, holds), stock: stockFor(ranges) };
            });
            const margin = holdingShifts();
            const stubs = stubExport(period, [[inserter_id]]);
            try {
                const selected = selectedOf(original, 5 * enabledOf(original));
                const pre = preTightenInPasses({ config, selected, options: {}, logger: quiet },
                    made => made, made => selectedOf(made.clock_windows[id], 5 * enabledOf(made.clock_windows[id])));
                expect(pre.value).toBeNull();
                expect(pre.prescreened).toBeDefined();
                const fewest = pre.prescreened!.fewest_wake_ups!;
                expect(fewest).toBeGreaterThan(0);

                // When the target bound is at or below fewest_wake_ups, tightenInPasses skips with zero replay calls.
                replay.mockClear();
                ledger.mockClear();
                const skipped = tightenInPasses({ config, selected: { ...selected, fewer_wake_ups_than: fewest, prescreened: pre.prescreened }, options: {}, logger: quiet },
                    made => made, made => selectedOf(made.clock_windows[id], 5 * enabledOf(made.clock_windows[id])));
                expect(skipped).toBeNull();
                expect(replay).not.toHaveBeenCalled();

                // When the target bound allows it, tightenInPasses confirms directly without any stock capture or screening.
                const confirmed = tightenInPasses({ config, selected: { ...selected, fewer_wake_ups_than: fewest + 1, prescreened: pre.prescreened }, options: {}, logger: quiet },
                    made => made, made => selectedOf(made.clock_windows[id], 5 * enabledOf(made.clock_windows[id])));
                expect(confirmed).not.toBeNull();
                expect(ledger).not.toHaveBeenCalled();
                expect(replay.mock.calls.every(args => args[5] === trialCore.FULL_CHECK_START_PHASES)).toBe(true);
            } finally {
                for (const spy of [replay, margin, ...stubs, ledger]) spy.mockRestore();
            }
        });
    });

    it("keeps the decisions of the steps that made the windows on the tightened clock", async () => {
        const decisions = {
            metered_input_windows: { "inserter:9": { kind: "bounded", form: "padded", service_ticks: 108, observed_ticks: 20, items_taken: 4 } },
            metered_output_windows: { "inserter:9": { kind: "already_bounded" } },
            staggered_input_windows: { "inserter:9": { kind: "retained", reason: "no_fewer_wake_ups" } },
            region_copies: { "inserter:9": { kind: "retained", reason: "recovery_worse" } },
        } as unknown as Partial<TightenSelectedInput>;
        const { accepted } = await run(() => true, { decisions });
        expect(accepted.length).toBeGreaterThan(0);
        expect(accepted[0].made).toMatchObject(decisions);
        // a clock without them gets none
        const { accepted: plain } = await run(() => true);
        for (const key of Object.keys(decisions)) expect(plain[0].made).not.toHaveProperty(key);
    });
});

describe("late openings in the passes", () => {
    // inserters 6 and 8 of the accumulator build take from a machine into a machine; one window each, at different ticks
    const period = 32;
    const original: SerializableClockWindows = { "inserter:6": [{ start: 1, end: 13 }], "inserter:8": [{ start: 17, end: 29 }] };
    const stockFor = (windows: SerializableClockWindows): StockRecording => ({ ticks: 3 * period, machines: [],
        inserters: Object.entries(windows).map(([inserter_id, ranges]) => sleepySeries(inserter_id, period, ranges)),
    });

    it.each([
        { outcome: "keeps the usual branch on a tie", late_cost: 50, usual_shipped: 50 },
        { outcome: "keeps the late branch when it saves more wake-ups", late_cost: 25, usual_shipped: 50 },
        { outcome: "keeps the usual branch when its merge saves more wake-ups", late_cost: 25, usual_shipped: 20 },
    ])("runs both branches from the same capture and $outcome", async ({ late_cost, usual_shipped }) => {
        const config = await loadConfigFromFile(config_paths.ACCUMULATOR_320);
        const ids = Object.keys(original);
        const enabled = (windows: SerializableClockWindows) => ids.reduce((sum, id) => sum + enabledOf(windows[id]), 0);
        const costOf = (windows: SerializableClockWindows) =>
            ids.some(id => windows[id][0].start === original[id][0].end) ? late_cost : Math.max(50, 5 * enabled(windows));
        const checkOf = (windows: SerializableClockWindows) => ({ holds: true, actual_output_items: 16, start_phases_checked: 1,
            first_judged_tick: period, wake_ups: wakeUpsOf(period, costOf(windows)) });
        const selectedOf = (windows: SerializableClockWindows) =>
            coordinatedSelected(period, structuredClone(windows), costOf(windows), [6, 8]);
        const ledger = vi.spyOn(wakeLedger, "ledgerOfStock").mockReturnValue({
            from_tick: period, to_tick: 3 * period, ticks: 2 * period, wake_ups: 2, wake_ups_per_minute: 300,
            rows: ids.map(id => ledgerRow(id)),
        });
        const replay = vi.spyOn(checks, "verifiedCheck").mockImplementation((_kind, _config, windows) => {
            const ranges = windowRangesOf(windows);
            return { result: {} as checks.AsBuiltRun["result"], check: checkOf(ranges), stock: stockFor(ranges) };
        });
        const margin = holdingShifts();
        const stubs = stubExport(period, [[6], [8]]);
        const accepted = new Map<boolean, { clock_windows: SerializableClockWindows; shipped_wake_ups: number }>();
        try {
            const result = tightenInPasses({ config, selected: selectedOf(original), options: {}, logger: quiet }, made => {
                const late = ledger.mock.calls.length > 2;
                const value = { clock_windows: made.clock_windows, shipped_wake_ups: late ? late_cost : usual_shipped };
                accepted.set(late, value);
                return value;
            }, value => selectedOf(value.clock_windows), (value: { shipped_wake_ups: number }) => value.shipped_wake_ups);
            expect(replay.mock.calls.filter(([, ...args]) => args.at(-1) === "long-run")).toHaveLength(1);
            // two passes without the late openings, two with them
            expect(ledger.mock.calls).toHaveLength(4);
            const usual = accepted.get(false)!;
            const late = accepted.get(true)!;
            expect(usual).toBeDefined();
            expect(late).toBeDefined();
            expect(costOf(usual.clock_windows)).toBe(50);
            expect(costOf(late.clock_windows)).toBe(late_cost);
            expect(result).toBe(late_cost < usual_shipped ? late : usual);
        } finally {
            for (const spy of [replay, margin, ...stubs, ledger]) spy.mockRestore();
        }
    });

    it.each([
        { windows: "far apart", start: 17, merged_cost: 0, confirms: false },
        { windows: "close enough to be merged, but merged clock still has wakeups", start: 2, merged_cost: 120, confirms: false },
        { windows: "close enough to be merged and merged clock reaches zero", start: 2, merged_cost: 0, confirms: true },
    ])("with a clock to beat and windows $windows, confirms: $confirms", async ({ start, merged_cost, confirms }) => {
        const config = await loadConfigFromFile(config_paths.ACCUMULATOR_320);
        const windows: SerializableClockWindows = { "inserter:6": [{ start: 1, end: 13 }], "inserter:8": [{ start, end: start + 12 }] };
        const ids = Object.keys(windows);
        const costOf = (it: SerializableClockWindows) => JSON.stringify(it["inserter:6"]) === JSON.stringify(it["inserter:8"])
            ? merged_cost : 5 * ids.reduce((sum, id) => sum + enabledOf(it[id]), 0);
        const ledger = vi.spyOn(wakeLedger, "ledgerOfStock").mockReturnValue({
            from_tick: period, to_tick: 3 * period, ticks: 2 * period, wake_ups: 2, wake_ups_per_minute: 300, rows: ids.map(id => ledgerRow(id)),
        });
        const replay = vi.spyOn(checks, "verifiedCheck").mockImplementation((_kind, _config, candidate) => {
            const ranges = windowRangesOf(candidate);
            return { result: {} as checks.AsBuiltRun["result"], stock: stockFor(ranges),
                check: { holds: true, actual_output_items: 16, start_phases_checked: 1, first_judged_tick: period, wake_ups: wakeUpsOf(period, costOf(ranges)) } };
        });
        const margin = holdingShifts();
        const stubs = stubExport(period, [[6], [8]]);
        try {
            // no clock screens with fewer than 1; a merge after the confirmation may still give one if the merged clock screens below 1
            const selected = { ...coordinatedSelected(period, windows, costOf(windows), [6, 8]), fewer_wake_ups_than: 1 };
            const result = tightenInPasses({ config, selected, options: {}, logger: quiet }, made => made, () => undefined);
            expect(replay.mock.calls.some(([kind]) => kind === "screen")).toBe(true);
            expect(replay.mock.calls.some(([kind]) => kind === "confirm")).toBe(confirms);
            expect(result !== null).toBe(confirms);
        } finally {
            for (const spy of [replay, margin, ...stubs, ledger]) spy.mockRestore();
        }
    });

    it("takes no clock with a sampled long run from the passes with late openings in place of a proven one", async () => {
        const config = await loadConfigFromFile(config_paths.ACCUMULATOR_320);
        const ids = Object.keys(original);
        const enabled = (windows: SerializableClockWindows) => ids.reduce((sum, id) => sum + enabledOf(windows[id]), 0);
        const costOf = (windows: SerializableClockWindows) => 5 * enabled(windows);
        const selected = coordinatedSelected(period, structuredClone(original), costOf(original), [6, 8]);
        const ledger = vi.spyOn(wakeLedger, "ledgerOfStock").mockReturnValue({
            from_tick: period, to_tick: 3 * period, ticks: 2 * period, wake_ups: 2, wake_ups_per_minute: 300, rows: ids.map(id => ledgerRow(id)),
        });
        const replay = vi.spyOn(checks, "verifiedCheck").mockImplementation((_kind, _config, windows) => {
            const ranges = windowRangesOf(windows);
            // the first pass of each branch holds down to two thirds of the windows, so that the second has something to find
            const holds = ledger.mock.calls.length % 2 === 0 || 3 * enabled(ranges) >= 2 * enabled(original);
            return { result: {} as checks.AsBuiltRun["result"], stock: stockFor(ranges), check: { holds, actual_output_items: 16, start_phases_checked: 1,
                first_judged_tick: period, wake_ups: wakeUpsOf(period, costOf(ranges)), long_run_proven: enabled(ranges) === enabled(original) } };
        });
        const margin = holdingShifts();
        const stubs = stubExport(period, [[6], [8]]);
        const offered_in_pass: number[] = [];
        try {
            const result = tightenInPasses({ config, selected, options: {}, logger: quiet }, made => {
                offered_in_pass.push(ledger.mock.calls.length);
                return made;
            }, () => undefined);
            expect(offered_in_pass).toEqual([]);
            expect(result).toBeNull();
            expect(ledger.mock.calls).toHaveLength(4);
        } finally {
            for (const spy of [replay, margin, ...stubs, ledger]) spy.mockRestore();
        }
    });

    it("ships the usual pass when its verified merge beats the late-opening pass", async () => {
        const sample = await loadConfigFromFile(config_paths.ACCUMULATOR_320);
        const config = { ...sample, setpoint: { ...sample.setpoint, copies: 1, items_per_second: 20 },
            inserters: sample.inserters.map((inserter, i) => [6, 8].includes(inserter.id ?? i + 1) ? inserter
                : { ...inserter, overrides: { ...inserter.overrides, enable_control: { mode: "ALWAYS" as const } } }),
        };
        const options = { logger: quiet, modulo_blueprint: false };
        const initial: SerializableClockWindows = {
            "inserter:6": original["inserter:6"], "inserter:8": [{ start: 3, end: 15 }],
        };
        const ranges = new Map(Object.entries(initial).map(([id, windows]) =>
            [id, windows.map(({ start, end }) => OpenRange.from(start, end))] as const));
        const model = unclockedRunBuild.unclockedRun(config, options);
        const plan = { ...model, run: { ...model.run, duration: Duration.ofTicks(period) } };
        const clock = unclocked.clockOfPlan(model, { lane_hand_room: "never" });
        const original_export = unclocked.exportClock(plan, clock, ranges, options);
        const history = trialCore.runClockOnBuild(config, ranges, period, quiet);
        const counters = { ticks: period, wired_inserters: 2, unwired_inserters: 0, copies: 1, deciders: null,
            inserters: Object.keys(initial).map(inserter_id => ({ inserter_id, switch_ons_per_minute: 100 })),
        } as InserterCounters;
        const checkOf = (wake_ups_per_minute: number, holds = true, phases = 1): AsBuiltStabilityCheck => ({
            holds, actual_output_items: original_export.stability_check.expected_output_items, start_phases_checked: phases,
            first_judged_tick: period, counters, wake_ups: wakeUpsOf(period, wake_ups_per_minute),
        });
        const selected: TightenSelectedInput = {
            id: "takt_batches_observed", maker: "planned-belt-slack", label: "", description: "", verdict: "stable",
            strategy: { id: "takt_batches", tuning_method: "observed", output_swings: original_export.used_terminal_swing_count,
                routing: { router: "direct" }, settings: { output_count: { kind: "output_swings", count: original_export.used_terminal_swing_count },
                    window_cycle: [], belt_pickups: [] } },
            belt: original_export.belt, period, clock_windows: initial, wake_ups: 100, as_built_holds: true, wired_inserters: [6, 8],
            used_lcm: original_export.used_lcm, used_terminal_swing_count: original_export.used_terminal_swing_count,
            always_on_reasons: original_export.always_on_reasons, fuel_hand_room_ticks: original_export.fuel_hand_room_ticks,
            disturbance_trial: null, shared_lane_losses: undefined,
        };
        const tried: number[] = [];
        const replay = vi.spyOn(checks, "verifiedCheck").mockImplementation((_kind, _build, windows, _cycle, _logger, phases, ...rest) => {
            const current = windowRangesOf(windows);
            const [a] = current["inserter:6"], [b] = current["inserter:8"];
            const close = Math.abs(a.start - b.start) <= 2 && Math.abs(a.end - b.end) <= 2;
            if (rest[4] === "loop-windows") return { result: history, check: checkOf(20, true, phases) };
            if (rest.at(-1) === "long-run") return { result: history, check: checkOf(100), stock: stockFor(initial) };
            const late = a.start === 13 || b.start === 15;
            const cost = late ? 25 : 50;
            const holds = late || (close && (a.start !== b.start || a.end !== b.end));
            if (phases === trialCore.FULL_CHECK_START_PHASES) tried.push(cost);
            return { result: history, check: checkOf(cost, holds, phases) };
        });
        const ledger = vi.spyOn(wakeLedger, "ledgerOfStock").mockReturnValue({
            from_tick: period, to_tick: 3 * period, ticks: 2 * period, wake_ups: 2, wake_ups_per_minute: 100,
            rows: Object.keys(initial).map(id => ledgerRow(id)),
        });
        const margin = vi.spyOn(trialCore, "runClockOnBuild").mockReturnValue({ ...history, stability_check: { ...history.stability_check, holds: true } });
        const planner = vi.spyOn(unclockedRunBuild, "unclockedRun").mockReturnValue(plan);
        const plannedClock = vi.spyOn(unclocked, "clockOfPlan").mockReturnValue(clock);
        const loss = vi.spyOn(trials, "disturbanceTrialVerdictOf").mockReturnValue({
            disturbance_trial: { survives: true, broken_by: [], recovered_after_window_cycles: 1 },
        });
        const means = vi.spyOn(trialLongRun, "wakeUpsFromStartsOf").mockReturnValue(null);
        try {
            const run = runTightenSelectedTask(config, selected, options);
            expect(tried).toEqual([50, 25]);
            expect(run?.alternatives[0].assessment.wake_ups_per_minute).toBe(50);
            expect(run?.merged_windows?.[0].assessment.wake_ups_per_minute).toBe(20);
        } finally {
            for (const spy of [replay, ledger, margin, planner, plannedClock, loss, means]) spy.mockRestore();
        }
    });
});

it("proves a zero-wake second pass against the windows the first pass started from", async () => {
    const period = 32;
    const { config, id, stockFor, checkOf, selectedOf, ledger } = await machineInput(period);
    const original = [{ start: 1, end: 9 }, { start: 17, end: 28 }];
    // the first pass closed the first window a tick early on a hand that still held an item
    const first_pass = [{ start: 1, end: 8 }, { start: 17, end: 28 }];
    const stock = stockFor(first_pass, [9]);
    const secondOnly = (ranges: readonly { start: number; end: number }[]) =>
        JSON.stringify(ranges[0]) === JSON.stringify(first_pass[0]) && JSON.stringify(ranges[1]) !== JSON.stringify(first_pass[1]);
    const replay = vi.spyOn(checks, "verifiedCheck").mockImplementation((_kind, _config, windows, ...rest) => {
        const ranges = windowRangesOf(windows)[id];
        const screening = isTighteningScreen(rest.at(-1));
        return { result: {} as checks.AsBuiltRun["result"], check: checkOf(0, screening && secondOnly(ranges)), stock: stockFor(ranges, [9]) };
    });
    const proofs = () => replay.mock.calls.filter(([, ...args]) => !isTighteningScreen(args.at(-1)));
    try {
        const input = { config, selected: selectedOf(first_pass, 50), options: {}, logger: quiet, recorded: { stock, check: checkOf(50) } };
        expect(tightenVerifiedClock({ ...input, original: { [id]: original } })).toBeNull();
        expect(replay.mock.calls.some(([, , windows]) => secondOnly(windowRangesOf(windows)[id]))).toBe(true);
        expect(proofs()).toHaveLength(0);
        replay.mockClear();
        expect(tightenVerifiedClock(input)).toBeNull();
        expect(proofs().length).toBeGreaterThan(0);
    } finally {
        replay.mockRestore();
        ledger.mockRestore();
    }
});

describe("decider grouping", () => {
    const period = 32;
    // two chest-fed inserters that share one decider, and a machine-fed one on a decider of its own
    const [a, b, c] = [3, 4, 2];
    const id = (number: number) => `inserter:${number}`;
    const shared = [{ start: 1, end: 12 }, { start: 17, end: 28 }];
    const lone = [{ start: 3, end: 10 }, { start: 19, end: 26 }];
    const stockOf = (windows: SerializableClockWindows): StockRecording => ({ ticks: 3 * period, machines: [],
        inserters: [a, b, c].map(number => sleepySeries(id(number), period, windows[id(number)])) });
    const enabled = (windows: SerializableClockWindows) => [a, b, c].reduce((sum, number) => sum + enabledOf(windows[id(number)]), 0);
    const screened = async (waking: readonly number[]) => {
        const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
        const windows = { [id(a)]: shared, [id(b)]: shared, [id(c)]: lone };
        const checkOf = (per_minute: number, holds = true) => ({ holds, actual_output_items: 16, start_phases_checked: 1,
            first_judged_tick: period, wake_ups: wakeUpsOf(period, per_minute) });
        const ledger = vi.spyOn(wakeLedger, "ledgerOfStock").mockReturnValue({
            from_tick: period, to_tick: 3 * period, ticks: 2 * period, wake_ups: 1, wake_ups_per_minute: 150,
            rows: [a, b, c].map(number => ledgerRow(id(number), { machine: waking.includes(number) ? 1 : 0, inserter: 0 })),
        });
        // every narrower clock screens cheaper; none passes confirmation
        const replay = vi.spyOn(checks, "verifiedCheck").mockImplementation((_kind, _config, candidate, ...rest) => {
            const ranges = windowRangesOf(candidate);
            return { result: {} as checks.AsBuiltRun["result"], stock: stockOf(ranges),
                check: checkOf(enabled(ranges), rest[2] !== trialCore.FULL_CHECK_START_PHASES) };
        });
        const margin = holdingShifts();
        try {
            const selected = coordinatedSelected(period, windows, enabled(windows), [a, b, c]);
            expect(tightenVerifiedClock({ config, selected, options: {}, logger: quiet,
                recorded: { stock: stockOf(windows), check: checkOf(enabled(windows)) } })).toBeNull();
            return replay.mock.calls.filter(([, ...args]) => args[4] !== trialCore.FULL_CHECK_START_PHASES)
                .map(([, , candidate]) => windowRangesOf(candidate));
        } finally {
            for (const spy of [replay, margin, ledger]) spy.mockRestore();
        }
    };
    const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);

    it("rejects narrowing one of two inserters that share a decider before running it, and still narrows a lone one", async () => {
        const candidates = await screened([a, c]);
        expect(candidates.some(windows => !same(windows[id(c)], lone))).toBe(true);
        expect(candidates.filter(windows => !same(windows[id(a)], windows[id(b)]))).toEqual([]);
    });

    it("narrows two inserters that share a decider alike", async () => {
        const candidates = await screened([a, b, c]);
        expect(candidates.some(windows => !same(windows[id(a)], shared) && same(windows[id(a)], windows[id(b)]))).toBe(true);
        expect(candidates.filter(windows => !same(windows[id(a)], windows[id(b)]))).toEqual([]);
    });

    const countsOf = (switch_ons: Record<string, number>) => ({ ticks: period, wired_inserters: 3, unwired_inserters: 0, copies: 1,
        deciders: null, inserters: Object.entries(switch_ons).map(([inserter_id, switch_ons_per_minute]) =>
            ({ inserter_id, switch_ons_per_minute })) }) as unknown as InserterCounters;
    const accepts = (deciders: number[][], after: Record<string, number>, before: Record<string, number> = { [id(a)]: 100, [id(b)]: 100, [id(c)]: 100 }) => {
        const selected = { verdict: "stable", wake_ups: 300, disturbance_trial: null, as_built_holds: true,
            clock_windows: { [id(a)]: shared, [id(b)]: shared, [id(c)]: lone }, wired_inserters: [a, b, c] } as unknown as TightenSelectedInput;
        const clock = { verdict: "stable", ranking: { wake_ups_per_minute: 200 }, assessment: { holds: true, disturbance_trial: null },
            result: { schedule: { inserter_combinators: deciders.map((inserter_ids, index) => ({ entity_number: index + 4, inserter_ids })) },
                stability_check: { as_built: { counters: countsOf(after) } } } } as unknown as ClockAlternative;
        return acceptsTightenedClock(selected, clock, false, countsOf(before));
    };

    it("accepts a tightened clock that keeps or joins the selected clock's deciders without more signals", () => {
        expect(accepts([[a, b], [c]], { [id(a)]: 100, [id(b)]: 100, [id(c)]: 100 })).toBe(true);
        expect(accepts([[a, b, c]], { [id(a)]: 100, [id(b)]: 100, [id(c)]: 100 })).toBe(true);
    });

    it("rejects an extra modulo combinator from Slice 3 while allowing base-only edits", () => {
        const before = { [id(a)]: [{ start: 8, end: 13 }, { start: 26, end: 29 }] };
        const edited = { [id(a)]: [{ start: 10, end: 13 }, { start: 26, end: 29 }] };
        const repeating = { [id(c)]: [2, 10, 18, 26].map(tick => ({ start: tick, end: tick })) };
        const schedule = { inserter_combinators: [[a], [c]].map((inserter_ids, index) => ({ entity_number: index + 4, inserter_ids })) };
        const counters = countsOf({ [id(a)]: 100, [id(c)]: 100 });
        const clockOf = (clock_windows: SerializableClockWindows) => {
            const moduli = new Set(Object.values(clock_windows).map(ranges =>
                splitClockWindows(ranges.map(({ start, end }) => OpenRange.from(start, end)), period)?.modulus)
                .filter(modulus => modulus !== undefined));
            const plain_count = 3 + schedule.inserter_combinators.length;
            return {
                verdict: "stable", ranking: { wake_ups_per_minute: 200 },
                assessment: { holds: true, wake_ups_per_minute: 200, disturbance_trial: null },
                result: {
                    clock_windows, simulation_duration: { ticks: period }, output_cycle_plan: {}, schedule,
                    blueprint: { entities: Array.from({ length: plain_count }) },
                    modulo_blueprint: { entities: Array.from({ length: plain_count + moduli.size }) },
                    stability_check: { as_built: { holds: true, counters } },
                },
            } as unknown as ClockAlternative;
        };
        const original = clockOf({ ...before, ...repeating });
        original.assessment.wake_ups_per_minute = 300;
        const tightened = clockOf({ ...edited, ...repeating });
        expect(original.result.modulo_blueprint?.entities).toHaveLength(6);
        expect(tightened.result.modulo_blueprint?.entities).toHaveLength(7);
        const selected = tightenSelectedInputOf(original)!;
        expect(acceptsTightenedClock(selected, original, false, counters)).toBe(true);
        expect(acceptsTightenedClock(selected, tightened, false, counters)).toBe(true);
        expect(acceptsTightenedClock(selected, tightened, false, counters,
            { combinators: original.result.modulo_blueprint!.entities.length })).toBe(false);
    });

    it.each([
        ["splits a shared decider", [[a], [b], [c]], { [id(a)]: 100, [id(b)]: 100, [id(c)]: 100 }],
        ["sends more signals", [[a, b], [c]], { [id(a)]: 100, [id(b)]: 125, [id(c)]: 100 }],
    ])("rejects a tightened clock that %s", (_name, deciders, after) => {
        expect(accepts(deciders, after)).toBe(false);
    });

    it("memoizes identical screened windows across late-opening branches of one tightenInPasses search only", async () => {
        const config = await loadConfigFromFile(config_paths.ACCUMULATOR_320);
        const base = { "inserter:6": [{ start: 0, end: 15 }] };
        const usual = [{ start: 0, end: 12 }];
        const late = [{ start: 3, end: 15 }];
        const selected = coordinatedSelected(32, base, 150, [6]);
        const stock: StockRecording = { ticks: 64, inserters: [], machines: [] };
        const checkOf = (wake_ups_per_minute: number): AsBuiltStabilityCheck => ({
            holds: true, actual_output_items: 1, start_phases_checked: 1,
            wake_ups: wakeUpsOf(64, wake_ups_per_minute),
            counters: { ticks: 64, wired_inserters: 1, unwired_inserters: 0, copies: 1, deciders: 1, inserters: [] },
        });
        const screen_calls: string[] = [];
        vi.spyOn(wakeUpsFromStarts, "hasStockTheClockDoesNotSet").mockReturnValue(false);
        vi.spyOn(proposals, "proposeTightenedWindows").mockReturnValue([
            { ids: ["inserter:6"], cands: [usual], late_open_cands: [late] },
        ]);
        vi.spyOn(trialCore, "runClockOnBuild").mockReturnValue({ stability_check: { holds: true } } as ReturnType<typeof trialCore.runClockOnBuild>);
        vi.spyOn(checks, "verifiedCheck").mockImplementation((kind, _cfg, windows, _p, _l, _ph, _r, _t, _pa, _pc, _sd, _sw, through) => {
            if (kind === "capture") return { result: {} as checks.AsBuiltRun["result"], check: checkOf(150), stock };
            if (kind === "screen") {
                const key = JSON.stringify(windowRangesOf(windows));
                screen_calls.push(key);
                const wakeups = key.includes("\"start\":3") ? 140 : 160;
                const run = { result: {} as checks.AsBuiltRun["result"], check: checkOf(wakeups), stock };
                if (isTighteningScreen(through) && through(wakeups, run)) return null;
                return run;
            }
            return { result: {} as checks.AsBuiltRun["result"], check: checkOf(140), stock };
        });
        try {
            // Within one search, `usual` fails on cost (160 >= 150) in `without` and is cached in `with_late`.
            tightenInPasses({ config, selected, options: {}, logger: quiet }, () => null, () => undefined);
            const usual_key = JSON.stringify({ "inserter:6": usual });
            expect(screen_calls.filter(k => k === usual_key)).toHaveLength(1);

            // A second independent search starts with a fresh memo and runs `usual` again.
            screen_calls.length = 0;
            tightenInPasses({ config, selected, options: {}, logger: quiet }, () => null, () => undefined);
            expect(screen_calls.filter(k => k === usual_key)).toHaveLength(1);
        } finally {
            vi.restoreAllMocks();
        }
    });
});
