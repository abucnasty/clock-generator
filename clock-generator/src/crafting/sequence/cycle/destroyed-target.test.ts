import { describe, expect, it } from "vitest";
import { loadConfigFromFile } from "../../../config/loader";
import type { Config } from "../../../config/schema";
import { plannedOutputCycleOf } from "../../plan/unclocked-run-helpers";
import { quiet } from "../../generate-blueprint-test-helpers";
import { createEntityRegistryFromConfig } from "../config-registry";
import { TargetProductionRate } from "../../generate/target-production-rate";
import { OutputCyclePlan } from "./output-cycle";
import { targetInsertersOf, targetMachinesOf } from "./target-ends";
import { fraction } from "../../../data-types/fraction";
import { config_paths } from "../../../config/config-paths";

// the exact-speed recycler cell of the ore voider benchmark (save F): 400 iron ore a second destroyed, brought in by four
// stack inserters; the recycler (9 crafts a tick) gives a quarter back into its car, which two stack inserters empty into it
const FIXTURE = config_paths.IRON_ORE_VOIDER_400_EXACT_SPEED;

async function planOf(edit: (config: Config) => Config = config => config): Promise<OutputCyclePlan> {
    const config = edit(await loadConfigFromFile(FIXTURE));
    return OutputCyclePlan.create(TargetProductionRate.fromConfig(config.setpoint), createEntityRegistryFromConfig(config), config, fraction(1), config.overrides ?? {});
}

describe("a target that counts an item destroyed", () => {
    it("is counted at the inserters that bring it in from outside the build, into the machine that destroys it", async () => {
        const config = await loadConfigFromFile(FIXTURE);
        const registry = createEntityRegistryFromConfig(config);
        const target = { item: { name: "iron-ore", quality: "normal" as const }, counts: "destroyed" as const };
        const machines = targetMachinesOf(target, registry);
        expect(machines.map(it => it.entity_id.id)).toEqual(["machine:1"]);
        // the four from the ore supply; the two from the car bring back what the recycler placed there
        expect(targetInsertersOf(machines[0], target, registry).map(it => it.entity_id.number)).toEqual([3, 4, 5, 6]);
    });

    it("is planned by arithmetic: a 12-tick cycle of 5 hands, 4/3 crafts an ore brought, a quarter of them back", async () => {
        const plan = await planOf();
        // 16 ore a hand at 400/60 a tick is 2.4 ticks; 5 hands are the fewest that last whole ticks
        expect(plan.total_duration_ticks.toString()).toBe("12");
        const transfers = Object.fromEntries(plan.entity_transfer_map.entriesArray()
            .map(([entity_id, planned]) => [entity_id.id, planned.total_transfer_count.toString()]));
        // 80 ore brought a cycle, 320/3 crafts, 80/3 ore back: 5/4 hands each of the four, 5/6 each of the two
        expect(transfers).toEqual({
            "inserter:3": "5/4", "inserter:4": "5/4", "inserter:5": "5/4", "inserter:6": "5/4",
            "inserter:1": "5/6", "inserter:2": "5/6",
        });
        // 12 cycles make every hand whole: 144 ticks, 15 hands of each of the four and 10 of each of the two
        expect(entityTransferLcm(plan)).toBe(12);
    });

    it("is what a target written as the recycler's returns is refused for, with the rate to write", async () => {
        // the cut of the benchmark as it was first written: the 400/3 ore a second the recycler gives back, as made
        const asCut = (config: Config): Config => ({ ...config, setpoint: { item: { name: "iron-ore", quality: "normal" }, items_per_second: 133.333333333, copies: 1 } });
        await expect(planOf(asCut)).rejects.toThrow("Machine 1 places the iron-ore of the target into chest:1, and the build takes all of it "
            + "back into the machine: none leaves the build, so it is not made. A machine that destroys an item it is brought is planned "
            + "on what it destroys: set `setpoint.counts` to \"destroyed\" and `items_per_second` to the iron-ore it is brought from "
            + "outside, 400 for the 133.333333 a second it gives back.");
    });

    it("names the exact requested total when refusing a target that counts recycler returns", async () => {
        const config = await loadConfigFromFile(FIXTURE);
        config.setpoint = { item: { name: "iron-ore", quality: "normal" }, items_per_second: { numerator: 16, denominator: 7 }, copies: 2.25 };
        const message = "for the 16/7 a second it gives back";
        expect(() => plannedOutputCycleOf(config, createEntityRegistryFromConfig(config), new Map(), quiet)).toThrow(message);
        await expect(planOf(() => config)).rejects.toThrow(message);
    });

    it("is refused where the machine does not place its results itself, or nothing takes them out of its container", async () => {
        await expect(planOf(config => ({ ...config, machines: config.machines.map(({ result_target: _, ...machine }) => machine) })))
            .rejects.toThrow("Machine 1 destroys iron-ore, which is planned for a machine that places its results itself into a container");
        await expect(planOf(config => ({ ...config, inserters: config.inserters.filter(it => it.source.id !== 1) })))
            .rejects.toThrow("Machine 1 places iron-ore into chest:1, and no inserter takes it out: it fills up");
    });
});

function entityTransferLcm(plan: OutputCyclePlan): number {
    const denominators = plan.entity_transfer_map.entriesArray().map(([, planned]) => planned.total_transfer_count.get_denominator);
    const gcd = (a: number, b: number): number => b === 0 ? a : gcd(b, a % b);
    return denominators.reduce((lcm, denominator) => lcm / gcd(lcm, denominator) * denominator, 1);
}
