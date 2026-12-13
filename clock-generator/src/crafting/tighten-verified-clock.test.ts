import { describe, expect, it, vi } from "vitest";
import { acceptsTightenedClock, tightenSelectedInputOf, type ClockAlternative } from "./alternatives";
import { ConfigPaths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { createEntityRegistryFromConfig } from "./sequence/config-registry";
import { fuelRoomTicks, laneHandRoomTicks, type SerializableClockWindows } from "./clock";
import { TestConfigPaths } from "../../tests/configs/paths";
import { quiet } from "./generate-blueprint-test-helpers";
import { FactorioInserterState as State } from "../state/factorio-state-names";
import * as trials from "./trial";
import * as wakeLedger from "./wake-ledger";
import type { InserterHandSeries } from "./machine-stock";
import { clockWindowsOf, rangesOfWindowPart, windowRangesOf } from "./timetable";
import { canCloseWindow, proposeTightenedWindows, editedGroupsHoldMargin, marginOf, screenTightening, tightenVerifiedClock } from "./tighten-verified-clock";
import { replaceAlternativeInRuns, type TightenSelectedInput } from "./tighten-selected-task";

const trace = (held: number[]): InserterHandSeries => ({
    inserter_id: "inserter:1", held, held_item: [], status: [],
    factorio_state: held.map(() => State.WORKING),
});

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
        const sample = await loadConfigFromFile(ConfigPaths.AUTOMATION_SCIENCE_240);
        const config = { ...sample, belts: sample.belts.map(belt => ({
            ...belt, lanes: [belt.lanes[0], belt.lanes[0]],
        })) } as typeof sample;
        const beltInput = config.inserters.find(it => it.source.type === "belt")!;
        const room = laneHandRoomTicks(createEntityRegistryFromConfig(config)).get(`inserter:${beltInput.id}`) ?? 0;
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
        const config = await loadConfigFromFile(ConfigPaths.AUTOMATION_SCIENCE_240);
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
        const zero = {
            ...check,
            wake_ups: { ticks: period, wake_ups_per_minute: 0, uncounted_per_minute: { "arm away": 0 }, inserters: [], true_starts_unknown: [] },
        };
        const trial_result = {} as trials.AsBuiltRun["result"];
        const closing = (trim: number) => windows.map(it => ({ start: it.start, end: it.end - trim }));
        const matches = (ranges: ReturnType<typeof windowRangesOf>, trim: number) =>
            JSON.stringify(ranges[id]) === JSON.stringify(closing(trim));
        const replay = vi.spyOn(trials, "runAsBuiltCheck").mockImplementation((_, ranges, ...rest) => {
            const holds = matches(windowRangesOf(ranges), 1) && typeof rest.at(-1) === "function";
            return { result: trial_result, check: { ...zero, holds }, stock: stockAt(holds ? 1 : 2, holds ? held_at_close : 0) };
        });
        const ledger = vi.spyOn(wakeLedger, "ledgerOfStock").mockReturnValue({
            from_tick: period, to_tick: stock.ticks, ticks: period, wake_ups: 1, wake_ups_per_minute: 150,
            rows: [{
                inserter_id: id, input: { machine: 1, inserter: 0 }, output: { machine: 0, inserter: 0 },
                ghost: { input: 0, output: 0 }, empty_hand_enabled_ticks: { pickup: 0, rest: 0 },
            }],
        });
        try {
            expect(tightenVerifiedClock({ config, selected: {
                id: "coordinated_sources", maker: "coordinated-sources", label: "", description: "", verdict: "stable", belt: null,
                period, clock_windows: { [id]: windows }, wake_ups: 150, as_built_holds: true,
                used_lcm: 1, used_terminal_swing_count: 1, fuel_hand_room_ticks: {}, wired_inserters: [inserter_id],
                disturbance_trial: null, shared_lane_losses: undefined,
                strategy: {
                    id: null, tuning_method: null, output_swings: 1, routing: { router: "coordinated_sources" },
                    settings: { output_count: { kind: "output_swings", count: 1 }, window_cycle: [], belt_pickups: [] },
                },
            }, options: {}, logger: quiet, recorded: { stock, check } })).toBeNull();
            expect(replay.mock.calls.some(([, ranges]) => matches(windowRangesOf(ranges), 1))).toBe(true);
            const proofs = replay.mock.calls.filter(args =>
                typeof args.at(-1) !== "function" && matches(windowRangesOf(args[1]), 2));
            expect(proofs).toHaveLength(margin ? 1 : 0);
            expect(replay.mock.calls.every(([, , , , phases]) => phases === trials.AS_BUILT_START_PHASES)).toBe(true);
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
    const config = await loadConfigFromFile(ConfigPaths.ACCUMULATOR_320);
    const unchanged = [{ start: 11, end: 14 }];
    const windows = { "inserter:1": [{ start: 4, end: 8 }], "inserter:2": unchanged };
    const run = vi.spyOn(trials, "runClockOnBuild").mockImplementation((_, moved) => {
        const ranges = windowRangesOf(moved);
        const shift = ranges["inserter:1"][0].start - 4;
        return { stability_check: { holds: shift !== failed && JSON.stringify(ranges["inserter:2"]) === JSON.stringify(unchanged) } } as ReturnType<typeof trials.runClockOnBuild>;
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
    const config = await loadConfigFromFile(ConfigPaths.ACCUMULATOR_320);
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
        rows: ids.map((id, index) => ({
            inserter_id: id, input: { machine: index === 2 ? 0 : 6, inserter: index === 2 ? 2 : 0 },
            output: { machine: 0, inserter: 0 }, ghost: { input: 0, output: 0 }, empty_hand_enabled_ticks: { pickup: 0, rest: 0 },
        })),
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
        const burner = await loadConfigFromFile(TestConfigPaths.AGRICULTURAL_SCIENCE_50_FUEL_ON_NEAR_LANE);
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
                series.factorio_state.fill(State.WAITING_FOR_SOURCE_ITEMS, open, open + delay);
                series.factorio_state.fill(State.WORKING, open + delay, open + window.ticks);
                series.held.fill(1, open + delay, open + delay + 2);
                if (sleep_at_close) series.factorio_state[open + window.ticks - 1] = State.WAITING_FOR_SOURCE_ITEMS;
                if (mixed_closes) {
                    const off = open + window.ticks;
                    if (open < 2 * span) series.held.fill(1, off - 3, off + 1);
                    else series.factorio_state.fill(State.WAITING_FOR_SOURCE_ITEMS, off - 2, off);
                }
            }
        }
        return series;
    };
    const proposals = async (opts: {
        lifted?: boolean; cycles?: number; drill?: boolean; wrapped?: boolean; sleep_at_close?: boolean;
        window_count?: number; mixed_closes?: boolean;
    } = {}) => {
        const base = await loadConfigFromFile(ConfigPaths.ACCUMULATOR_320);
        const chest_id = 1;
        const config = opts.drill ? { ...base,
            chests: [{ id: chest_id, type: "infinity-chest" as const, item_filter: [{ item_name: "battery", request_count: 16 }] }],
            inserters: base.inserters.map(inserter =>
            ids.includes(`inserter:${inserter.id}`) ? { ...inserter, source: { type: "chest" as const, id: chest_id } } : inserter) } : base;
        const ranges = opts.window_count !== undefined
            ? Array.from({ length: opts.window_count }, (_, index) => ({ start: 16 * index + 1, end: 16 * index + 13 }))
            : opts.wrapped ? [{ start: 0, end: 5 }, { start: 26, end: 31 }] : windows;
        const span = opts.window_count === undefined ? period : 16 * opts.window_count;
        const stock = { ticks: span * 3, machines: [], inserters: ids.map((id, index) =>
            seriesOf(id, index === 0 && opts.window_count === undefined ? 8 : 6, ranges, span,
                opts.sleep_at_close ?? false, opts.mixed_closes ?? false)) };
        const ledger = vi.spyOn(wakeLedger, "ledgerOfStock").mockReturnValue({
            from_tick: span, to_tick: stock.ticks, ticks: 2 * span, wake_ups: 2, wake_ups_per_minute: 2,
            rows: ids.map(inserter_id => ({ inserter_id, input: { machine: 1, inserter: 0 }, output: { machine: 0, inserter: 0 },
                ghost: { input: 0, output: 0 }, empty_hand_enabled_ticks: { pickup: 0, rest: 0 } })),
        });
        try {
            return proposeTightenedWindows({ config, stock, selected: {
                period: span, clock_windows: { ...Object.fromEntries(ids.map(id => [id, ranges])), "drill:1": ranges },
                fuel_hand_room_ticks: {},
                ...(opts.lifted && { region_layer: { lifted: [ids[0]] } }),
                ...(opts.drill && { chest_drills: [{ planned: true, enabled_ticks: 1, chest_id }] }),
            } as unknown as TightenSelectedInput, check: {
                holds: true, actual_output_items: 16, start_phases_checked: 1, first_judged_tick: span,
                long_run_cycle_window_cycles: opts.cycles,
            } });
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

    it.each([24, 25])("limits per-window fallback for a group with %s windows", async window_count => {
        const [group] = await proposals({ window_count });
        expect(group.ids).toEqual(ids);
        const fallback = group.fallback ?? [];
        const per_window = fallback.filter(proposal => proposal.replace !== undefined);
        expect(per_window).toHaveLength(window_count === 24 ? 24 : 0);
        for (const proposal of per_window) {
            expect(proposal.cands.length).toBeLessThanOrEqual(4);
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

    it("uses only whole-group proposals on multi-cycle orbits", async () => {
        const groups = await proposals({ cycles: 2 });
        expect(groups.map(group => group.ids)).toEqual([ids]);
        expect(groups[0].fallback ?? []).toEqual([]);
        expect(groups).toEqual(await proposals({ cycles: 2 }));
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

it.each(["copies recovery", "one-copy survival", "copies survival", "one-copy not tried",
    "copies not tried", "shared lanes", "sampled starts", "equal cost", "verdict", "holds",
])("rejects a tightened clock with degraded %s", failure => {
    const loss = { survives: true, recovered_after_window_cycles: 2,
        on_copies: { survives: true, recovered_after_window_cycles: 3 } };
    const selected = { verdict: "stable", wake_ups: 10, disturbance_trial: loss,
        as_built_holds: true } as TightenSelectedInput;
    const replacement = {
        verdict: "stable", ranking: { wake_ups_per_minute: 5 },
        assessment: { holds: true, disturbance_trial: structuredClone(loss), wake_ups_from_starts: { mean: 5 } },
    };
    const accepts = () => acceptsTightenedClock(selected, replacement as unknown as ClockAlternative, true);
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
    } } as TightenSelectedInput;
    const replacement = {
        verdict: "stable", ranking: { wake_ups_per_minute: 0 },
        result: { stability_check: { as_built: {} } },
        assessment: { holds: true, disturbance_trial: {
            survives: true, recovered_after_window_cycles: 3,
            on_copies: { survives: true, recovered_after_window_cycles: 6 },
        } },
    } as unknown as ClockAlternative;
    expect(acceptsTightenedClock(selected, replacement, false)).toBe(true);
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
