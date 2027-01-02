import { itemLabel, itemRef as fixtureItem, sameItem, type ItemRef } from '../../data/item-ref';
import path from "path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { withoutOutsideSupply } from "../../config/outside-supply";
import type { Config } from "../../config/schema";
import type { Logger } from "../../common/logger";
import { Duration, OpenRange } from "../../data-types";
import { planClockAlternatives } from "../alternatives/alternatives-plan";
import { runAlternativeOf } from "../alternatives/alternatives-run-one";
import { type AlternativeDefinition } from "../alternatives/alternatives-types";
import { roundRobinPollingClock } from "../candidates/round-robin-polling";
import { generateClockForConfig, generateClockWithSwingBackoff } from "../generate/generate-clock";
import type { StockRecording } from "../wake-ups/machine-stock";
import { withMakerLog, type MakerLogEvent } from "../run-log/maker-log";
import { resultEvents } from "../run-log/maker-log-events";
import { copiesDisturbanceTrial } from "../shared-lanes/shared-lane-trial";
import type { ExportedProduct } from "../trial/export-delivery";
import { currentRunBackend } from "../plan/run-backend";
import { checkedClock, clockOfPlan, clockOfWindows } from "../plan/unclocked-run";
import { runBuild, unclockedRun, type UnclockedRun } from "../plan/unclocked-run-build";
import { windowsFromHistory } from "../plan/unclocked-run-helpers";
import { type BuildRun, type GenerateClockOptions } from "../plan/unclocked-run-types";
import { outputArmsOf, targetInsertersOf, targetItemOf, targetMachinesOf } from "../sequence/cycle/target-ends";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { disturbanceTrialVerdictOf } from "../trial/trial";
import { AS_BUILT_START_PHASES, runClockOnBuild } from "../trial/trial-core";
import { startShiftsOf } from "../trial/trial-start-phases";
import {
    armSetsOf, cellsByCycle as stepCellsByCycle, cycleOfIndex, cycleVerdictOf, discoveryRunOf, dutyOf, handRestOf, handsOfStock, keptClockRefusal, outputOfCycle, sameCyclesThrough, settledTaktClock, steadyCycleOf as stepSteadyCycleOf, TAKT_WINDOW_ROOM_LOG, taktWindowRoomApplies, taktWindowRoomClock,
    type ArmSets,
} from "../plan/takt-window-room";
import { cycleAmountsOf, cycleExportShortfalls, exportsOf, type RecordedSpan } from "../plan/takt-cycle-exports";
import { checkTaktPlanningHands, checkTaktReplayHands, TaktOutputHandsError } from "../plan/takt-output-hands";

// A Takt Batches clock whose output windows, read off the planning run, lose hands as built: the terminal machines'
// output block is below their output inserter's hand, so a hand fills only after its window, and the machine waits at
// its block when its inputs drop. The planning run moves 32 over its target in its first window cycle and its target from
// the next on. The mock is hand-written (fixtures/takt-output-block.json).

const MOCK = path.join(__dirname, "..", "fixtures/takt-output-block.json");
const COUNT = 1;
const quiet: Logger = { log: () => { }, warn: () => { }, error: () => { }, debug: () => { } };
/** The options the primary Takt clock is made with (alternatives.ts, primaryDefinition) */
const primary = (extra: GenerateClockOptions = {}): GenerateClockOptions => ({ verify_as_built: true, lane_hand_room: "always", fuel_hand_room: false, ...extra });
const atCount = (config: Config, count: number): Config => ({ ...config, overrides: { ...config.overrides, derive_clock_windows: false, terminal_swing_count: count } });
/** The option that sets the step on a whole-tick Takt call, with the attempt it names */
const STEP = { takt_window_room: { call: "primary" } } as unknown as GenerateClockOptions;

it("refuses a shared grouped planning reference that exceeds the target item total", async () => {
    const sample = await loadConfigFromFile(MOCK);
    const ordinary = atCount(sample, COUNT);
    const plan = unclockedRun(ordinary, { logger: quiet });
    // Keep the shared maker on the same LCM instead of letting it construct a different reference.
    const config = { ...ordinary, overrides: { ...ordinary.overrides, lcm: plan.run.recipe_lcm } };
    expect(() => generateClockWithSwingBackoff(config, primary({ ...STEP, shared_windows: true, logger: quiet })))
        .toThrow(expect.objectContaining({ reason: expect.objectContaining({
            code: "takt_output_hands", stage: "planning", item: "supercapacitor",
        }) }));
});

it("keeps a shared grouped clock that holds as built from an under-target Takt reference", async () => {
    const sample = withoutOutsideSupply(await loadConfigFromFile(config_paths.MILITARY_SCIENCE_240));
    const forced = atCount(sample, 1);
    const config = { ...forced, overrides: { ...forced.overrides, lcm: 1 } };
    const options = primary({ ...STEP, shared_windows: true, logger: quiet });
    const plan = unclockedRun(config, options);
    expect(plan.run.stability_check).toMatchObject({ holds: false, actual_output_items: 0, expected_output_items: 32 });

    const clock = roundRobinPollingClock(plan, options);
    expect(clock?.round_robin_polling?.shared_windows).toBe(true);
    expect(clock?.stability_check.as_built).toMatchObject({ holds: true, actual_output_items: 32, start_phases_checked: 12 });
});

type Windows = Map<string, OpenRange[]>;
const rangesOf = (serialized: Record<string, { start: number; end: number }[]>): Windows =>
    new Map(Object.entries(serialized).map(([id, ranges]) => [id, ranges.map(r => OpenRange.from(r.start, r.end))]));

// ---------- hands counted from what each inserter held (one cycle bin) ----------

