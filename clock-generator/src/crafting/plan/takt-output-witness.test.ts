import { afterEach, expect, it, vi } from "vitest";
import "../../../tests/native-session.setup";
import { ConfigSchema, type Config } from "../../config/schema";
import { itemRef } from "../../data/item-ref";
import { stockSeriesOf } from "../wake-ups/machine-stock";
import { Duration, OpenRange } from "../../data-types";
import { runTaktWitnessTask } from "../alternatives/alternatives-tasks";
import { quiet } from "../generate-blueprint-test-helpers";
import * as trial from "../trial/trial";
import { timetableRecordsOf } from "../run-log/timetable";
import { membersAsked } from "./core-result-stock";
import * as plan from "./unclocked-run";
import * as witness from "./takt-output-witness";
import { reportOf, type LossOutcome } from "../trial/disturbance-trial";
import { CIRCUIT_LATENCY_TICKS } from "../../common/rule-constants";
import { phaseOf } from "./witness-feed-gates";
import * as trialCore from "../trial/trial-core";
import * as trialLongRun from "../trial/trial-long-run";
import * as unclockedRunBuild from "./unclocked-run-build";
import * as taktOutputWitnessHelpers from "./takt-output-witness-helpers";
import { fractionalSwingsOf } from "./unclocked-run-types";
import { markMachineOutputShares, markPlannedWithFractionalSwings } from "../sequence/cycle/output-cycle";
import { withMakerLog, type MakerLogEvent } from "../run-log/maker-log";

const period = 240;
const config = ConfigSchema.parse({
    setpoint: { item: { name: "electronic-circuit", quality: "normal" }, items_per_second: 1, copies: 1 },
    machines: [
        { id: 1, recipe: { name: "electronic-circuit", quality: 'normal' as const }, productivity: 0, crafting_speed: 1, position: { x: 0, y: 0 } },
        { id: 2, recipe: { name: "copper-cable", quality: 'normal' as const }, productivity: 0, crafting_speed: 1, position: { x: 0, y: -4 } },
    ],
    inserters: [
        { id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 1, position: { x: -2, y: 0 } },
        { id: 2, source: { type: "belt", id: 2 }, sink: { type: "machine", id: 2 }, stack_size: 1, position: { x: -2, y: -4 } },
        { id: 3, source: { type: "machine", id: 2 }, sink: { type: "machine", id: 1 }, stack_size: 1, position: { x: 0, y: -2 } },
        { id: 4, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 1 }, stack_size: 1, position: { x: 0, y: 2 } },
    ],
    belts: ["iron-plate", "copper-plate"].map((ingredient, i) => ({
        id: i + 1, type: "turbo-transport-belt", lanes: [{ ingredient: itemRef(ingredient), stack_size: 4, lane_end: { kind: "infinite" } }, { ingredient: null, stack_size: 4 }],
    })),
    chests: [{ id: 1, type: "buffer-chest", storage_size: 4800, item_filter: { name: "electronic-circuit", quality: "normal" } }],
}) as Config;

afterEach(() => vi.restoreAllMocks());

function witnessPlan() {
    const built = unclockedRunBuild.unclockedRun(config, { logger: quiet, fractional_swings: true });
    return { ...built, run: { ...built.run, duration: Duration.ofTicks(period), total_expected_output: 4 } };
}

it("uses tick-sized whole bins and refuses a span at the simulation budget", () => {
    expect(taktOutputWitnessHelpers.witnessHorizons(3000)).toEqual({ settledBins: 40, marginBins: 12, drainedSettledBins: 12 });
    expect(taktOutputWitnessHelpers.witnessHorizons(10648)).toEqual({ settledBins: 12, marginBins: 12, drainedSettledBins: 12 });
    const built = witnessPlan();
    built.run.duration = Duration.ofTicks(83334);
    expect(() => witness.outputWitnessClock(built, {})).toThrow(expect.objectContaining({
        reason: expect.objectContaining({ code: "takt_witness_unproved" }),
    }));
});

