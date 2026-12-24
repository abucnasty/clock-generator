import "../data/factorio-data-file";
import { describe, expect, it } from "vitest";
import { ConfigSchema, type Config } from "../config";
import { config_paths } from "../config/config-paths";
import { generateClockAlternatives } from "./alternatives";
import { unclockedRun } from "./plan/unclocked-run-build";
import fs from "fs";

const quiet = { log() {}, warn() {}, error() {}, debug() {} };

/** The gear wheel sample with stack inserters and stacks of 4 on the output belt: one output hand needs two input hands */
function gearWheels(change: { second_lane?: boolean; items_per_second?: number; copies?: number }): Config {
    const raw = JSON.parse(fs.readFileSync(config_paths.IRON_GEAR_WHEEL_BULK, "utf8"));
    for (const inserter of raw.inserters) Object.assign(inserter, { prototype: "stack-inserter", stack_size: 16 });
    raw.belts[1].lanes[1].stack_size = 4;
    if (change.second_lane === false) raw.belts[0].lanes[1].ingredient = null;
    const { copies = 1, items_per_second = 2 } = change;
    Object.assign(raw.setpoint, { copies, items_per_second, ...(copies > 1 && { copy_offset: { x: 6, y: 0 } }) });
    return ConfigSchema.parse(raw);
}

describe("a planning run that moves its output only every other window cycle", () => {
    it.each([
        { name: "both input lanes", change: {}, rate: 2 },
        { name: "one input lane", change: { second_lane: false }, rate: 2 },
        { name: "half the rate", change: { items_per_second: 1 }, rate: 1 },
        { name: "30 copies on one input lane", change: { second_lane: false, copies: 30, items_per_second: 60 }, rate: 60 },
    ])("gives a stable clock: $name", ({ change, rate }) => {
        const { alternatives, selected_index } = generateClockAlternatives(gearWheels(change), { logger: quiet });
        expect(alternatives[selected_index].verdict).toBe("stable");
        expect(alternatives[selected_index].assessment.items_per_second).toBe(rate);
    });

    it("plans both input hands of an output hand in one window cycle", () => {
        const { run } = unclockedRun(gearWheels({ second_lane: false }), { logger: quiet });
        const picked = Array.from(run.final_history.getAllTransfers()).find(([id]) => id.id === "inserter:1")![1]
            .reduce((sum, transfer) => sum + transfer.amount, 0);
        expect(run.duration.ticks).toBe(480);
        expect(picked).toBe(32);
    });
});