interface Hand { inserter: string; item: ItemRef; items: number; drop: number }

/** Every completed hand of the inserters named: a hand starts when the hand rises from empty and ends at the index its drop empties it */
function handsOf(stock: StockRecording, only: ReadonlySet<string>): Hand[] {
    const hands: Hand[] = [];
    for (const series of stock.inserters) {
        if (!only.has(series.inserter_id)) continue;
        let open: { item: ItemRef; items: number } | null = null;
        let previous = 0;
        series.held.forEach((held, index) => {
            if (held > 0 && open === null) open = { item: series.held_item[index]!, items: held };
            if (held > 0 && open !== null) open.items = Math.max(open.items, held);
            if (previous > 0 && held === 0 && open !== null) {
                hands.push({ inserter: series.inserter_id, item: open.item, items: open.items, drop: index });
                open = null;
            }
            previous = held;
        });
    }
    return hands;
}

/** Window cycle k is the stock indices [k·T, (k + 1)·T): a hand counts in the cycle of its drop index, by the step's one bin */
const cycleOfDrop = (drop: number, window_cycle: number) => cycleOfIndex(drop, window_cycle);

type Cells = Map<string, { hands: number; items: number }>;
/** Hands and items per inserter and item, one map a cycle */
function cellsByCycle(hands: Hand[], window_cycle: number): Map<number, Cells> {
    const out = new Map<number, Cells>();
    for (const hand of hands) {
        const cycle = cycleOfDrop(hand.drop, window_cycle);
        const cells = out.get(cycle) ?? new Map();
        const key = `${hand.inserter}|${itemLabel(hand.item)}`;
        const cell = cells.get(key) ?? { hands: 0, items: 0 };
        cell.hands += 1; cell.items += hand.items;
        cells.set(key, cell); out.set(cycle, cells);
    }
    return out;
}
const sorted = (cells: Cells | undefined) => JSON.stringify(Array.from(cells ?? new Map()).sort(([a], [b]) => a.localeCompare(b)));
const outputOf = (cells: Cells | undefined, outputs: ReadonlySet<string>) =>
    Array.from(cells ?? new Map()).filter(([key]) => outputs.has(key.split("|")[0])).reduce((sum, [, cell]) => sum + cell.items, 0);

// ---------- the build's arms, read apart from any clock ----------

interface Arms { roster: string[]; outputs: Set<string>; window_cycle: number }

/** The roster is every arm the plan clocks (its windows' keys over the planning run); the output arms are the target's */
function armsOf(config: Config, recording: BuildRun): Arms {
    const roster = Array.from(windowsFromHistory(recording.final_history, recording.entity_registry, recording.always_enabled_by_config).keys()).sort();
    const registry = createEntityRegistryFromConfig(config), target = targetItemOf(config.setpoint);
    const outputs = new Set(targetMachinesOf(target, registry).flatMap(machine => targetInsertersOf(machine, target, registry).map(inserter => inserter.entity_id.id)));
    return { roster, outputs, window_cycle: recording.duration.ticks };
}

/** The first recorded cycle k ≤ 8 whose cells and output equal cycle k + 1's, on a recording of cycles 0 to 9 */
function steadyCycleOf(recording: BuildRun, arms: Arms): number | null {
    const cells = cellsByCycle(handsOf(recording.machine_stock!, new Set(arms.roster)), arms.window_cycle);
    for (let k = 0; k <= 8; k++) {
        if (sorted(cells.get(k)) === sorted(cells.get(k + 1)) && outputOf(cells.get(k), arms.outputs) === outputOf(cells.get(k + 1), arms.outputs)) return k;
    }
    return null;
}

/** The windows of the transfers that start in cycle k of a planning history, ticks from the cycle's start */
function windowsOfCycle(recording: BuildRun, k: number): Windows {
    const T = recording.duration.ticks;
    const entries = Array.from(recording.final_history.entries(), ([id, transfers]) => [id, transfers
        .filter(t => t.tick_range.start_inclusive >= k * T && t.tick_range.start_inclusive < (k + 1) * T)
        .map(t => ({ ...t, tick_range: OpenRange.from(t.tick_range.start_inclusive - k * T, Math.min(T - 1, t.tick_range.end_inclusive - k * T)) }))] as const);
    return windowsFromHistory({ entries: () => entries[Symbol.iterator]() } as never, recording.entity_registry, recording.always_enabled_by_config);
}

/** The merged cyclic union of ranges over T, a wrapped run counted once, in ticks */
function duty(ranges: readonly { start: number; end: number }[], period: number): number {
    const on = new Uint8Array(period);
    for (const r of ranges) for (let t = r.start; t <= r.end; t++) on[((t % period) + period) % period] = 1;
    return on.reduce((sum, x) => sum + x, 0);
}
/** Gated: a range list that is not empty, with at least one enabled and one disabled tick a window cycle */
const gated = (ranges: readonly { start: number; end: number }[] | undefined, t: number) =>
    ranges !== undefined && ranges.length > 0 && duty(ranges, t) > 0 && duty(ranges, t) < t;

