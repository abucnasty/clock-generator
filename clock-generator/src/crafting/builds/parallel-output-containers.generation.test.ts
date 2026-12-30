import { describe, expect, it } from "vitest";
import type { Config } from "../../config";
import { itemRef } from "../../data/item-ref";
import { plantIntoCars } from "../../../tests/crafting/container-output.fixture";
import { bestOfContainerWindows, highestContainerSwingCount } from "../generate/container-ways";
import { generateClockForConfig, generateClockWithSwingBackoff } from "../generate/generate-clock";
import type { BlueprintGenerationResult } from "../plan/unclocked-run-types";

const quiet = { log() {}, warn() {}, error() {}, debug() {} };
const withSwings = (config: Config, terminal_swing_count: number): Config => ({ ...config, overrides: { ...config.overrides, terminal_swing_count } });
const clockOf = (config: Config) => generateClockForConfig(config, { logger: quiet, verify_as_built: true });

/** The items each inserter moved while the clock alone ran the build */
function movedBy(clock: BlueprintGenerationResult): Record<string, number> {
    return Object.fromEntries(clock.clock_only_run!.transfer_history.entities.map(({ entity_id, transfers }) =>
        [entity_id, transfers.reduce((sum, transfer) => sum + transfer.amount, 0)]));
}

describe("a plant that fills two cars, each emptied into two rocket silos", () => {
    it.each([
        { rate: 10, way: "one at a time, where the plant crafts almost all the time" },
        { rate: 5, way: "together, where it waits for half of it" },
    ])("makes the combined $rate a second, a quarter at each silo, with the cars filled $way", ({ rate }) => {
        const clock = clockOf(withSwings(plantIntoCars(rate), 4));
        const { as_built, expected_output_items } = clock.stability_check;
        expect(as_built).toMatchObject({ holds: true, actual_output_items: expected_output_items });
        expect(expected_output_items / clock.simulation_duration.ticks * 60).toBeCloseTo(rate, 9);
        const moved = movedBy(clock);
        for (const out_of_a_car of ["inserter:6", "inserter:7", "inserter:8", "inserter:9"]) expect(moved[out_of_a_car]).toBe(expected_output_items / 4);
        const [first, second] = [clock.clock_windows["inserter:4"], clock.clock_windows["inserter:5"]];
        const overlap = first.some(a => second.some(b => a.start <= b.end && b.start <= a.end));
        expect(overlap).toBe(rate === 5);
    });

    it("tries no output swing count that needs more than 12 swings in a row of an inserter out of a car", () => {
        const { swing_backoff_report } = generateClockWithSwingBackoff(plantIntoCars(5), { logger: quiet, verify_as_built: true });
        expect(swing_backoff_report?.stable_terminal_swing_count).toBeGreaterThan(0);
        for (const { terminal_swing_count } of swing_backoff_report!.attempts) expect(terminal_swing_count).toBeLessThanOrEqual(48);
    });

    it("tries to fill the cars one at a time also where filling them together gives no clock", () => {
        const clock = (holds: boolean) => ({ stability_check: { as_built: { holds } } }) as BlueprintGenerationResult;
        const clockFrom = (turns: BlueprintGenerationResult) => bestOfContainerWindows(plantIntoCars(10), quiet, way => {
            if (way !== "turns") throw new Error("too many items together");
            return turns;
        });
        const held = clock(true);
        expect(clockFrom(held)).toBe(held);
        expect(() => clockFrom(clock(false))).toThrow("too many items together");
    });

    it("gives the first refusal of a build that cannot be read", () => {
        const unreadable = plantIntoCars(10, { remove_cargo: true, contents: [{ item: itemRef("rocket-fuel"), count: 1 }] });
        expect(() => bestOfContainerWindows(unreadable, quiet, () => { throw new Error("the first refusal"); })).toThrow("the first refusal");
        expect(highestContainerSwingCount(unreadable)).toBe(Infinity);
    });

    it("limits the swings of the inserter that takes the most, where one car has two and the other has one", () => {
        const plant = plantIntoCars(5);
        const uneven = { ...plant, inserters: plant.inserters.slice(0, -1), chests: plant.chests!.slice(0, -1) };
        expect([highestContainerSwingCount(plant), highestContainerSwingCount(uneven)]).toEqual([48, 24]);
    });

    it("stops where the silos keep their cargo, since they fill up", () => {
        const { as_built, actual_output_items } = clockOf(withSwings(plantIntoCars(10, {}), 4)).stability_check;
        expect(as_built?.holds).toBe(false);
        expect(actual_output_items).toBe(0);
    });
});
