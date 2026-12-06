import { expect, it } from "vitest";
import { loadConfigFromFile } from "../../../src/config/loader";
import { ConfigPaths } from "../../../src/config/config-paths";
import { withoutOutsideSupply } from "../../../src/config/outside-supply";
import type { Config } from "../../../src/config";
import { OpenRange } from "../../../src/data-types";
import { copiesRequestOf, requestOf } from "../../../src/crafting/plan/run-backend";
import { copiesSpanSeamInput } from "../../../src/crafting/shared-lane-model";
import { sharedLaneRunsOf } from "../../../src/crafting/shared-lane-verdict";
import { clockSeamInputs } from "../../../src/crafting/trial";
import { recordedCoreRun } from "../core-backend";
import { readControls } from "../../game/builds/clock-controls";

const quiet = { log() {}, warn() {}, error() {}, debug() {}, info() {} };

it("holds the automation science 240 output belt exactly once in the state used to compare repeats", async () => {
    const config = await loadConfigFromFile(ConfigPaths.AUTOMATION_SCIENCE_240);
    const windows = new Map([["inserter:2", [OpenRange.from(1, 37), OpenRange.from(109, 145)]],
        ["inserter:1", [OpenRange.from(0, 50), OpenRange.from(122, 149), OpenRange.from(159, 186), OpenRange.from(215, 215)]]]);
    const { readings } = sharedLaneRunsOf(config);
    const input = copiesSpanSeamInput(withoutOutsideSupply(readings[0].under), windows, 216, readings[0].layouts[0], 4, quiet);
    const answer = recordedCoreRun(copiesRequestOf({ ...input, layout: { ...input.layout, read_output_key: true } }, { copies: true }).text);
    expect(answer.copies.output_key.stacks).toBeGreaterThan(0);
    expect(answer.copies.output_key.occurrences).toBe(1);
});

it("runs the reader through the full backpressure fill and ends on a whole window cycle", () => {
    const { over_hood_turbo_trace: native } = readControls<{ over_hood_turbo_trace: { config: Config; terminal_swings: number; period: number;
        clock_windows: Record<string, { start: number; end: number }[]> } }>("lane-phase-controls.json");
    const config: Config = { ...native.config, overrides: { ...native.config.overrides, terminal_swing_count: native.terminal_swings, judged_start: "backpressure" } };
    const windows = new Map(Object.entries(native.clock_windows).filter(([id]) => ["inserter:1", "inserter:2"].includes(id))
        .map(([id, ranges]) => [id, ranges.map(r => OpenRange.from(r.start, r.end))]));
    const [built, options] = clockSeamInputs(config, windows, native.period, quiet,
        { warmup_window_cycles: 0, simulate_window_cycles: 1, machine_stock: true, factorio_states: false });
    const request = requestOf(built, options);
    const encoded = JSON.stringify({ ...JSON.parse(request.options_text), align_fill: true, read_tick_span: true });
    const answer = recordedCoreRun(JSON.stringify({ config: request.config_text, options: encoded, members: { drops: true } }));
    expect(answer.fills).toHaveLength(1);
    expect(answer.fills[0].fill.ticks % native.period).toBe(0);
    expect(answer.reader_ticks.count).toBe(answer.fills[0].fill.ticks + native.period);
    expect(answer.reader_ticks.last % native.period).toBe(0);
});