it("decodes compact clock positions and always-on rows and requests the codec as a member", () => {
    expect(membersAsked({ record_timetable: true, timetable_span_only: true })).toHaveProperty("timetable_runs", true);
    const records = timetableRecordsOf([
        { id: "inserter:1", first_tick: 10, window_cycle_ticks: 4, runs: [[3, 4, 2, 3], [1, 0, 0, 2]] },
        { id: "inserter:2", first_tick: 10, window_cycle_ticks: null, runs: [[4, 4, 1, -1]] },
    ]);
    expect(records.map(row => [10, 11, 12, 13].map(tick => [row.positionAt(tick), row.open(tick), row.heldAt(tick)]))).toEqual([
        [[3, true, 2], [0, true, 2], [1, true, 2], [2, false, 0]],
        [[-1, true, 1], [-1, true, 1], [-1, true, 1], [-1, true, 1]],
    ]);
});

it("keeps the same aligned hands, inputs, start phase and settled grid without a timetable", () => {
    const windows = new Map([["inserter:4", [OpenRange.from(5, 25), OpenRange.from(125, 145)]]]);
    const options = { timeline_recording: { window_cycle_ticks: period, settle_ticks: 300, max_ticks: 0 },
        simulate_window_cycles: 3, machine_stock: true };
    const full = trialCore.runClockOnBuild(config, windows, period, quiet, { ...options, align_fill: true, record_timetable: true });
    const narrow = trialCore.runClockOnBuild(config, windows, period, quiet, {
        ...options, align_fill: true, stock_detail: "hand-inputs",
    });
    expect(narrow.clock_tick_at_start! % period).not.toBe(0);
    expect(narrow.clock_tick_at_start).toBe(full.clock_tick_at_start);
    const handsOf = (run: unclockedRunBuild.TrialRun) => run.machine_stock?.inserters.map(({ held, held_item }) => ({ held, held_item }));
    expect(handsOf(narrow)).toEqual(handsOf(full));
    expect(narrow.machine_stock?.machines.map(row => row.inputs)).toEqual(full.machine_stock?.machines.map(row => row.inputs));
    expect(witness.settledGrid(narrow, "inserter:4", period)?.first).toBe(witness.settledGrid(full, "inserter:4", period)?.first);
    expect(witness.settledGrid(full, "inserter:4", period)?.first).toBeGreaterThan(0);
});

