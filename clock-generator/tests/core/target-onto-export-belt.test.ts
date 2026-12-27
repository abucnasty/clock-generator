import { expect, it } from "vitest";
import type { Config } from "../../src/config";
import { itemLabel } from "../../src/data/item-ref";
import { corePrepare } from "../../src/crafting/plan/core-check";
import { runBuild } from "../../src/crafting/plan/unclocked-run-build";
import { plannedOutputCycleOf } from "../../src/crafting/plan/unclocked-run-helpers";
import { createEntityRegistryFromConfig } from "../../src/crafting/sequence/config-registry";
import type { OutputCyclePlan } from "../../src/crafting/sequence/cycle/output-cycle";
import { arm, gear, gearMaker, gearsOntoExportBelt, rare_gear, stick } from "../configs/gears-onto-export-belt";

const quiet = { log() {}, warn() {}, error() {}, debug() {} };

/** What each inserter moves a second, by its number: "2 iron-gear-wheel" */
const movedBy = (plan: OutputCyclePlan) => Object.fromEntries([...plan.entity_transfer_map.values()].map(it => [it.entity.entity_id.number,
    it.item_transfers.map(({ item_name, transfer_count }) =>
        `${transfer_count.multiply(it.stack_size * 60).divide(plan.total_duration.ticks).toDecimal()} ${itemLabel(item_name)}`).join(", ")]));

/** What the plan of TypeScript and that of the core each move */
function plansOf(config: Config) {
    const registry = createEntityRegistryFromConfig(config);
    const { output_cycle_plan } = plannedOutputCycleOf(config, registry, new Map(corePrepare(config, false).crafts), quiet);
    return { typescript: movedBy(output_cycle_plan), core: movedBy(runBuild(config, { logger: quiet }).output_cycle_plan) };
}

const GEARS = `2 ${itemLabel(gear)}`, PLATES = "4 iron-plate";
const direct = { 1: PLATES, 2: GEARS }, through = { ...direct, 3: GEARS };
const second_maker = { machines: [gearMaker(2, stick)], beside: stick };
const stick_moves = { 4: "1 iron-plate", 5: "2 iron-stick" };

it.each<[string, Config, Record<number, string>]>([
    ["a car", gearsOntoExportBelt("car", 2), through],
    ["a buffer chest", gearsOntoExportBelt("buffer-chest", 2), through],
    ["a car onto a lane that takes 1 a second", gearsOntoExportBelt("car", 1), through],
    ["a car onto a lane that takes 3 a second", gearsOntoExportBelt("car", 3), through],
    ["an infinity chest", gearsOntoExportBelt("infinity-chest", 2), through],
    ["a car into a chest that removes them", gearsOntoExportBelt("car", null), through],
    ["no chest", gearsOntoExportBelt(null, 2), direct],
    ["no chest onto a lane that takes 3 a second", gearsOntoExportBelt(null, 3), direct],
    ["a car that is supplied with gears too", gearsOntoExportBelt("car", 2, { inserters: [arm(4, "chest 4", "chest 2")] }), through],
    // the chest's inserter keeps its even share of what the lane takes
    ["a car beside an inserter from a supply chest", gearsOntoExportBelt("car", 2, { inserters: [arm(4, "chest 4", "belt 1")] }),
        { ...through, 4: "1 iron-gear-wheel" }],
    // inserter 5 puts gears of the belt back into the chest, where the machine's gears come from: no share changes
    ["a buffer chest beside a supply chest, with gears put back into the buffer chest", gearsOntoExportBelt("buffer-chest", 2, { inserters: [arm(4, "chest 4", "belt 1"), arm(5, "belt 1", "chest 2")] }),
        { ...through, 4: "1 iron-gear-wheel" }],
    ["a car beside sticks on the other lane", gearsOntoExportBelt("car", 2,
        { ...second_maker, inserters: [arm(4, "chest 1", "machine 2"), arm(5, "machine 2", "belt 1")] }), { ...through, ...stick_moves }],
    ["no chest beside sticks on the other lane", gearsOntoExportBelt(null, 2,
        { ...second_maker, inserters: [arm(4, "chest 1", "machine 2"), arm(5, "machine 2", "belt 1")] }), { ...direct, ...stick_moves }],
    // half of the sticks, as each of the two inserters into the car has an even share
    ["a car that carries sticks too", gearsOntoExportBelt("car", 2,
        { ...second_maker, inserters: [arm(4, "chest 1", "machine 2"), arm(5, "machine 2", "chest 2")] }),
        { ...through, 3: `${GEARS}, 2 iron-stick`, 4: "0.5 iron-plate", 5: "1 iron-stick" }],
    ["a car beside rare gears on the other lane", gearsOntoExportBelt("car", 2, { beside: rare_gear, machines: [gearMaker(2, rare_gear)],
        inserters: [arm(4, "chest 1", "machine 2"), arm(5, "machine 2", "belt 1")] }),
        { ...through, 4: "4 Rare iron-plate", 5: "2 Rare iron-gear-wheel" }],
])("plans the target once by way of %s", (_, config, expected) => {
    expect(plansOf(config)).toEqual({ typescript: expected, core: expected });
});
