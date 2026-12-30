import path from "node:path";
import { readCommittedJson } from "../../../tests/committed-data.cjs";
import { expect, it, vi } from "vitest";
import { currentRunBackend } from "../plan/run-backend";
import { encodeCorpus } from "../plan/run-corpus";
import { automationRow } from "../../test-data/automation-row";
import { gearSetpoint } from "../../../tests/configs/fractional-setpoint";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { OpenRange } from "../../data-types";
import { ratioOf } from "../../entities/traits/ratio";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { pitchPickupsClock } from "../candidates/pitch-pickups";
import { generateClockForConfig } from "../generate/generate-clock";
import { quiet } from "../generate-blueprint-test-helpers";
import { sharedLaneRunsOf } from "../shared-lanes/shared-lane-layout";
import { copyLaneTakes } from "../shared-lanes/shared-lane-verdict-types";
import { leaveOutBackwardScheduling } from "../../../tests/crafting/backward-scheduling-test-helpers";

// these tests are of the strategies that run before it
leaveOutBackwardScheduling();

it("generates one output hand per 105/4 ticks at the entered gear setpoint", () => {
    const result = generateClockAlternatives(gearSetpoint(), { logger: quiet });
    const selected = result.alternatives[result.selected_index];
    expect(selected).toMatchObject({ id: "takt_batches_observed_subtick", maker: "planned-belt-slack-subtick", verdict: "stable" });
    const made = selected.result;
    const clock = made.blueprint.entities.find(entity => entity.player_description?.startsWith("Clock for"));
    expect(clock?.player_description).toContain("16/7/s.");
    const plan = made.output_cycle_plan;
    expect(ratioOf(plan.production_rate.total_production_rate.amount_per_tick)).toEqual({ numerator: 4, denominator: 105 });
    expect(ratioOf(plan.production_rate.total_production_rate.amount_per_second)).toEqual({ numerator: 16, denominator: 7 });
    expect(ratioOf(plan.total_duration_ticks)).toEqual({ numerator: 105, denominator: 4 });
    expect(made.subtick?.clock).toEqual({ window_cycle_ticks: 105, scale: 4 });
    const output = [...plan.entity_transfer_map.entries()].find(([id]) => id.id === "inserter:2")?.[1];
    expect(output?.items_per_count).toBe(1);
    expect(output && ratioOf(output.total_transfer_count)).toEqual({ numerator: 1, denominator: 1 });
    expect(made.used_terminal_swing_count).toBe(1);
    expect(made.stability_check.expected_output_items).toBe(1);
});

it("keeps the exact period for every candidate, trial and installed clock before rounding", () => {
    const exact = { numerator: 10_499_999_999, denominator: 100_000_000 };
    const ticks = exact.numerator / exact.denominator;
    // The generation project loads the CommonJS build. Observe its clock decisions through the full alternatives run.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const clocks: typeof import("../../common/subtick-window-cycle") = require("../../../dist/common/subtick-window-cycle");
    const counter = vi.spyOn(clocks, "subtickClockForWindowCycle");
    try {
        const result = generateClockAlternatives(gearSetpoint({ numerator: 24_000_000_000, denominator: exact.numerator }, 4), { logger: quiet });
        const choices = counter.mock.calls.flatMap(([value, pair], index) => value === ticks ? [{ pair, decision: counter.mock.results[index].value }] : []);
        expect(choices.length).toBeGreaterThan(0);
        expect(choices.every(choice => choice.decision === null && choice.pair?.numerator === exact.numerator
            && choice.pair.denominator === exact.denominator)).toBe(true);
        const row = automationRow({ machines: 1, pitch: 9, copies: 2, copy_offset: { x: 9, y: 0 }, items_per_second: 2 });
        const { under, layouts } = sharedLaneRunsOf(row).readings[0];
        const expected = readCommittedJson(path.join(__dirname, "..", "fixtures/historical-exact-copy-takes.json.zst"));
        const native = currentRunBackend()!;
        const calls = vi.spyOn(native.core, "run");
        try {
            const taken = copyLaneTakes(under, new Map([["inserter:1", [OpenRange.from(1, 24)]]]), exact, layouts[0], 1, quiet);
            expect(calls).toHaveBeenCalledTimes(1);
            const request = JSON.parse(calls.mock.calls[0][0]);
            expect(JSON.parse(request.options).exact_window_cycle).toEqual(exact);
            expect(JSON.parse(calls.mock.results[0].value)).toMatchObject({ ok: true,
                loops: { fill: 3840, warm_up: 1050, span: 105 },
                fills: [{ window_cycle_ticks: 3840, held_off: 1, fill: { ticks: 3840, end: "repeat", period: 1, phase_ticks: 3838 } }],
            });
            // The copy controls now live in Rust. Compare all their original per-tick takes and stock observations.
            const wire = { ...taken, stops: taken.stops.map(stop => ({ ...stop, pickups: [...stop.pickups] })) };
            expect(JSON.parse(encodeCorpus(wire).text)).toEqual(expected);
        } finally {
            calls.mockRestore();
        }
        for (const alternative of result.alternatives) {
            expect(alternative.result.schedule.counted_ticks).toBe(104);
            expect(alternative.rounded).toMatchObject({ window_cycle_ticks: 104, tried_on_its_window_cycle: false });
        }
    } finally { counter.mockRestore(); }
});

it("prints the requested total and the exact share of each copy on the exported clock", () => {
    const config = gearSetpoint();
    config.setpoint.copies = 2.25;
    const result = generateClockForConfig(config, { logger: quiet });
    const clock = result.blueprint.entities.find(entity => entity.player_description?.startsWith("Clock for"));
    expect(clock?.player_description).toContain("16/7/s over 2.25 copies (64/63/s each)");
});

it("picks a Pitch Pickups timing by output-full ticks counted over all periods of the counter", async () => {
    const config = await loadConfigFromFile(config_paths.IRON_BACTERIA_380_CULTIVATION);
    // a period of 3840/41 ticks
    config.setpoint.items_per_second = 369;
    const lines: string[] = [];
    const logger = { ...quiet, log: (line: string) => { lines.push(line); } };
    const result = pitchPickupsClock(config, { logger, verify_as_built: true, lane_hand_room: "always" });
    expect(result.search).toMatchObject({ kind: "full-hand timing", picked: { row: 4, setting: 0 } });
    const output_full = lines.flatMap(line => Array.from(line.matchAll(/(-?\d+) output-full ticks/g), match => Number(match[1])));
    expect(output_full.length).toBeGreaterThan(0);
    expect(output_full.filter(ticks => ticks < 0)).toEqual([]);
});