describe("a Takt clock whose output hands fill after their windows", () => {
    let mock: Config;
    let recording: BuildRun;
    let arms: Arms;
    let k: number;

    beforeAll(async () => {
        mock = atCount(await loadConfigFromFile(MOCK), COUNT);
        recording = runBuild(mock, { logger: quiet, simulate_window_cycles: 10, machine_stock: true });
        arms = armsOf(mock, recording);
        k = steadyCycleOf(recording, arms)!;
    }, 120_000);

    it("is clocked on every arm of its plan, gated, and moves the plan's steady cycle as built", () => {
        const result = generateClockWithSwingBackoff(mock, primary({ ...STEP, logger: quiet }));
        const T = arms.window_cycle;
        expect(Object.keys(result.clock_windows).sort()).toEqual(expect.arrayContaining(arms.roster));
        for (const id of arms.roster) expect(gated(result.clock_windows[id], T), id).toBe(true);
        for (const id of arms.outputs) expect(duty(result.clock_windows[id], T), id).toBeLessThanOrEqual(T / 2);
        const reference = cellsByCycle(handsOf(recording.machine_stock!, new Set(arms.roster)), T).get(k)!;
        const run = runClockOnBuild(mock, rangesOf(result.clock_windows), T, quiet,
            { warmup_window_cycles: 10, simulate_window_cycles: 8, machine_stock: true, factorio_states: false });
        const built = cellsByCycle(handsOf(run.machine_stock!, new Set(arms.roster)), T);
        const failing: string[] = [];
        for (let cycle = 0; cycle < 8; cycle++) {
            const cells = built.get(cycle) ?? new Map();
            for (const key of new Set([...reference.keys(), ...cells.keys()])) {
                const want = reference.get(key) ?? { hands: 0, items: 0 }, got = cells.get(key) ?? { hands: 0, items: 0 };
                if (want.hands !== got.hands || want.items !== got.items) failing.push(`${key}|${cycle}: ${got.hands}/${want.hands} hands`);
            }
            expect(Math.abs(outputOf(cells, arms.outputs) - outputOf(reference, arms.outputs)), `output of cycle ${cycle}`).toBeLessThanOrEqual(1);
        }
        expect(failing).toEqual([]);
    }, 300_000);

    it("lists the Takt alternative holding as built, with the step's note on the listed result", () => {
        const config = { ...mock, overrides: { ...mock.overrides, derive_clock_windows: undefined } };
        // the plan lists the primary clock; the log's events of a listing are made from it as a generation makes them (resultEvents)
        const events = withMakerLog(() => { }, () => {
            const { alternatives } = planClockAlternatives(config, { logger: quiet }).primary!;
            const takt = alternatives.find(alternative => alternative.id === "takt_batches_observed")!;
            expect(takt.result.stability_check.as_built?.holds).toBe(true);
            return resultEvents(config, { alternatives, selected_index: 0 }, quiet);
        });
        const listed = events.filter(event => event.event === "takt_listed" && event.id === "takt_batches_observed");
        expect(listed).toHaveLength(1);
        expect(listed[0].note).toMatchObject({ attempt: { call: "primary" }, count: COUNT, steady_cycle: k });
    }, 300_000);

    it("reads its windows off the planning run's steady cycle, whose planning verdict holds", () => {
        expect(k).toBeGreaterThanOrEqual(1);
        const result = generateClockWithSwingBackoff(mock, primary({ ...STEP, logger: quiet }));
        const plan = unclockedRun(mock, { logger: quiet });
        expect(() => checkTaktPlanningHands(plan)).toThrow(TaktOutputHandsError);
        expect(() => checkTaktPlanningHands(plan, k, recording, result.stability_check.actual_output_items)).not.toThrow();
        const steady = clockOfWindows(plan, windowsOfCycle(recording, k), { lane_hand_room: "always" }).windows;
        for (const id of arms.roster.filter(id => !arms.outputs.has(id))) {
            expect(result.clock_windows[id], id).toEqual(steady.get(id)!.map(r => ({ start: r.start_inclusive, end: r.end_inclusive })));
        }
        expect(Math.abs(result.stability_check.actual_output_items - result.stability_check.expected_output_items)).toBeLessThanOrEqual(1);
        expect(result.stability_check.holds).toBe(true);
    }, 300_000);

    it("reads an emitted range back as enabled two ticks later, a wrapped range too", () => {
        const T = arms.window_cycle;
        const emitted: Windows = new Map(arms.roster.map(id => [id, id === "inserter:9" ? [OpenRange.from(T - 10, T - 1), OpenRange.from(0, 5)] : [OpenRange.from(100, 140)]]));
        const run = runClockOnBuild(mock, emitted, T, quiet, { warmup_window_cycles: 2, simulate_window_cycles: 1, machine_stock: true, factorio_states: false });
        for (const series of run.machine_stock!.inserters.filter(series => arms.roster.includes(series.inserter_id))) {
            // the control is the emitted range 2 ticks later, wrapped
            const control = new Uint8Array(T);
            for (const r of emitted.get(series.inserter_id)!) for (let t = r.start_inclusive; t <= r.end_inclusive; t++) control[(t + 2) % T] = 1;
            const mismatches = series.factorio_state.flatMap((state, index) =>
                // stock index i is the state after tick i + 1, which shows the control at tick i + 2
                (state !== "disabled_by_control_behavior") === (control[(index + 2) % T] === 1) ? [] : [index]);
            expect(mismatches, series.inserter_id).toEqual([]);
        }
    }, 120_000);
});