function pipeline(compiled_recovers = true) {
    const check = plan.checkedClock;
    const checked = vi.spyOn(plan, "checkedClock").mockImplementation((candidate, clock, windows, options, extras) => {
        const result = check(candidate, clock, windows, options, extras);
        expect(result.stability_check.as_built).toBeDefined();
        result.stability_check.holds = true;
        result.stability_check.as_built!.holds = true;
        return result;
    });
    const built = witnessPlan();
    vi.spyOn(unclockedRunBuild, "unclockedRun").mockReturnValue(built);
    const simulator = trialCore.runClockOnBuild;
    const original: typeof simulator = (...args) => {
        const replay = simulator(...args);
        const [, windows, , , options] = args;
        if (options === undefined || options.main_clock_shift === undefined) return replay;
        const shift = options.main_clock_shift;

        // Supply and output clocks in this fixture have a holding endpoint unless a test injects a failure.
        const first = { holds: true, actual_output_items: 4, expected_output_items: 4, used_lcm: 1 };
        if (options.first_cycle_stability === true) replay.first_cycle_stability = first;
        if (options.simulate_window_cycles === undefined) replay.stability_check = first;

        // Give each real enable opening one hand, and use the native timetable to check the real windows.
        const arm = replay.machine_stock?.inserters.find(row => row.inserter_id === "inserter:4");
        const ranges = windows.get("inserter:4");
        if (arm !== undefined && ranges !== undefined) {
            const open = (index: number) => {
                const phase = phaseOf(index + replay.clock_tick_at_start! + 1 - shift - CIRCUIT_LATENCY_TICKS, period);
                return ranges.some(range => range.contains(phase));
            };
            for (let i = 0; i < arm.held.length; i++) {
                arm.held[i] = Number(open(i - 1) && !open(i - 2));
                arm.held_item[i] = arm.held[i] > 0 ? { name: "electronic-circuit", quality: "normal" } : null;
            }
        }
        for (const machine of replay.machine_stock?.machines ?? []) {
            for (const { series } of machine.inputs) series.fill(1);
        }
        return replay;
    };
    const samples = vi.spyOn(trialCore, "runClockOnBuild").mockImplementation(original);
    const recoverCompiled = vi.spyOn(trialLongRun, "disturbanceTrialOf").mockImplementation((_config, windows, ticks, expected) => {
        const recovers = Object.keys(windows).length === 1 || compiled_recovers;
        const undisturbed: LossOutcome = { loss: { kind: "none" }, expected_per_bin: expected, bin_ticks: ticks,
            window_cycles_per_bin: 1, recovers, recovered_after_bins: recovers ? 0 : null, stopped_after_ticks: null,
            planned_trials: 1, ticks, trials: [{ plan_index: 0, cut_at: 0, restore_at: 0, until_stopped: false, loss_ticks: 0,
                output_during_loss: 0, stopped_after_ticks: null, output_per_bin: [expected], recovers, recovered_after_bins: recovers ? 0 : null,
                proven: true, ends_in: [expected] }] };
        return reportOf(ticks, expected, undisturbed, [], undefined, []);
    });
    const recoverOutput = vi.spyOn(trial, "disturbanceTrialVerdictOf").mockReturnValue({
        disturbance_trial: { survives: true, broken_by: [], recovered_after_window_cycles: 0, recovered_after_ticks: 0 },
    });
    const run = () => {
        const notes: string[] = [];
        const logger = { ...quiet, log: (note: unknown) => notes.push(String(note)), debug: (note: unknown) => notes.push(String(note)) };
        built.logger = logger;
        const result = runTaktWitnessTask(config, { logger });
        expect(result?.alternatives[0], notes.join("\n")).toBeDefined();
        return result!.alternatives[0].result;
    };
    return { checked, run, samples, original, recoverCompiled, recoverOutput };
}

it("skips output-only qualification when the supply clock passes recovery", () => {
    const { checked, samples, run } = pipeline();
    expect(run().output_witness?.feed_gates).toBeDefined();
    expect(checked).toHaveBeenCalledTimes(1);
    expect(samples.mock.calls.filter(([, windows, , , options]) => windows.size === 1 && options?.main_clock_shift !== undefined)).toHaveLength(0);
});

it.each(["missing compiled clock", "failed compiled recovery"])("fully qualifies the fallback on %s", cause => {
    const { checked, samples, original, run, recoverCompiled, recoverOutput } = pipeline(cause !== "failed compiled recovery");
    if (cause === "missing compiled clock") {
        samples.mockImplementation((...args) => {
            const replay = original(...args);
            if (args[1].size > 1 && args[4]?.simulate_window_cycles === 4 && args[4].start_stock === undefined) delete replay.timetable;
            return replay;
        });
    }
    const result = run();
    expect(result.output_witness?.feed_gates).toBeUndefined();
    expect(checked.mock.calls.at(-1)?.[4]?.witness_program).toBeUndefined();
    const screen = samples.mock.calls.findIndex(([, windows, , , options]) =>
        windows.size > 1 && options?.start_stock === undefined && options?.simulate_window_cycles === 4);
    expect(screen).toBeGreaterThanOrEqual(0);
    expect(checked.mock.invocationCallOrder.at(-1)!).toBeGreaterThan(samples.mock.invocationCallOrder[screen]);
    expect(recoverCompiled).toHaveBeenCalledTimes(cause === "failed compiled recovery" ? 1 : 0);
    expect(recoverOutput).toHaveBeenCalledOnce();
    const replays = samples.mock.calls.filter(([, windows]) => windows.size === 1).map(([, , , , options]) => options);
    expect(replays.some(options => options?.simulate_window_cycles === 42)).toBe(true);
    expect(replays.filter(options => options?.simulate_window_cycles === 3).map(options => options?.main_clock_shift))
        .toEqual(result.output_witness?.start_shifts);
    expect(replays.filter(options => options?.simulate_window_cycles === undefined && options?.main_clock_shift !== undefined)
        .map(options => options?.main_clock_shift)).toEqual(result.output_witness?.start_shifts);
});

