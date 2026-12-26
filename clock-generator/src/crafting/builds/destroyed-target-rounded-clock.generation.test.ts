import { describe, expect, it } from "vitest";
import { infinityChest, inserter, withTarget } from "../../../tests/crafting/feasibility/feasibility-test-helpers";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { ConfigSchema, type Config } from "../../config/schema";
import { rateDecimal } from "../../config/setpoint-rate";
import { itemRef } from "../../data/item-ref";
import { generateQuietClockAlternatives } from "../alternatives/alternatives";
import { outputCapacityPerSecond } from "../alternatives/alternatives-types";
import { clocksOfTasks } from "../generate-blueprint-test-helpers";

/**
 * The clock of a destroyed target whose window cycle has a fraction runs rounded down, a little faster than the target:
 * it is tried where the machines can destroy that much, and only there. A recycler of speed 1 destroys 32 circuits a second.
 */
const CIRCUIT = "electronic-circuit";
const chest = (id: number) => ({ type: "chest", id }) as const;
const machine = (id: number) => ({ type: "machine", id }) as const;
const arm = { prototype: "stack-inserter", quality: "legendary", stack_size: 16 } as const;

/** A recycler for each speed, each with a car of its own that two inserters empty */
const circuits = (items_per_second: number, speeds: readonly number[] = [1], copies = 1): Config => ConfigSchema.parse({
    setpoint: { item: itemRef(CIRCUIT), items_per_second, copies, counts: "destroyed" },
    machines: speeds.map((crafting_speed, index) => ({
        id: index + 1, recipe: itemRef(`${CIRCUIT}-recycling`), prototype: "recycler", crafting_speed, productivity: 0, result_target: chest(10 + index),
    })),
    belts: [],
    chests: [infinityChest(1, [CIRCUIT]), { ...infinityChest(2, []), remove_unfiltered_items: true }, ...speeds.map((_, index) => ({ id: 10 + index, type: "car" }))],
    inserters: speeds.flatMap((_, index) => [
        inserter(3 * index + 1, chest(1), machine(index + 1), arm),
        ...["iron-plate", "copper-cable"].map((name, result) =>
            inserter(3 * index + 2 + result, chest(10 + index), chest(2), { ...arm, filters: [itemRef(name)] })),
    ]),
});

const withHands = (config: Config, terminal_swing_count: number): Config => ({ ...config, overrides: { ...config.overrides, terminal_swing_count } });

describe("the rounded clock of a destroyed target", async () => {
    const voider = await loadConfigFromFile(config_paths.IRON_ORE_VOIDER_400_EXACT_SPEED);
    const overbeaconed = await loadConfigFromFile(config_paths.IRON_ORE_VOIDER_400_OVERBEACONED);

    it("is tried on its own window cycle, holds and recovers, where the recycler has plenty of room", () => {
        const { alternatives } = generateQuietClockAlternatives(circuits(2.9997));
        expect(alternatives).toHaveLength(1);
        const [clock] = alternatives;
        expect(clock.rounded).toMatchObject({ window_cycle_ticks: 320032, within_machines: true, tried_on_its_window_cycle: true });
        expect(clock.ranking).toMatchObject({ meets_target_rate: true, recovery_untried: false });
        expect(clock).toMatchObject({ verdict: "stable", assessment: { disturbance_trial: { survives: true } } });
    });

    it("is listed with the wakeups of its own window cycle where that is short enough for the long run", () => {
        const [clock] = clocksOfTasks(withHands(circuits(2.9997), 10));
        expect(clock.rounded).toMatchObject({ window_cycle_ticks: 6400, within_machines: true, tried_on_its_window_cycle: true });
        expect(clock.assessment.wake_ups_per_minute).toBeGreaterThan(0);
        expect(clock.ranking.meets_target_rate).toBe(true);
    });

    // the rate of each clock is on the side of the capacity that its row says; the target itself is always below it
    it.each<[string, Config, number, boolean]>([
        ["one recycler, just below", withHands(circuits(31.624, [0.99]), 20), 31.68, true],
        ["one recycler, just above", withHands(circuits(31.679, [0.99]), 20), 31.68, false],
        ["two copies, just below", withHands(circuits(2 * 31.624, [0.99], 2), 20), 63.36, true],
        ["two copies, just above", withHands(circuits(2 * 31.679, [0.99], 2), 20), 63.36, false],
        ["two recyclers of unequal speed, just below", withHands(circuits(47.650137, [1, 0.49]), 7), 47.68, true],
        ["two recyclers of unequal speed, just above", withHands(circuits(47.670137, [1, 0.49]), 7), 47.68, false],
        // 540 crafts a second use an ore each, and a quarter of one comes back
        ["ore that comes back in part, just below", withHands(withTarget(voider, 402.300137), 37), 405, true],
        ["ore that comes back in part, just above", withHands(withTarget(voider, 404.95), 21), 405, false],
    ])("is tried only within what the machines destroy together: %s", (_, config, capacity, tried) => {
        const [clock] = clocksOfTasks(config);
        expect(outputCapacityPerSecond(config)).toBeCloseTo(capacity, 9);
        expect(rateDecimal(config.setpoint.items_per_second) * (1 + clock.rounded!.runs_fast) > capacity).toBe(!tried);
        expect(clock.rounded).toMatchObject({ within_machines: tried, tried_on_its_window_cycle: tried });
        expect(clock.description.includes(", more than the machines make; ")).toBe(!tried);
    });

    it("has the net amount as its limit where a faster recycler gives ore back", () => {
        expect(outputCapacityPerSecond(overbeaconed)).toBeCloseTo(639.225, 9);
    });

    it("leaves the clocks of a made target as they are: tried within the 4 cables a second its machine makes, with wakeups", () => {
        const config = ConfigSchema.parse({
            setpoint: { item: itemRef("copper-cable"), items_per_second: 2.9997, copies: 1 },
            machines: [{ id: 1, recipe: itemRef("copper-cable"), prototype: "assembling-machine-3", crafting_speed: 1, productivity: 0 }],
            belts: [],
            chests: [infinityChest(1, ["copper-plate"]), { ...infinityChest(2, []), remove_unfiltered_items: true }],
            inserters: [inserter(1, chest(1), machine(1), arm), inserter(2, machine(1), chest(2), arm)],
        });
        expect(outputCapacityPerSecond(config)).toBe(4);
        const [clock] = clocksOfTasks(config);
        expect(clock.rounded).toMatchObject({ window_cycle_ticks: 640, within_machines: true, tried_on_its_window_cycle: true });
        expect(clock.assessment.wake_ups_per_minute).toBe(5.625);
    });
});