describe("a Takt reference with an aggregate hold and carry across the edge", () => {
    it("accepts the exact physical planning total", async () => {
        const config = await loadConfigFromFile(config_paths.ADVANCED_CIRCUIT_240);
        const plan = unclockedRun(atCount(config, 2), { logger: quiet });
        expect(plan.run.duration.ticks).toBe(528);
        expect(plan.run.stability_check).toMatchObject({ holds: true, actual_output_items: 704, expected_output_items: 704 });
        expect(() => checkTaktPlanningHands(plan)).not.toThrow();
    }, 300_000);

    it("keeps the 704-item settled-reference clock under the existing duty ceiling", async () => {
        const config = await loadConfigFromFile(config_paths.ADVANCED_CIRCUIT_240);
        const build = atCount(config, 2);
        const plan = unclockedRun(build, { logger: quiet });
        const result = settledTaktClock(plan, primary({ ...STEP, logger: quiet }))!;
        expect(result).not.toBeNull();
        const T = result.simulation_duration.ticks;
        expect(T).toBe(528);
        expect(result.stability_check).toMatchObject({
            holds: true, actual_output_items: 704, expected_output_items: 704,
            as_built: { holds: true, actual_output_items: 704, start_phases_checked: 12, long_run_proven: true, long_run_cycle_window_cycles: 5 },
        });

        const windows = rangesOf(result.clock_windows);
        expect([...windows.keys()].sort()).toEqual([...plan.unslacked_windows.keys()].sort());
        expect(keptClockRefusal(result.clock_windows, [...plan.unslacked_windows.keys()], plan.run.output_inserter_ids, T)).toBeNull();
        for (const id of plan.run.output_inserter_ids) expect(dutyOf(result.clock_windows[id], T), id).toBe(264);
        for (const shift of [0, ...startShiftsOf(T, null, AS_BUILT_START_PHASES)]) {
            checkTaktReplayHands(plan, windows, undefined, { main_clock_shift: shift });
        }
        expect(disturbanceTrialVerdictOf(build, result, quiet).disturbance_trial)
            .toMatchObject({ survives: true, recovered_after_window_cycles: 8 });
        expect(copiesDisturbanceTrial(build, result.clock_windows, T, 704, quiet))
            .toMatchObject({ survives: true, recovered_after_window_cycles: 6 });

        const replay = runClockOnBuild(build, windows, T, quiet,
            { simulate_window_cycles: 3, machine_stock: true, factorio_states: false });
        for (const id of ["inserter:2", "inserter:9"]) {
            const arm = replay.machine_stock!.inserters.find(series => series.inserter_id === id)!;
            const held = arm.held.map((quantity, index) => sameItem(arm.held_item[index], fixtureItem('advanced-circuit')) ? quantity : 0);
            for (const cycle of [1, 2]) {
                const begin = cycle * T, end = begin + T;
                let starts = 0, picked = 0, dropped = 0;
                for (let index = begin; index < end; index++) {
                    const delta = held[index] - held[index - 1];
                    if (held[index - 1] === 0 && delta > 0) starts++;
                    picked += Math.max(0, delta);
                    dropped += Math.max(0, -delta);
                }
                expect({ starts, picked, dropped, carryChange: held[end - 1] - held[begin - 1] }, `${id}, cycle ${cycle}`)
                    .toEqual({ starts: 22, picked: 352, dropped: 352, carryChange: 0 });
            }
        }
    }, 300_000);

    it("excludes the grouped clock made from the refused 64-item one-swing reference", async () => {
        const config = await loadConfigFromFile(config_paths.ADVANCED_CIRCUIT_240);
        const listing = planClockAlternatives(atCount(config, 1), { logger: quiet });
        expect(listing.primary?.alternatives ?? []).not.toContainEqual(expect.objectContaining({
            result: expect.objectContaining({
                round_robin_polling: expect.anything(),
                stability_check: expect.objectContaining({ actual_output_items: 64, expected_output_items: 32,
                    as_built: expect.objectContaining({ actual_output_items: 32, holds: true }),
                }),
            }),
        }));
    }, 300_000);
});

