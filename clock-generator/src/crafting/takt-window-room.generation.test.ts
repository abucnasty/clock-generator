import path from "path";
import { createHash } from "crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { ConfigPaths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import type { Config } from "../config/schema";
import type { Logger } from "../common/logger";
import { OpenRange } from "../data-types";
import { generateClockAlternatives } from "./alternatives";
import { generateClockForConfig, generateClockWithSwingBackoff } from "./generate-clock";
import type { StockRecording } from "./machine-stock";
import type { MakerLogEvent } from "./maker-log";
import { clockOfWindows, runBuild, unclockedRun, windowsFromHistory, type BuildRun, type GenerateClockOptions } from "./plan/unclocked-run";
import { targetInsertersOf, targetItemOf, targetMachinesOf } from "./sequence/cycle/target-ends";
import { createEntityRegistryFromConfig } from "./sequence/config-registry";
import { runClockOnBuild } from "./trial";
import { cycleOfIndex } from "./plan/takt-window-room";

// A Takt Batches clock whose output windows, read off the planning run, lose hands as built: the terminal machines'
// output block is below their output inserter's hand, so a hand fills only after its window, and the machine waits at
// its block when its inputs drop. The planning run moves 32 over its target in its first window cycle and its target from
// the next on. The mock is hand-written (fixtures/takt-output-block.json).

const MOCK = path.join(__dirname, "fixtures/takt-output-block.json");
const COUNT = 1;
const quiet: Logger = { log: () => { }, warn: () => { }, error: () => { }, debug: () => { } };
/** The options the primary Takt clock is made with (alternatives.ts, primaryDefinition) */
const primary = (extra: GenerateClockOptions = {}): GenerateClockOptions => ({ verify_as_built: true, lane_hand_room: "always", fuel_hand_room: false, ...extra });
const atCount = (config: Config, count: number): Config => ({ ...config, overrides: { ...config.overrides, derive_clock_windows: false, terminal_swing_count: count } });
/** The option that sets the step on a whole-tick Takt call, with the attempt it names */
const STEP = { takt_window_room: { call: "primary" } } as unknown as GenerateClockOptions;

type Windows = Map<string, OpenRange[]>;
const rangesOf = (serialized: Record<string, { start: number; end: number }[]>): Windows =>
    new Map(Object.entries(serialized).map(([id, ranges]) => [id, ranges.map(r => OpenRange.from(r.start, r.end))]));

// ---------- hands counted from what each inserter held (one cycle bin) ----------

interface Hand { inserter: string; item: string; items: number; drop: number }

/** Every completed hand of the inserters named: a hand starts when the hand rises from empty and ends at the index its drop empties it */
function handsOf(stock: StockRecording, only: ReadonlySet<string>): Hand[] {
    const hands: Hand[] = [];
    for (const series of stock.inserters) {
        if (!only.has(series.inserter_id)) continue;
        let open: { item: string; items: number } | null = null;
        let previous = 0;
        series.held.forEach((held, index) => {
            if (held > 0 && open === null) open = { item: series.held_item[index], items: held };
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
        const key = `${hand.inserter}|${hand.item}`;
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
function duty(ranges: readonly { start: number; end: number }[], T: number): number {
    const on = new Uint8Array(T);
    for (const r of ranges) for (let t = r.start; t <= r.end; t++) on[((t % T) + T) % T] = 1;
    return on.reduce((sum, x) => sum + x, 0);
}
/** Gated: a range list that is not empty, with at least one enabled and one disabled tick a window cycle */
const gated = (ranges: readonly { start: number; end: number }[] | undefined, T: number) =>
    ranges !== undefined && ranges.length > 0 && duty(ranges, T) > 0 && duty(ranges, T) < T;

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
        const events: MakerLogEvent[] = [];
        const listing = generateClockAlternatives({ ...mock, overrides: { ...mock.overrides, derive_clock_windows: undefined } },
            { logger: quiet, maker_log: event => events.push(event) });
        const takt = listing.alternatives.find(alternative => alternative.id === "takt_batches_observed")!;
        expect(takt.result.stability_check.as_built?.holds).toBe(true);
        const listed = events.filter(event => event.event === "takt_listed" && event.id === "takt_batches_observed");
        expect(listed).toHaveLength(1);
        expect(listed[0].note).toMatchObject({ attempt: { call: "primary" }, count: COUNT, steady_cycle: k });
    }, 300_000);

    it("reads its windows off the planning run's steady cycle, whose planning verdict holds", () => {
        expect(k).toBeGreaterThanOrEqual(1);
        const result = generateClockWithSwingBackoff(mock, primary({ ...STEP, logger: quiet }));
        const plan = unclockedRun(mock, { logger: quiet });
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

describe("a Takt clock that holds as built today", () => {
    it("keeps its windows and its verdict", async () => {
        const config = await loadConfigFromFile(ConfigPaths.ADVANCED_CIRCUIT_240);
        const result = generateClockWithSwingBackoff({ ...config, overrides: { ...config.overrides, derive_clock_windows: false } }, primary({ ...STEP, logger: quiet }));
        expect(result.stability_check.as_built?.holds).toBe(true);
        expect(result.stability_check.holds).toBe(true);
        expect(result.stability_check.actual_output_items).toBe(704);
        // the windows the primary Takt call gave this sample at the branch's base
        expect(createHash("sha256").update(JSON.stringify(result.clock_windows)).digest("hex")).toBe("a9a8f215352f1155196670494c2678c68c17b4e8ad81fd1c5876a35de82e9454");
    }, 300_000);
});

describe("a backoff count whose planning run does not hold", () => {
    // the mock with one input inserter left always enabled: the grouped hands' clock refuses it before any check, so the
    // backoff returns the plan's clock unchecked at this count (generate-clock.ts, noPlannedMakerCanHold)
    const withOneArmAlways = (config: Config): Config => ({ ...config, inserters: config.inserters.map(inserter =>
        inserter.id === 8 ? { ...inserter, overrides: { ...inserter.overrides, enable_control: { mode: "ALWAYS" } } } : inserter) as Config["inserters"] });

    it("reaches the makers and the step where an output arm's hand fills after its window and the step is asked for", async () => {
        const config = withOneArmAlways(atCount(await loadConfigFromFile(MOCK), COUNT));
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

    it("returns the unchecked clock where no output arm's hand fills after its window", async () => {
        const config = atCount(await loadConfigFromFile(ConfigPaths.AGRICULTURAL_SCIENCE_250), 2);
        const result = generateClockForConfig(config, primary({ ...STEP, backoff_count: true, logger: quiet }));
        expect(result.stability_check.as_built).toBeUndefined();
    }, 300_000);
});