it.each(["starvation", "two feeds", "unattributed"])("repairs a drained-screen failure with %s", kind => {
    const { samples, original, run } = pipeline();
    const calls: string[] = [];
    const candidates: Map<string, OpenRange[]>[] = [];
    const starved_attempt = kind === "unattributed" ? 0 : 1;
    const bad_shift_attempt = kind === "two feeds" ? 2 : kind === "unattributed" ? 1 : 0;
    samples.mockImplementation((...args) => {
        const replay = original(...args);
        const [, windows, , , options] = args;
        const stock = replay.machine_stock;
        if (windows.size === 1 || !options?.machine_stock || stock === undefined) return replay;
        const { simulate_window_cycles: cycles, main_clock_shift: shift, start_stock, stock_detail } = options;
        const output = stock.inserters.find(row => row.inserter_id === "inserter:4")!;
        const machine = stock.machines.find(row => row.machine_id === "machine:1");
        if (cycles === 4 && !start_stock && stock_detail === "wake-ups") {
            calls.push("screen");
            candidates.push(windows);
        } else if (start_stock && cycles === 4) {
            calls.push(stock_detail === "full" ? "drained diagnosis" : "drained screen");
            if (candidates.length === starved_attempt) stockSeriesOf(machine!.inputs, itemRef("copper-cable"))!.fill(0);
            if (kind === "unattributed" && candidates.length === 1) output.held_item.fill({ name: "stone", quality: "normal" });
        } else if (shift && cycles === 3) {
            calls.push(stock_detail === "full" ? "shift diagnosis" : "shift");
            if (candidates.length === bad_shift_attempt) {
                if (replay.first_cycle_stability !== undefined) replay.first_cycle_stability.holds = false;
                if (stock_detail === "full") {
                    // Implicate the iron route at the first missed output opening.
                    const table = replay.timetable!.find(row => row.inserter_id === "inserter:4")!;
                    const opening = output.held.findIndex((amount, tick) => tick > 1 && amount > 0) - 1;
                    expect(table.open(table.first_tick + opening)).toBe(true);
                    output.held.fill(0);
                    stockSeriesOf(machine!.outputs, itemRef("electronic-circuit"))!.fill(0);
                    stockSeriesOf(machine!.inputs, itemRef("iron-plate"))![opening - 1] = 0;
                    const iron = stock.inserters.find(row => row.inserter_id === "inserter:1")!;
                    iron.held.fill(0);
                    iron.held[opening - 1] = 1;
                    iron.held_item[opening - 1] = { name: "iron-plate", quality: "normal" };
                }
            }
        } else if (cycles && cycles > 4) calls.push("long");
        return replay;
    });
    expect(run().output_witness?.feed_gates).toBeDefined();
    const expected = kind === "unattributed"
        ? ["screen", "drained screen", "drained diagnosis", "shift", "shift diagnosis", "screen"]
        : ["screen", "drained screen", "screen"];
    expect(calls.slice(0, expected.length)).toEqual(expected);
    const duty = (attempt: number, arm: string) =>
        candidates[attempt].get(arm)?.reduce((sum, range) => sum + range.end_inclusive - range.start_inclusive + 1, 0) ?? period;
    if (starved_attempt) expect(duty(1, "inserter:3")).toBeGreaterThan(duty(0, "inserter:3"));
    if (bad_shift_attempt) {
        expect(calls).toContain("shift diagnosis");
        expect(duty(bad_shift_attempt, "inserter:1")).toBeGreaterThan(duty(bad_shift_attempt - 1, "inserter:1"));
    }
});

