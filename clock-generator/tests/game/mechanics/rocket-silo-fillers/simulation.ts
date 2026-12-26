import {ConfigSchema} from "../../../../src/config";
import {itemRef} from "../../../../src/data/item-ref";
import {askCorePart, type PartDrill, type PartHand, type PartStep} from "../../../core/core-part";
import type {FillerCell, Part} from "./cases";

/** A row of the simulator, before the tick's update: the container's ore, what each inserter holds and each drill's bar */
export interface SimulatedRow {ore: number; hands: Record<string, number>; bars: Record<string, number>}

const ORE = itemRef("iron-ore");
const CONTAINER = "chest:1";
const CHEST: Record<FillerCell["container"], object> = {
    "rocket-silo": {type: "rocket-silo", id: 1},
    "steel-chest": {type: "buffer-chest", id: 1, storage_size: 48, item_filter: ORE},
    "car": {type: "car", id: 1},
};
const partsOf = (cell: FillerCell, ...kinds: Part["kind"][]) => cell.parts.filter(part => kinds.includes(part.kind));

/** The cell as a config, its drills and its inserters listed and numbered in the order the game's were built */
export function configOfCell(cell: FillerCell): unknown {
    const inserters = partsOf(cell, "filler", "taker");
    return {
        setpoint: {item: itemRef("iron-gear-wheel"), items_per_second: 1, copies: 1},
        machines: [{id: 1, recipe: {name: "iron-gear-wheel", quality: "normal"}, crafting_speed: 1, productivity: 0}],
        belts: [],
        drills: {configs: partsOf(cell, "drill").map((drill, k) => ({id: k + 1, type: "big-mining-drill", mined_item_name: itemRef(drill.item!),
            speed_bonus: 5, productivity: (cell.productivity ?? 799.9) * 100, overrides: {enable_control: {mode: "ALWAYS"}}, target: {type: "chest", id: 1}}))},
        chests: [CHEST[cell.container], ...inserters.map(({kind, item}, k) => kind === "taker"
            ? {type: "infinity-chest", id: 10 + k, item_filter: [], remove_unfiltered_items: true}
            : {type: "infinity-chest", id: 10 + k, item_filter: [{item_name: itemRef(item!), request_count: 200}]})],
        inserters: inserters.map(({kind, quality}, k) => ({id: k + 1, stack_size: 16, prototype: "stack-inserter", quality: quality ?? "legendary",
            overrides: {enable_control: {mode: "ALWAYS"}},
            source: {type: "chest", id: kind === "taker" ? 1 : 10 + k}, sink: {type: "chest", id: kind === "taker" ? 10 + k : 1}})),
    };
}

/** A cell with a container built full, in the simulator from the tick it is built in to row `to` */
export function simulateCell(cell: FillerCell, to: number): SimulatedRow[] {
    const inserters = partsOf(cell, "filler", "taker"), drills = partsOf(cell, "drill");
    const gate = (k: number, enabled: boolean): PartStep => ({control: {inserter: `inserter:${k + 1}`, enabled, looks_ahead: true, game_clock: false}});
    const steps: PartStep[] = (cell.contents ?? []).map(([item, quantity]) => ({container_add: {container: CONTAINER, item: itemRef(item), quantity}}));
    inserters.forEach(({hand, item, held}, k) => {
        steps.push(gate(k, held === undefined));
        if (hand) steps.push({hold: {inserter: `inserter:${k + 1}`, item: itemRef(item!), quantity: hand}});
    });
    const reads: number[] = [];
    for (let t = 0; t <= to; t++) {
        // an enabled inserter starts a tick after the control says so
        inserters.forEach(({held}, k) => {if (held !== undefined && held - 1 === t) steps.push(gate(k, true));});
        reads.push(steps.length);
        steps.push({container: {container: CONTAINER, item: ORE}}, ...inserters.map((_, k): PartStep => ({hand: {inserter: `inserter:${k + 1}`}})),
            ...drills.map((_, k): PartStep => ({drill: {drill: `drill:${k + 1}`}})), {tick: {}});
    }
    const {answers} = askCorePart(ConfigSchema.parse(configOfCell(cell)), steps, {configured_controls: true});
    return reads.map(read => ({
        ore: answers[read] as number,
        hands: Object.fromEntries(inserters.map(({id}, k) => [id, (answers[read + 1 + k] as PartHand).quantity])),
        bars: Object.fromEntries(drills.map(({id}, k) => [id, (answers[read + 1 + inserters.length + k] as PartDrill).progress])),
    }));
}
