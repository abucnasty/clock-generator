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
            productivity: 0, prototype: info.entity === "biochamber" ? "assembling-machine-3" : info.entity}],
        belts: [], inserters: [], chests: [],
    };
}

const outputSteps = (output: Record<string, number>): PartStep[] =>
    Object.entries(output).map(([name, quantity]) => ({add: {machine, item: itemRef(name), quantity}}));

/** Whether the simulator's machine refuses the ingredient while its output holds these products */
export function refusesIngredient(info: MachineInfo, ingredient: string, output: Record<string, number>): boolean {
    return askCorePart(machineConfig(info), [...outputSteps(output), {blocked: {machine, item: itemRef(ingredient)}}]).answers.at(-1) as boolean;
}

/** The simulator's machine after `ticks` ticks from the same inputs and output as a recorded case */
export function machineAfter(info: MachineInfo, inputs: Record<string, number>, output: Record<string, number>, ticks: number): PartMachine {
    const steps: PartStep[] = [...outputSteps(output), ...outputSteps(inputs),
        ...Array.from({length: ticks}, (): PartStep => ({machine_tick: {machine}})), {machine: {machine}}];
    return askCorePart(machineConfig(info), steps).answers.at(-1) as PartMachine;
}