it("rejects an unverified item at a shifted start even with the original per-bin counts", () => {
    const { samples, original } = pipeline();
    let injected = false;
    samples.mockImplementation((...args) => {
        const replay = original(...args);
        if (args[1].size > 1 && args[4]?.simulate_window_cycles === 3 && args[4]?.main_clock_shift) {
            const arm = replay.machine_stock?.inserters.find(row => row.inserter_id === "inserter:4");
            if (arm !== undefined && args[4].stock_detail === "hand-items") {
                arm.held_item.fill({ name: "stone", quality: "normal" });
                injected = true;
            }
        }
        return replay;
    });
    const result = runTaktWitnessTask(config, { logger: quiet })?.alternatives[0].result;
    expect(injected).toBe(true);
    expect(result?.output_witness?.feed_gates).toBeUndefined();
});

/** The build with a second cable machine beside the first: inserters 2 and 5 bring copper plate, 3 and 6 pass the cable on */
const two_cable_machines = ConfigSchema.parse({
    ...config,
    setpoint: { ...config.setpoint, items_per_second: 1.5 },
    machines: [...config.machines, { ...config.machines[1], id: 3, position: { x: 4, y: -4 } }],
    inserters: [...config.inserters,
        { ...config.inserters[1], id: 5, sink: { type: "machine", id: 3 }, position: { x: 2, y: -4 } },
        { ...config.inserters[2], id: 6, source: { type: "machine", id: 3 }, position: { x: 2, y: -2 } }],
}) as Config;

/** Two circuit machines, each fed iron plate and copper cable off the two lanes of one belt by one inserter (1 and 3) */
const two_on_a_mixed_belt = ConfigSchema.parse({
    ...config,
    machines: [1, 2].map(id => ({ ...config.machines[0], id, position: { x: 6 * id, y: 0 } })),
    inserters: [1, 2].flatMap(id => [
        { ...config.inserters[0], id: 2 * id - 1, sink: { type: "machine", id }, position: { x: 6 * id - 2, y: 0 } },
        { ...config.inserters[3], id: 2 * id, source: { type: "machine", id }, position: { x: 6 * id, y: 2 } },
    ]),
    belts: [{ ...config.belts[0], lanes: ["iron-plate", "copper-cable"].map(ingredient =>
        ({ ingredient: itemRef(ingredient), stack_size: 4, lane_end: { kind: "infinite" } })) }],
}) as Config;

const witnessOf = (build: Config) => runTaktWitnessTask(build, { logger: quiet })?.alternatives[0];

it("makes the same witness for an exact setpoint as for its decimal", () => {
    const at = (items_per_second: Config["setpoint"]["items_per_second"]) => witnessOf({ ...config, setpoint: { ...config.setpoint, items_per_second } })!.result;
    const exact = at({ numerator: 12, denominator: 11 }), decimal = at(12 / 11);
    expect(exact.simulation_duration.ticks).toBe(330);
    expect(exact.output_witness?.feed_gates).toBeDefined();
    expect(exact.output_witness).toEqual(decimal.output_witness);
    expect(exact.clock_windows).toEqual(decimal.clock_windows);
    expect(exact.stability_check).toEqual(decimal.stability_check);
    expect(exact.blueprint.description).toContain("Setpoint: 12/11 ");
    expect(decimal.blueprint.description).toContain("Setpoint: 1.091 ");
});

