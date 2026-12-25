import {itemRef} from "../../../../src/data/item-ref";
import {askCorePart, type PartMachine, type PartStep} from "../../../core/core-part";
import type {CellInfo} from "./recording";

const machine = "machine:1";

/** The recorded recycler alone, as a config. The target is a second machine's, which no step touches: a result that comes by chance is no target */
const recyclerConfig = (info: CellInfo) => ({
    setpoint: {item: itemRef("iron-gear-wheel"), items_per_second: 0.1, copies: 1},
    machines: [
        {id: 1, recipe: {name: info.recipe, quality: "normal" as const}, crafting_speed: info.crafting_speed, productivity: 0, prototype: "recycler"},
        {id: 2, recipe: {name: "iron-gear-wheel", quality: "normal" as const}, crafting_speed: 1, productivity: 0, prototype: "assembling-machine-3"},
    ],
    belts: [], inserters: [], chests: [],
});

const outputSteps = (output: Record<string, number>): PartStep[] =>
    Object.entries(output).map(([name, quantity]) => ({output_insert: {machine, item: itemRef(name), quantity}}));

/** Whether the simulator's recycler refuses its item while its output holds these results */
export function refusesItem(info: CellInfo, output: Record<string, number>): boolean {
    const item = itemRef(info.ingredients[0].name);
    return askCorePart(recyclerConfig(info), [...outputSteps(output), {blocked: {machine, item}}]).answers.at(-1) as boolean;
}

export interface RecyclerRead {status: number; progress: number; started: number; crafts: number; finished: number; output: Record<string, number>}

/**
 * The simulator's recycler from the same input and output as a recorded cell, read after each of its first `ticks` ticks.
 * `takes`: what the recorded inserter took of `item`, by the tick before whose work it left the output
 */
export function recyclerThrough(info: CellInfo, input: number, output: Record<string, number>, ticks: number,
    takes: {item: string; at: Map<number, number>}): RecyclerRead[] {
    const steps: PartStep[] = [...outputSteps(output), {add: {machine, item: itemRef(info.ingredients[0].name), quantity: input}}];
    const read: PartStep = {machine: {machine, stock: info.products.map(it => itemRef(it.name))}};
    for (let tick = 1; tick <= ticks; tick++) {
        const quantity = takes.at.get(tick);
        if (quantity !== undefined) steps.push({output_take: {machine, item: itemRef(takes.item), quantity}});
        steps.push({machine_tick: {machine}}, read);
    }
    return askCorePart(recyclerConfig(info), steps).answers.filter((_, k) => steps[k] === read).map(answer => {
        const {status, progress, started, crafts, finished, inventory} = answer as PartMachine & {started: number; crafts: number; inventory: {quantity: number}[]};
        return {status, progress, started, crafts, finished, output: Object.fromEntries(info.products.map((it, k) => [it.name, inventory[k].quantity]))};
    });
}