describe("a backoff count whose planning run does not hold", () => {
    // the mock with one input inserter left always enabled: the grouped hands' clock refuses it before any check, so the
    // backoff returns the plan's clock unchecked at this count (generate-clock.ts, noPlannedMakerCanHold)
    const withArmsAlways = (config: Config, ids: readonly number[]): Config => ({ ...config, inserters: config.inserters.map(inserter =>
        inserter.id !== undefined && ids.includes(inserter.id) ? { ...inserter, overrides: { ...inserter.overrides, enable_control: { mode: "ALWAYS" } } } : inserter) as Config["inserters"] });
    const withOneArmAlways = (config: Config): Config => withArmsAlways(config, [8]);

    it("reaches the makers and the step where an output arm's hand fills after its window and the step is asked for", async () => {
        const config = withOneArmAlways(atCount(await loadConfigFromFile(MOCK), COUNT));
        const plan = unclockedRun(config, { logger: quiet });
        expect(taktWindowRoomApplies(plan)).toBe(true);
        const ticks = plan.run.duration.ticks;
        expect(Number.isInteger(ticks)).toBe(true);
        expect(taktWindowRoomApplies({ ...plan, run: { ...plan.run,
            duration: Duration.ofTicks(ticks, { numerator: ticks, denominator: 1 }),
        } })).toBe(false);
        expect(taktWindowRoomApplies({ ...plan, run: { ...plan.run, duration: Duration.ofTicks(ticks + 0.5) } })).toBe(false);
        expect(taktWindowRoomApplies({ ...plan, run: { ...plan.run,
            output_cycle_plan: { ...plan.run.output_cycle_plan, fractional_swings_enabled: true },
        } })).toBe(false);
        const lines: string[] = [];
        const result = generateClockForConfig(config, primary({ ...STEP, backoff_count: true, logger: { ...quiet, log: line => lines.push(line) } }));
        expect(result.stability_check.as_built).toBeDefined();
        expect(lines.some(line => line.startsWith("Takt window room:"))).toBe(true);
    }, 300_000);

    it("returns the unchecked clock without the step's option", async () => {
        const config = withOneArmAlways(atCount(await loadConfigFromFile(MOCK), COUNT));
        const result = generateClockForConfig(config, primary({ backoff_count: true, logger: quiet }));
        expect(result.stability_check.as_built).toBeUndefined();
    }, 300_000);

    it("refuses the over-budget reference with always-enabled output arms", async () => {
        // the output inserters 9 and 10 always enabled too: the plan clocks neither, so no roster arm meets O-rest's predicate
        const config = withArmsAlways(atCount(await loadConfigFromFile(MOCK), COUNT), [8, 9, 10]);
        const lines: string[] = [];
        const plan = unclockedRun(config, { logger: { ...quiet, log: line => lines.push(line) } });
        expect(plan.run.stability_check.holds).toBe(false);
        expect(outputArmsOf(config, plan.run.entity_registry).has("inserter:9")).toBe(true);
        const rest = handRestOf(plan.run.entity_registry, "inserter:9");
        expect(rest).not.toBeNull();
        expect(rest!.hand).toBeGreaterThan(rest!.held);
        expect(["inserter:9", "inserter:10"].filter(id => plan.unslacked_windows.has(id))).toEqual([]);
        expect(taktWindowRoomApplies(plan)).toBe(false);
        expect(() => generateClockForConfig(config, primary({ ...STEP, backoff_count: true, logger: quiet })))
            .toThrow(expect.objectContaining({ reason: expect.objectContaining({
                code: "takt_output_hands", stage: "planning", inserter: "inserter:9", allowed_items: 400, picked: 600,
            }) }));

        const attempt = { call: "primary" } as const;
        const events: MakerLogEvent[] = [];
        const outcome = withMakerLog(event => events.push(event), () => taktWindowRoomClock(plan, STEP, attempt));
        expect(events.filter(event => event.event === "takt_step")).toEqual([{
            event: "takt_step", attempt, count: COUNT, steady_cycle: null, transform: "hand_rest", kept: false, outcome: "not_applicable",
        }]);
        const reason = "the plan clocks no target output inserter whose hand exceeds what its machine holds at the output block, "
            + "or the plan uses a non-whole-tick period, an exact period, or fractional swings";
        expect({ kept: outcome.kept, steady_cycle: outcome.steady_cycle, code: outcome.code }).toEqual({
            kept: null, steady_cycle: null, code: "not_applicable",
        });
        expect({ reason: outcome.reason, lines: lines.filter(line => line.startsWith(TAKT_WINDOW_ROOM_LOG)) }).toEqual({
            reason,
            lines: [`${TAKT_WINDOW_ROOM_LOG} primary, count ${COUNT}, steady period none, transform hand_rest, not kept: ${reason}`],
        });
    }, 300_000);

    it("refuses the over-budget reference when hand rest is inapplicable", async () => {
        const config = atCount(await loadConfigFromFile(config_paths.AGRICULTURAL_SCIENCE_250), 2);
        expect(taktWindowRoomApplies(unclockedRun(config, { logger: quiet }))).toBe(false);
        expect(() => generateClockForConfig(config, primary({ ...STEP, backoff_count: true, logger: quiet })))
            .toThrow(expect.objectContaining({ reason: expect.objectContaining({
                code: "takt_output_hands", stage: "planning", inserter: "inserter:12", allowed_items: 800, picked: 816,
            }) }));
    }, 300_000);
});

describe("a Takt clock the window room step checks and does not keep", () => {
    it("leaves the fallback's result as it was made, though the fallback was checked on the same plan", async () => {
        const sample = await loadConfigFromFile(config_paths.UTILITY_SCIENCE_320_METERED_TAKERS);
        const config = { ...sample, overrides: { ...sample.overrides, derive_clock_windows: false } };
        const lines: string[] = [];
        const options = primary({ logger: { ...quiet, log: line => lines.push(line) } });
        const plan = unclockedRun(config, options);
        // a fallback checked on the plan, as the makers before the step check theirs: its verdict is the plan's own object
        const clock = clockOfPlan(plan, options);
        const fallback = checkedClock(plan, clock, clock.windows, options);
        const before = JSON.stringify({ windows: fallback.clock_windows, holds: fallback.stability_check.holds, as_built: fallback.stability_check.as_built,
            actual_output_items: fallback.stability_check.actual_output_items });
        const as_built = fallback.stability_check.as_built;
        const outcome = taktWindowRoomClock(plan, options, { call: "primary" });
        expect(outcome.kept).toBeNull();
        expect(lines.filter(line => line.startsWith("Takt window room:"))).toEqual(["Takt window room: primary, count none, steady period 0, transform hand_rest, not kept: the clock does not hold as built"]);
        expect(JSON.stringify({ windows: fallback.clock_windows, holds: fallback.stability_check.holds, as_built: fallback.stability_check.as_built,
            actual_output_items: fallback.stability_check.actual_output_items })).toBe(before);
        // the very check it was made with, not another check's that reads the same
        expect(fallback.stability_check.as_built).toBe(as_built);
    }, 600_000);
});

describe("the checked equal-share Takt fallback", () => {
    async function atSpeed(speed: number) {
        const sample = atCount(await loadConfigFromFile(MOCK), COUNT);
        return { ...sample, machines: sample.machines.map(machine =>
            machine.id === 2 ? { ...machine, crafting_speed: speed } : machine) };
    }

    function generateWithStep(config: Config) {
        const lines: string[] = [];
        const result = generateClockForConfig(config, primary({ ...STEP, logger: { ...quiet, log: line => lines.push(line) } }));
        return { result, lines };
    }

    it("keeps a passing weighted clock without asking for an equal plan", async () => {
        const { result, lines } = generateWithStep(await atSpeed(29));
        expect(result.stability_check.as_built).toMatchObject({ holds: true, start_phases_checked: 12 });
        expect(lines).toContain("Takt window room: primary, count 1, steady period 1, transform hand_rest, kept: holds as built");
        expect(lines.some(line => line.includes("equal shares"))).toBe(false);
    }, 120_000);

    it("refuses the weighted overage when an eligible equal clock fails the duty check", async () => {
        const config = await atSpeed(23);
        const lines: string[] = [];
        // The target of 800 items is 50 hands. Inserter 9 has 30 of them in 4800 ticks, so it opens every 160 ticks. The hand
        // over the target is that of its opening at 28 x 160 = 4480, and a hand starts to drop in the 5th tick of an opening.
        expect(() => generateClockForConfig(config, primary({ ...STEP, logger: { ...quiet, log: line => lines.push(line) } })))
            .toThrow(expect.objectContaining({ reason: expect.objectContaining({
                code: "takt_output_hands", stage: "planning", item: "supercapacitor", first_excess_tick: 28 * 160 + 5,
            }) }));
        expect(lines).toContain("Takt window room: primary, count 1, steady period 1, transform hand_rest, equal shares, not kept: inserter:10 over ceiling");
    }, 120_000);
});