it("keeps an inserter that is set to Always on without enable windows", () => {
    expect(witnessOf(config)?.result.clock_windows).toHaveProperty(["inserter:1"]);
    const clock = witnessOf({ ...config, inserters: config.inserters.map(arm => arm.id === 1
        ? { ...arm, overrides: { ...arm.overrides, enable_control: { mode: "ALWAYS" } } } : arm) });
    expect(clock).toMatchObject({ id: "takt_batches_observed_witness", maker: "takt-witness",
        assessment: { holds: true }, result: { always_on_reasons: { "inserter:1": { kind: "override" } } } });
    expect(clock?.result.clock_windows).not.toHaveProperty(["inserter:1"]);
});

it.each([
    { group: "the inserters of both cable machines", build: two_cable_machines, starved: "copper-cable", widened: ["inserter:2", "inserter:5"] },
    { group: "both inserters on the mixed belt", build: two_on_a_mixed_belt, starved: "iron-plate", widened: ["inserter:1", "inserter:3"] },
])("widens $group after one shortage", ({ build, starved, widened }) => {
    const simulate = trialCore.runClockOnBuild;
    const candidates: Map<string, OpenRange[]>[] = [];
    vi.spyOn(trialCore, "runClockOnBuild").mockImplementation((...args) => {
        const replay = simulate(...args);
        const [, windows, , , options] = args;
        if (options?.start_stock !== undefined && options.simulate_window_cycles === 4 && options.stock_detail === "hand-inputs") {
            candidates.push(windows);
            // the first candidate leaves one machine without the ingredient after a drained start
            const machine = replay.machine_stock!.machines.find(row => row.machine_id === "machine:1")!;
            if (candidates.length === 1) stockSeriesOf(machine.inputs, itemRef(starved))!.fill(0);
        }
        return replay;
    });
    expect(witnessOf(build)).toBeDefined();
    expect(candidates.length).toBeGreaterThanOrEqual(2);
    const duty = (attempt: number, arm: string) =>
        candidates[attempt].get(arm)!.reduce((sum, range) => sum + range.end_inclusive - range.start_inclusive + 1, 0);
    expect([...candidates[0].keys()].filter(arm => duty(1, arm) > duty(0, arm)).sort()).toEqual(widened);
});

it("refuses an unverified item picked up on an open supply route at a shifted start", () => {
    // at this rate timed supply inserters save no wake-ups, so the clock leaves the supply routes open
    const open_supply: Config = { ...config, setpoint: { ...config.setpoint, items_per_second: 2 / 3 } };
    const clean = witnessOf(open_supply)!.result;
    expect(clean.output_witness?.feed_gates).toBeUndefined();
    const shift = clean.output_witness!.start_shifts[1];
    const simulate = trialCore.runClockOnBuild;
    vi.spyOn(trialCore, "runClockOnBuild").mockImplementation((...args) => {
        const replay = simulate(...args);
        if (args[1].size === 1 && args[4]?.main_clock_shift === shift && args[4].simulate_window_cycles === 3) {
            const feed = replay.machine_stock!.inserters.find(arm => arm.inserter_id === "inserter:1")!;
            feed.held_item[feed.held.findIndex(amount => amount > 0)] = itemRef("stone");
        }
        return replay;
    });
    const events: MakerLogEvent[] = [];
    expect(withMakerLog(event => events.push(event), () => runTaktWitnessTask(open_supply, { logger: quiet }))).toBeNull();
    expect(events).toContainEqual(expect.objectContaining({ event: "not_made", id: "takt-witness",
        reason: expect.objectContaining({ code: "takt_witness_unproved", inserter: "inserter:1", shift }) }));
});

it("keeps both swing options when no exact window cycle is passed", () => {
    const plan = { ...witnessPlan().run.output_cycle_plan };
    markPlannedWithFractionalSwings(plan);
    markMachineOutputShares(plan, true);
    expect(fractionalSwingsOf(plan)).toEqual({ fractional_swings: true, equal_output_shares: true });
});
