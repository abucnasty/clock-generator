import { isDeepStrictEqual } from "node:util";
import { runObservation } from "./plan/run-backend";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Config } from "../config";
import type { EnableControlOverrideConfig } from "../config/schema";
import { ConfigPaths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { OpenRange } from "../data-types";
import { quiet } from "./generate-blueprint-test-helpers";
import type { StockRecording } from "./machine-stock";
import { runBuild, unclockedRun } from "./plan/unclocked-run";
import { decompressed } from "../../tests/committed-data.cjs";
import { decodeCorpus } from "./plan/run-corpus";
import { askingMembers } from "../../tests/core/core-backend";
import { buildAsBuiltConfig } from "./trial";

// The original simulator with every warm-up key distinct, captured at 35a53566. Match each complete input by value.
interface FullWarmup {
    built: Config; window_cycle_ticks: number; warmup: number; full: number; stock: StockRecording; check: object;
}
const historical = decodeCorpus(decompressed(path.join(__dirname, "fixtures/historical-full-warmup.json.zst"))) as {
    source: string; projections: Record<string, FullWarmup> & {planning: {config: Config; full: {ran: number; plan: object}}};
};
/** The metallurgic science clock of 640/3 ticks as built (fixture): it repeats in 640 whole ticks, 3 window cycles */
async function metallurgic(): Promise<{ built: Config; window_cycle_ticks: number }> {
    const controls = JSON.parse(readFileSync(path.join(__dirname, "fixtures/metallurgic-subtick-controls.json"), "utf8")) as {
        lcm: number; terminal_swing_count: number; window_cycle_ticks: number; clock_windows: Record<string, { start: number; end: number }[]>;
    };
    const sample = await loadConfigFromFile(ConfigPaths.METALLURGIC_SCIENCE_45);
    const config = { ...sample, overrides: { ...sample.overrides, lcm: controls.lcm, terminal_swing_count: controls.terminal_swing_count } };
    const windows = new Map(Object.entries(controls.clock_windows).map(([id, ranges]) => [id, ranges.map(range => OpenRange.from(range.start, range.end))]));
    return { built: buildAsBuiltConfig(config, windows, controls.window_cycle_ticks), window_cycle_ticks: controls.window_cycle_ticks };
}

/** The build with its output inserter (machine 3 into the chest) on a control of its own instead of its clock */
function withOutputOn(built: Config, enable_control: EnableControlOverrideConfig): Config {
    const output = built.inserters.findIndex(inserter => inserter.source.type === "machine" && inserter.sink.type === "chest");
    expect(output).toBeGreaterThanOrEqual(0);
    return { ...built, inserters: built.inserters.map((inserter, index) => index === output ? { ...inserter, overrides: { ...inserter.overrides, enable_control } } : inserter) };
}
const always_true = { operator: "AND" as const, rules: [{ left: { type: "CONSTANT" as const, value: 1 }, operator: ">" as const, right: { type: "CONSTANT" as const, value: 0 } }] };
const never_true = { operator: "AND" as const, rules: [{ left: { type: "CONSTANT" as const, value: 0 }, operator: ">" as const, right: { type: "CONSTANT" as const, value: 1 } }] };

function run(built: Config, window_cycle_ticks: number, warmup: number) {
    return runBuild(built, { logger: quiet, cold_start: true, window_cycle_ticks, warmup_window_cycles: warmup, counter_runs_through: true,
        machine_stock: true, factorio_states: false });
}

/** The counts "so far" of a stock from the start of its run: they count from the cold start, which a stopped warm-up is fewer ticks from */
function fromItsStart(stock: StockRecording | undefined): StockRecording | undefined {
    const counts = ["products_finished", "crafts_started", "results_placed", "fuel_taken", "fuel_put_in"] as const;
    return stock && { ...stock, machines: stock.machines.map(machine => ({ ...machine, ...Object.fromEntries(counts.flatMap(count => {
        const series = machine[count];
        return series === undefined ? [] : [[count, series.map(value => value - series[0])]];
    })) })) };
}

/** The warm-up stopped where `ticks` says, and the run recorded after it is the one recorded after the full warm-up */
function expectStoppedExactly(built: Config, window_cycle_ticks: number, warmup: number,
    ticks: { full: number; ran: number | { before: number; whole_repeats_of: number }; repeat_window_cycles?: number }) {
    const stopped = run(built, window_cycle_ticks, warmup);
    const row = Object.values(historical.projections).find(it =>
        "built" in it && it.window_cycle_ticks === window_cycle_ticks && it.warmup === warmup && isDeepStrictEqual(it.built, built));
    if (!row || !("built" in row)) throw new Error("no historical full warm-up for this complete input");
    expect(row.full).toBe(ticks.full);
    if (typeof ticks.ran === "number") {
        expect(stopped.clock_tick_at_start).toBe(ticks.ran);
    } else {
        expect(stopped.clock_tick_at_start).toBeLessThan(ticks.ran.before);
        expect((ticks.full - stopped.clock_tick_at_start!) % ticks.ran.whole_repeats_of).toBe(0);
    }
    expect(fromItsStart(stopped.machine_stock)).toEqual(row.stock);
    // the stability check reads the repeat the warm-up found only on a build clocked throughout on the run's window
    // cycle, as before; the warm-ups that stop now leave it as the full warm-up does
    const { repeat_window_cycles, repeat_output_items: _items, ...check } = stopped.stability_check;
    expect(repeat_window_cycles).toBe(ticks.repeat_window_cycles);
    expect(check).toEqual(row.check);
}

function planning(config: Config) {
    const warmups: number[] = [];
    const {run} = askingMembers({}, answer => { warmups.push(answer.loops.warm_up); }, () => unclockedRun(config, {logger: quiet}));
    const transfers = [...run.final_history.getAllTransfers().entries()].map(([id, list]) =>
        [id.id, list.map(row => ({...row, tick_range: {...row.tick_range}}))]);
    const {repeat_window_cycles: _cycles, repeat_output_items: _items, ...check} = run.stability_check;
    return {ran: warmups[0], plan: {transfers, check}};
}

describe("the warm-up's stop on a repeated state", () => {
    it("stops a window cycle of p/q ticks only on its whole-tick repeat, in the state the full warm-up ends in", async () => {
        const { built, window_cycle_ticks } = await metallurgic();
        // 80 window cycles of 640/3 ticks run 17,067 whole ticks; the state at 7,467 is 15 repeats of 640 ticks before that
        expectStoppedExactly(built, window_cycle_ticks, 80, { full: 17067, ran: 7467 });
        expect((17067 - 7467) % 640).toBe(0);
    });

    it.each([
        ["constant true", {mode: "CONDITIONAL", rule_set: always_true}, 80, "2"],
        ["four packs at the source", {mode: "CONDITIONAL", rule_set: {operator:"AND", rules:[{
            left:{type:"INVENTORY_ITEM", entity:"SOURCE", item_name:"metallurgic-science-pack"},
            operator:">=", right:{type:"CONSTANT", value:4}}]}}, 80, "3"],
        ["latch with false release", {mode:"CONDITIONAL",rule_set:always_true,latch:{release:never_true}}, 80, "4"],
        ["constant true over forty cycles", {mode: "CONDITIONAL", rule_set: always_true}, 40, undefined],
    ] as const)("refuses the explicit %s rule before simulating", async (_, control, warmup, reference) => {
        const {built, window_cycle_ticks} = await metallurgic();
        const config = withOutputOn(built, structuredClone(control) as EnableControlOverrideConfig);
        if (reference) {
            const historicalInput = historical.projections[reference];
            expect([config, window_cycle_ticks, warmup]).toEqual([historicalInput.built, historicalInput.window_cycle_ticks, historicalInput.warmup]);
        }
        // In the original forty-cycle run the start tick was 8534. Its stock series was never captured.
        expect(() => run(config, window_cycle_ticks, warmup)).toThrow(/inserter:\d+: an explicit CONDITIONAL rule_set is unsupported/);
    });

    it("stops a planning run where its state and its controls' counts and latches repeat, with the plan the full warm-up gives", async () => {
        const config = await loadConfigFromFile(ConfigPaths.AUTOMATION_SCIENCE_240);
        const stopped = planning(config);
        expect(historical.source).toBe("35a53566ed59862627622ba24fae5f9d9e3e568c");
        expect(historical.projections.planning.config).toEqual(config);
        const full = historical.projections.planning.full;
        expect(full.ran).toBe(1440);
        expect(stopped.ran).toBe(1008);
        expect(stopped.plan).toEqual(full.plan);
    });

    it("runs all 1440 warm-up ticks when the planning controls' count grows at every keyed boundary", async () => {
        const config = await loadConfigFromFile(ConfigPaths.AUTOMATION_SCIENCE_240);
        expect(runObservation(config, {}, "growing_control_key", true)).toBe(1440);
    });

    it("keys the planning controls' own counts: an inserter's items picked up move the controls' key", async () => {
        const config = await loadConfigFromFile(ConfigPaths.AUTOMATION_SCIENCE_240);
        expect(runObservation(config, {}, "planning_key_counts", true)).toEqual({ armed: true, changed: true, restored: true });
    });

    it("stops a build clocked throughout on a whole-tick window cycle where it stopped before", async () => {
        // automation science 240's recommended clock of 216 ticks (the record at c507b0f1)
        const config = await loadConfigFromFile(ConfigPaths.AUTOMATION_SCIENCE_240);
        const windows = new Map(Object.entries({ "inserter:1": "28-51 100-123 172-195", "inserter:2": "1-12 37-48 73-84 109-120 145-156 181-192" })
            .map(([id, text]) => [id, text.split(" ").map(range => range.split("-").map(Number)).map(([start, end]) => OpenRange.from(start, end))]));
        // the state repeats every 5 window cycles: 8,640 ticks are 6 repeats after 2,160
        expectStoppedExactly(buildAsBuiltConfig(config, windows, 216), 216, 40, { full: 8640, ran: 2160, repeat_window_cycles: 5 });
    });
});