describe("the planning verdict of a window cycle, measured at the first window cycle", () => {
    const fields = (check: ReturnType<typeof unclockedRun>["run"]["stability_check"]) => ({ holds: check.holds, actual_output_items: check.actual_output_items,
        export_shortfalls: check.export_shortfalls ?? [], full_output_chests: check.full_output_chests ?? [], repeat_window_cycles: check.repeat_window_cycles });
    const cases = [
        ["the mock", MOCK, null],
        ["a build whose output chest is full", path.join(__dirname, "../../../tests/configs/issue-100-electromagnetic-science-buffer-chest.json"), "full_output_chests"],
        ["a build whose export is short", config_paths.PROCESSING_UNIT_80_CIRCUIT_EXPORT, "export_shortfalls"],
    ] as const;
    it.each(cases)("equals the plan's own verdict on %s", async (_name, file, not_empty) => {
        const config = atCount(await loadConfigFromFile(file), 1);
        const plan = unclockedRun(config, { logger: quiet });
        const own = fields(plan.run.stability_check);
        if (not_empty !== null) expect(own[not_empty].length, not_empty).toBeGreaterThan(0);
        const recording = discoveryRunOf(plan);
        expect(fields(cycleVerdictOf(plan, recording, armSetsOf(plan, recording), 0).check)).toEqual(own);
    }, 300_000);
});

describe("Keep's check on the windows a clock exports", () => {
    const T = 100, roster = ["inserter:1", "inserter:2", "inserter:3"], outputs = new Set(["inserter:3"]);
    // inserter 3's window wraps across the window cycle, as the generator exports it: to T − 1, then from 0
    const kept = { "inserter:1": [{ start: 0, end: 9 }], "inserter:2": [{ start: 20, end: 30 }], "inserter:3": [{ start: 70, end: 99 }, { start: 0, end: 19 }] };
    it("keeps a clock whose arms are gated, its output enabled at most half the window cycle", () => {
        expect(keptClockRefusal(kept, roster, outputs, T)).toBeNull();
    });
    it.each([
        ["an empty list", { ...kept, "inserter:2": [] }, { refusal: "empty_windows", inserter: "inserter:2" }],
        ["no entry", { "inserter:1": kept["inserter:1"], "inserter:3": kept["inserter:3"] }, { refusal: "no_windows", inserter: "inserter:2" }],
        ["a list over the whole window cycle", { ...kept, "inserter:2": [{ start: 0, end: 49 }, { start: 50, end: 99 }] }, { refusal: "always_enabled", inserter: "inserter:2" }],
        // the windows made were within the ceiling; a loop's windows that replaced them are not
        ["an output over the ceiling in the windows it exports", { ...kept, "inserter:3": [{ start: 70, end: 99 }, { start: 0, end: 20 }] }, { refusal: "over_ceiling", inserter: "inserter:3" }],
    ])("refuses %s", (_name, clock_windows, refusal) => {
        expect(keptClockRefusal(clock_windows, roster, outputs, T)).toEqual(refusal);
    });
});

describe("the export amounts of a window cycle", () => {
    const amountOf = (span: RecordedSpan, filler: string, item: ItemRef) => {
        let sum = 0;
        for (const [id, transfers] of span.final.entries()) if (id.id === filler) for (const t of transfers) if (sameItem(t.item_name, item)) sum += t.amount;
        return sum;
    };
    it("equal the difference of the final histories of runs one window cycle apart", async () => {
        const config = atCount(await loadConfigFromFile(config_paths.PROCESSING_UNIT_80_CIRCUIT_EXPORT), 1);
        const plan = unclockedRun(config, { logger: quiet });
        const T = plan.run.duration.ticks;
        const pairs = exportsOf(plan).flatMap(it => it.filler_ids.map(filler => ({ filler, item: it.item })));
        expect(pairs.length).toBeGreaterThan(0);
        const span = (n: number): RecordedSpan => {
            const run = runBuild(config, { ...plan.planning_inputs, logger: quiet, simulate_window_cycles: n, raw_transfers: true });
            return { window_cycles: n, raw: run.raw_transfers!, final: run.final_history };
        };
        for (const k of [1, 4]) {
            const shorter = span(k), longer = span(k + 1);
            const measured = cycleAmountsOf(shorter, longer, T, pairs);
            expect(measured.lost, `cycle ${k}`).toBeUndefined();
            for (const { filler, item } of pairs) {
                expect(measured.amounts!.get(filler)?.get(item), `${filler} in cycle ${k}`).toBe(amountOf(longer, filler, item) - amountOf(shorter, filler, item));
            }
        }
    }, 300_000);

    // hand-written records and final histories, laid out as the core returns them; window cycles of 10 ticks
    const record = (start: number, end: number, amount: number) => ({ item: fixtureItem('x'), start, end, amount });
    const history = (amounts: number[]) => ({ entries: () => new Map([[{ id: "inserter:1" }, amounts.map(amount => ({ item_name: fixtureItem('x'), amount }))]]).entries() }) as unknown as RecordedSpan["final"];
    const only = [{ filler: "inserter:1", item: fixtureItem('x') }];
    it("are refused where the trim drops a record of the shorter run that the longer run merges into a window it keeps", () => {
        const shorter: RecordedSpan = { window_cycles: 1, raw: new Map([["inserter:1", [record(8, 9, 2)]]]), final: history([]) };
        const longer: RecordedSpan = { window_cycles: 2, raw: new Map([["inserter:1", [record(8, 9, 2), record(10, 15, 4)]]]), final: history([6]) };
        expect(cycleAmountsOf(shorter, longer, 10, only).lost).toEqual({ filler: "inserter:1", item: { name: "x", quality: "normal" }, window_cycles: 1, amount: 2, why: "trimmed" });
    });
    it("are the longer run's records that end in the cycle where both runs keep every amount", () => {
        const shorter: RecordedSpan = { window_cycles: 1, raw: new Map([["inserter:1", [record(2, 5, 3)]]]), final: history([3]) };
        const longer: RecordedSpan = { window_cycles: 2, raw: new Map([["inserter:1", [record(2, 5, 3), record(12, 16, 4), record(14, 20, 5)]]]), final: history([3, 9]) };
        expect(cycleAmountsOf(shorter, longer, 10, only).amounts?.get("inserter:1")?.get(fixtureItem('x'))).toBe(9);
    });
});

