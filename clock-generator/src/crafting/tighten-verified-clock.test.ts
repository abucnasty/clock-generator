import { describe, expect, it, vi } from "vitest";
import { tightenSelectedInputOf, type ClockAlternative } from "./alternatives";
import { ConfigPaths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { createEntityRegistryFromConfig } from "./sequence/config-registry";
import { fuelRoomTicks, laneHandRoomTicks } from "./clock";
import { TestConfigPaths } from "../../tests/configs/paths";
import { quiet } from "./generate-blueprint-test-helpers";
import { FactorioInserterState as State } from "../state/factorio-state-names";
import * as trials from "./trial";
import * as wakeLedger from "./wake-ledger";
import type { InserterHandSeries } from "./machine-stock";
import { clockWindowsOf, rangesOfWindowPart } from "./timetable";
import { canCloseWindow, proposeTightenedWindows, screenTightening, tightenVerifiedClock, MAX_TIGHTEN_SCREENS } from "./tighten-verified-clock";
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
        { source: "machine", held_at_close: 1, screens: 1, reason: "a hand still holding an item at the second edited close" },
        { source: "machine", held_at_close: 0, screens: 2, reason: "a failed one-tick margin" },
        { source: "belt", held_at_close: 0, screens: 2, reason: "a failed one-tick margin" },
    ])("rejects a $source input with $reason", async ({ source, held_at_close, screens }) => {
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
        const replay = vi.spyOn(trials, "runAsBuiltCheck")
            .mockReturnValueOnce({ result: trial_result, check: zero, stock: stockAt(1, held_at_close) })
            .mockReturnValue({ result: trial_result, check: { ...zero, holds: false }, stock: stockAt(2, 0) });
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
            expect(replay.mock.calls.map(([, ranges, , , phases]) => ({
                phases,
                windows: ranges.get(id)?.map(it => [it.start_inclusive, it.end_inclusive]),
            }))).toEqual(Array.from({ length: screens }, (_, index) => ({
                phases: trials.AS_BUILT_START_PHASES,
                windows: windows.map(it => [it.start, it.end - index - 1]),
            })));
        } finally {
            ledger.mockRestore();
            replay.mockRestore();
        }
    });
});

it("screens together first, then breadth first, with at most eight screens", () => {
    const groups = Array.from({ length: 10 }, (_, index) => ({
        ids: [`inserter:${index}`, `inserter:${index + 20}`], cands: [[{ start: 0, end: 1 }], [{ start: 1, end: 2 }]],
    }));
    const screen = vi.fn((_windows: Record<string, unknown>) => null);
    expect(screenTightening({}, groups, 10, screen)).toBeNull();
    expect(screen).toHaveBeenCalledTimes(MAX_TIGHTEN_SCREENS);
    expect(Object.keys(screen.mock.calls[0][0])).toHaveLength(20);
    expect(screen.mock.calls[1][0]).toEqual({ "inserter:0": groups[0].cands[0], "inserter:20": groups[0].cands[0] });
    expect(Object.keys(screen.mock.calls[2][0])).toEqual(groups[1].ids);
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
        expect(result).toEqual([
            { ids: ["inserter:6", "inserter:8"], cands: [[{ start: 0, end: 4 }, { start: 10, end: 11 }]] },
            { ids: ["inserter:5"], cands: [[{ start: 15, end: 16 }]] },
        ]);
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

it("skips zero wakes, fractional periods, fluids and specialized clock protocols before recording", () => {
    const clock = {
        strategy: { routing: { router: "single" } }, assessment: { wake_ups_per_minute: 100 },
        result: { simulation_duration: { ticks: 72 }, output_cycle_plan: {}, schedule: { inserter_combinators: [] },
            stability_check: { as_built: { holds: true } } },
    } as unknown as ClockAlternative;
    expect(tightenSelectedInputOf(clock)).toBeDefined();
    for (const overrides of [{ loop_windows: {} }, { output_witness: {} }, { secondary_planning: {} },
        { primitive_round_robin_polling: {} }, { output_cycle_plan: { exhaust: {} } },
        { simulation_duration: { ticks: 72.5 } }, { stability_check: { as_built: { holds: false } } }]) {
        expect(tightenSelectedInputOf({ ...clock, result: { ...clock.result, ...overrides } } as ClockAlternative)).toBeUndefined();
    }
    expect(tightenSelectedInputOf({ ...clock, assessment: { ...clock.assessment, wake_ups_per_minute: 0 } })).toBeUndefined();
    expect(tightenSelectedInputOf({ ...clock, assessment: { ...clock.assessment, product_kind: "fluid" } })).toBeUndefined();
});
