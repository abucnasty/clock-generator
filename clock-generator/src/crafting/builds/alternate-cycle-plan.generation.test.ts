import "../../data/factorio-data-file";
import { describe, expect, it } from "vitest";
import { ConfigSchema, type Config } from "../../config";
import { gearsOfTwoPlateHands } from "../../../tests/configs/gears-of-two-plate-hands";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { unclockedRun } from "../plan/unclocked-run-build";

const quiet = { log() {}, warn() {}, error() {}, debug() {} };

/** The build of the record job `variants-IRON_GEAR_WHEEL_BULK_TWO_PLATE_HANDS`, changed */
async function gearWheels(change: { second_lane?: boolean; items_per_second?: number; copies?: number }): Promise<Config> {
    const config = await gearsOfTwoPlateHands();
    if (change.second_lane === false) config.belts[0].lanes[1]!.ingredient = null;
    const { copies = 1, items_per_second = 2 } = change;
    Object.assign(config.setpoint, { copies, items_per_second, ...(copies > 1 && { copy_offset: { x: 6, y: 0 } }) });
    return ConfigSchema.parse(config);
}

describe("a planning run that moves its output only every other window cycle", () => {
    it.each([
        { name: "one input lane", change: { second_lane: false }, rate: 2 },
        { name: "half the rate", change: { items_per_second: 1 }, rate: 1 },
        { name: "30 copies on one input lane", change: { second_lane: false, copies: 30, items_per_second: 60 }, rate: 60 },
    ])("gives a stable clock: $name", async ({ change, rate }) => {
        const { alternatives, selected_index } = generateClockAlternatives(await gearWheels(change), { logger: quiet });
        expect(alternatives[selected_index].verdict).toBe("stable");
        expect(alternatives[selected_index].assessment.items_per_second).toBe(rate);
    });

    it("plans both input hands of an output hand in one window cycle", async () => {
        const { run } = unclockedRun(await gearWheels({ second_lane: false }), { logger: quiet });
        const picked = Array.from(run.final_history.getAllTransfers()).find(([id]) => id.id === "inserter:1")![1]
            .reduce((sum, transfer) => sum + transfer.amount, 0);
        expect(run.duration.ticks).toBe(480);
        expect(picked).toBe(32);
    });
});