describe("one cycle bin", () => {
    const T = 4;
    const x = fixtureItem("x");
    const stockOf = (held: number[]): StockRecording => ({ ticks: held.length, machines: [], inserters: [{ inserter_id: "inserter:1", held,
        held_item: held.map(h => h > 0 ? x : null), status: [], factorio_state: [] }] });
    // hands of 2 dropped at index 1 and at index 3 = 1·T − 1 (cycle 0), at 5 (cycle 1), at 8 = 2·T (cycle 2), then at 4c + 1 in each cycle c from 3
    const held = Array.from({ length: 40 }, (_, i) => (i === 0 || i === 2 || i === 4 || i === 7 || (i >= 12 && i % 4 === 0) ? 2 : 0));
    const stock = stockOf(held);
    const arms: ArmSets = { roster: ["inserter:1"], outputs: new Set(["inserter:1"]), window_cycle: T };
    it("counts a hand dropped at index k·T − 1 in cycle k − 1 and one dropped at index k·T in cycle k, for every count of the step", () => {
        const hands = handsOfStock(stock, new Set(arms.roster));
        // every check runs, so a wrong bin shows in each count that uses it
        expect(hands.slice(0, 5).map(hand => hand.drop)).toEqual([1, 3, 5, 8, 13]);
        // the steady cycle's cells, and the gate's
        expect.soft(stepCellsByCycle(hands, T).get(0)?.get("inserter:1")?.get(x)).toEqual({ hands: 2, items: 4 });
        expect.soft(stepCellsByCycle(hands, T).get(2)?.get("inserter:1")?.get(x)).toEqual({ hands: 1, items: 2 });
        const gate = cellsByCycle(handsOf(stock, new Set(arms.roster)), T);
        expect.soft(gate.get(0)?.get("inserter:1|x")).toEqual({ hands: 2, items: 4 });
        // the gate's edge at k·T: the hand dropped at index 2·T is cycle 2's, not cycle 1's
        expect.soft(gate.get(1)?.get("inserter:1|x")).toEqual({ hands: 1, items: 2 });
        expect.soft(gate.get(2)?.get("inserter:1|x")).toEqual({ hands: 1, items: 2 });
        // the output of a cycle
        expect.soft([0, 1, 2].map(k => outputOfCycle(stock, arms.outputs, T, k))).toEqual([4, 2, 2]);
        expect.soft(stepSteadyCycleOf(stock, arms)).toBe(1);
        // the runs of k and k + 1 window cycles against the recording: the hand dropped at index 3 dropped at 4 instead is another cycle 0
        const later = stockOf(held.map((h, i) => (i === 3 ? 2 : i === 4 ? 0 : h)));
        expect.soft(sameCyclesThrough(stock, stock, arms, 2)).toBe(true);
        expect.soft(sameCyclesThrough(stock, later, arms, 0)).toBe(false);
    });
});

