import {itemRef} from "../../../../src/data/item-ref";
import {askCorePart, type PartMachine, type PartStep} from "../../../core/core-part";
import type {MachineInfo} from "./recording";

const machine = "machine:1";

/**
 * The recorded machine alone, as a config: its speed and recipe. A biochamber is made an assembling machine of its speed,
 * since the config of a machine that burns fuel needs an inserter for it.
 */
function machineConfig(info: MachineInfo) {
    const main = info.products[info.products.length - 1].name;
    return {
        setpoint: {item: itemRef(main), items_per_second: 0.1, copies: 1},
        machines: [{id: 1, recipe: {name: info.recipe, quality: "normal" as const}, crafting_speed: info.crafting_speed,
            productivity: Math.round(info.productivity_bonus * 100), prototype: info.entity === "biochamber" ? "assembling-machine-3" : info.entity}],
        belts: [], inserters: [], chests: [],
    };
}

/** Products go into the output, apart from an ingredient of the same name (kovarex) */
const outputSteps = (output: Record<string, number>): PartStep[] =>
    Object.entries(output).map(([name, quantity]) => ({output_insert: {machine, item: itemRef(name), quantity}}));

/** The simulator's status of a machine whose output is full (`MachineStatus::FullOutput`) */
export const FULL_OUTPUT = 2;

/** Whether the simulator's machine refuses the ingredient while its output holds these products */
export function refusesIngredient(info: MachineInfo, ingredient: string, output: Record<string, number>): boolean {
    return askCorePart(machineConfig(info), [...outputSteps(output), {blocked: {machine, item: itemRef(ingredient)}}]).answers.at(-1) as boolean;
}

export interface MachineRead {status: number; progress: number; started: number; finished: number; output: Record<string, number>}

/**
 * The simulator's machine from the same inputs and output as a recorded case, read after each number of ticks in `at`, and
 * once more a tick after `take` left its output. `bonus` and `progress`: the productivity bar and the craft's bar at the
 * start, 1 a full one
 */
export function machineThrough(info: MachineInfo, inputs: Record<string, number>, output: Record<string, number>, at: number[],
    take: Record<string, number>, bonus = 0, progress = 0): MachineRead[] {
    const read: PartStep = {machine: {machine, stock: info.products.map(it => itemRef(it.name))}};
    const tick: PartStep = {machine_tick: {machine}};
    const steps: PartStep[] = [{progress: {machine, progress, bonus}}, ...outputSteps(output),
        ...Object.entries(inputs).map(([name, quantity]): PartStep => ({add: {machine, item: itemRef(name), quantity}}))];
    let ticks = 0;
    for (const until of at) {
        for (; ticks < until; ticks++) steps.push(tick);
        steps.push(read);
    }
    for (const [name, quantity] of Object.entries(take)) steps.push({output_take: {machine, item: itemRef(name), quantity}});
    steps.push(tick, read);
    return askCorePart(machineConfig(info), steps).answers.filter((_, k) => steps[k] === read).map(answer => {
        const {status, progress, started, finished, inventory} = answer as PartMachine & {started: number; inventory: {quantity: number}[]};
        return {status, progress, started, finished, output: Object.fromEntries(info.products.map((it, k) => [it.name, inventory[k].quantity]))};
    });
}
