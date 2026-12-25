import { describe, expect, it } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import type { StockDetail, StockRecording } from "./machine-stock";
import { runClockOnBuild } from "../trial/trial-core";
import { runBuild } from "../plan/unclocked-run-build";

const quiet = { log() { }, info() { }, warn() { }, error() { }, debug() { } };

/** The arrays of a recording: every series of every machine and inserter */
function seriesOf(recording: StockRecording): (readonly unknown[])[] {
    return [
        ...recording.machines.flatMap(m => [...m.inputs.map(({ series }) => series), ...m.outputs.map(({ series }) => series), m.fuel, m.status, m.products_finished, m.crafts_started, m.results_placed, m.crafting_progress, m.bonus_progress]),
        ...recording.inserters.flatMap(i => [i.held, i.held_item, i.status, i.factorio_state]),
    ].filter(series => series !== undefined);
}

describe("the stock recorder", () => {
    it("hands a run every series at the length of the run, with nothing missing, when it records the whole of its request", async () => {
        const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
        const run = runBuild(config, { logger: quiet, machine_stock: true, factorio_states: false, simulate_window_cycles: 2 });
        const stock = run.machine_stock!;
        expect(stock.ticks).toBe(run.recorded_duration.ticks);
        for (const series of seriesOf(stock)) {
            expect(series).toHaveLength(stock.ticks);
            expect(Object.keys(series)).toHaveLength(stock.ticks);
        }
    });

    it("records less of a run for a caller that reads less, and the series it keeps equal those of the full recording", async () => {
        const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
        const recorded = (stock_detail: StockDetail) => runClockOnBuild(config, new Map(), 20, quiet,
            {warmup_window_cycles: 0, simulate_window_cycles: 1, machine_stock: true, stock_detail}).machine_stock!;
        const full = recorded("full");
        expect(full.detail).toBeUndefined();
        const loop_windows = recorded("loop-windows");
        const wake_ups = recorded("wake-ups");
        const hands = recorded("hands");
        expect([loop_windows.detail, wake_ups.detail, hands.detail]).toEqual(["loop-windows", "wake-ups", "hands"]);
        for (const lean of [loop_windows, wake_ups, hands]) {
            expect(lean.ticks).toBe(20);
            expect(lean.inserters.map(it => it.inserter_id)).toEqual(full.inserters.map(it => it.inserter_id));
            lean.inserters.forEach((series, index) => {
                expect(series.held).toEqual(full.inserters[index].held);
                expect(series.status).toEqual([]);
            });
        }
        for (const lean of [loop_windows, wake_ups]) {
            expect(lean.machines.map(it => it.machine_id)).toEqual(full.machines.map(it => it.machine_id));
            lean.machines.forEach((series, index) => {
                for (const column of ["products_finished", "crafts_started", "results_placed"] as const) {
                    expect(series[column]).toEqual(full.machines[index][column]);
                }
                expect(series.inputs).toEqual([]);
                expect(series.status).toEqual([]);
            });
            lean.inserters.forEach((series, index) => expect(series.factorio_state).toEqual(full.inserters[index].factorio_state));
        }
        loop_windows.machines.forEach((series, index) => expect(series.outputs).toEqual(full.machines[index].outputs));
        loop_windows.inserters.forEach((series, index) => expect(series.held_item).toEqual(full.inserters[index].held_item));
        // the hands alone leave out the machines, bar the ones that place their results where inserters take them
        expect(hands.machines.map(it => it.machine_id)).toEqual(full.machines.filter(it => it.results_placed !== undefined).map(it => it.machine_id));
        hands.inserters.forEach(series => expect(series.factorio_state).toEqual([]));
        for (const series of seriesOf(wake_ups)) {
            expect(Object.keys(series)).toHaveLength(series.length);
        }
    });
});