describe("the listed Takt step event of a clock a retry replaced", () => {
    // one alternative's run and its replacement paths (alternatives.ts, runAlternativeOf), with hand-made definitions of the
    // primary Takt clock on the mock: the step's clock, made inside the log's scope, is noted by its windows
    let mock: Config;
    beforeAll(async () => { mock = atCount(await loadConfigFromFile(MOCK), COUNT); });
    const stepped = () => generateClockWithSwingBackoff(mock, primary({ ...STEP, logger: quiet }));
    const plain = () => generateClockWithSwingBackoff(mock, primary({ logger: quiet }));
    const definitionOf = (run: () => ReturnType<typeof plain>, more: Partial<AlternativeDefinition> = {}): AlternativeDefinition =>
        ({ id: "planned-belt-slack", label: "Takt Batches", description: "", strategy: "batched_swings", run, ...more });
    /** A result with windows of a loop, so the remake without them applies, and not holding as built (`holds`), so it is made */
    const toRemake = (result: ReturnType<typeof plain>) => ({ ...result, loop_windows: { inserter_ids: [], window_count_without_loop_windows: 0 },
        stability_check: { ...result.stability_check, holds: false, as_built: { ...result.stability_check.as_built!, holds: false } } });
    const logOf = (definition: AlternativeDefinition) => {
        const events: MakerLogEvent[] = [];
        const listed = withMakerLog(event => events.push(event), () => {
            const run = runAlternativeOf(definition, mock, quiet)!;
            return resultEvents(mock, { alternatives: run.alternatives, selected_index: 0 }, quiet);
        });
        return { steps: events.filter(event => event.event === "takt_step"), listed: listed.filter(event => event.event === "takt_listed") };
    };

    it("has no note where a remake made without the step replaced the step's kept clock", () => {
        const { steps, listed } = logOf(definitionOf(() => toRemake(stepped()), { withoutLoopWindows: () => definitionOf(plain) }));
        // the held run's step kept a clock, which did not reach the listing
        expect(steps.some(event => event.kept === true)).toBe(true);
        expect(listed).toEqual([{ event: "takt_listed", id: "takt_batches_observed", note: null, cause: "not_noted" }]);
    }, 300_000);

    it("has the replacing run's note where the replacing run passed a kept step, through the copy made for a chest-drill fallback", () => {
        const { listed } = logOf(definitionOf(() => toRemake(plain()), { withoutLoopWindows: () => definitionOf(() => ({ ...stepped(), chest_drills: [] })) }));
        expect(listed).toHaveLength(1);
        expect(listed[0]).toMatchObject({ id: "takt_batches_observed", cause: null, note: { attempt: { call: "primary" }, count: COUNT, transform: "hand_rest" } });
    }, 300_000);

    it("keeps the note through the copy the listing makes", () => {
        const { listed } = logOf(definitionOf(stepped));
        expect(listed).toHaveLength(1);
        expect(listed[0]).toMatchObject({ id: "takt_batches_observed", cause: null, note: { attempt: { call: "primary" } } });
    }, 300_000);
});

describe("the window room step where a window cycle's exports cannot be measured", () => {
    // where a build exports and has an inserter always enabled, the core takes some arms' final-history windows from the plan, so
    // a window cycle's export amounts are not the runs' own: the step makes no clock there, at every window cycle, the first too
    const withFirstArmAlways = (config: Config): Config => ({ ...config, inserters: config.inserters.map((inserter, index) =>
        index === 0 ? { ...inserter, overrides: { ...inserter.overrides, enable_control: { mode: "ALWAYS" } } } : inserter) as Config["inserters"] });

    it("refuses the export amounts of the first window cycle of a build with an inserter always enabled", () => {
        const plan = { run: { duration: { ticks: 60 }, always_enabled_by_config: new Set(["inserter:9"]), entity_registry: { getAll: () => [] } } } as unknown as UnclockedRun;
        const exported = [{ item: { name: "iron-plate", quality: "normal" }, items_per_second: 1, belt_numbers: [1], filler_ids: ["inserter:1"], filler_numbers: [1], taker_ids: [], taker_numbers: [], mixed_ids: new Set(), hand: 1 }] as ExportedProduct[];
        const through = { final_history: { entries: () => new Map().entries() } } as unknown as BuildRun;
        expect(cycleExportShortfalls(plan, exported, 0, through, () => true)).toEqual({ shortfalls: [],
            refused: "the build exports and has an inserter always enabled, whose windows the core takes from the plan" });
    });

    it("makes no verdict of the first window cycle where the build exports and has an inserter always enabled", async () => {
        const config = withFirstArmAlways(atCount(await loadConfigFromFile(config_paths.PROCESSING_UNIT_80_CIRCUIT_EXPORT), 1));
        const plan = unclockedRun(config, { logger: quiet });
        expect(plan.run.always_enabled_by_config.has("inserter:1")).toBe(true);
        const recording = discoveryRunOf(plan);
        const arms = armSetsOf(plan, recording);
        expect(exportsOf(plan).length).toBeGreaterThan(0);
        const verdict = cycleVerdictOf(plan, recording, arms, 0);
        expect({ refused: verdict.refused, code: verdict.code, holds: verdict.check.holds }).toEqual({ holds: false, code: "exports_with_always_enabled",
            refused: "the build exports and has an inserter always enabled, whose windows the core takes from the plan" });
    }, 300_000);

    it("reports the missing steady history without listing the over-budget ordinary reference", async () => {
        const mock = atCount(await loadConfigFromFile(MOCK), COUNT);
        // the step's runs are the only planning runs that ask for the final history without its transitions
        const core = currentRunBackend()!.core;
        const run = core.run.bind(core);
        let refused = 0;
        const spy = vi.spyOn(core, "run").mockImplementation((request: string) => {
            const text = run(request);
            const members = JSON.parse(request).members;
            if (members?.final_history !== true || members.transitions === true) return text;
            refused += 1;
            return JSON.stringify({ ...JSON.parse(text), final_history: { refused: "inserter:1 is left always enabled under a destroyed target" } });
        });
        const lines: string[] = [], events: MakerLogEvent[] = [];
        try {
            expect(() => withMakerLog(event => events.push(event), () =>
                generateClockForConfig(mock, primary({ ...STEP, logger: { ...quiet, log: line => lines.push(line) } })))).toThrow(TaktOutputHandsError);
        } finally {
            spy.mockRestore();
        }
        expect(refused).toBeGreaterThan(0);
        expect(events.filter(event => event.event === "takt_step")).toMatchObject([{ kept: false, outcome: "final_history_refused", count: 1, transform: "hand_rest" }]);   // the line names the same count and transform
        expect(lines.filter(line => line.startsWith(TAKT_WINDOW_ROOM_LOG))).toEqual(["Takt window room: primary, count 1, steady period none, transform hand_rest, not kept: "
            + "the core refused a final history of the step's runs: final_history refused: inserter:1 is left always enabled under a destroyed target"]);
    }, 600_000);
});
