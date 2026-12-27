import {ConfigSchema} from "../../../../src/config";
import {itemRef} from "../../../../src/data/item-ref";
import {askCorePart, type PartDrill, type PartHand, type PartStep} from "../../../core/core-part";
import type {FillerCell, Part} from "./cases";

/** A row of the simulator, before the tick's update: each kind of item in the container, what each inserter holds ("item=count") and each drill's bar */
export interface SimulatedRow {contents: Record<string, number>; hands: Record<string, string>; bars: Record<string, number>}

const ORE = itemRef("iron-ore");
const CONTAINER = "chest:1";
const CHEST: Record<FillerCell["container"], object> = {
    "rocket-silo": {type: "rocket-silo", id: 1},
    "steel-chest": {type: "buffer-chest", id: 1, storage_size: 48, item_filter: ORE},
    "car": {type: "car", id: 1},
};
const partsOf = (cell: FillerCell, ...kinds: Part["kind"][]) => cell.parts.filter(part => kinds.includes(part.kind));

/** The kinds of items the cell's drills and filling inserters bring */
export const itemsOf = (cell: FillerCell) => [...new Set(partsOf(cell, "drill", "filler").map(part => part.item!))];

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

/**
 * A cell in the simulator from the tick it is built in to row `to`. A hold (`held`) counts from the tick of the first drop
 * into a container that is built empty, as the probe counts it, and a first run without a release finds that tick
 */
export function simulateCell(cell: FillerCell, to: number): SimulatedRow[] {
    if (cell.contents) return simulateFrom(cell, to, 0);
    const first = simulateFrom(cell, 10, Infinity).findIndex(({contents}) => Object.values(contents).some(count => count > 0));
    if (first < 1) throw new Error(`${cell.name}: no drop in the first 10 ticks`);
    return simulateFrom(cell, to, first - 1);
}

function simulateFrom(cell: FillerCell, to: number, held_from: number): SimulatedRow[] {
    const inserters = partsOf(cell, "filler", "taker"), drills = partsOf(cell, "drill"), items = itemsOf(cell);
    const gate = (k: number, enabled: boolean): PartStep => ({control: {inserter: `inserter:${k + 1}`, enabled, looks_ahead: true, game_clock: false}});
    const steps: PartStep[] = (cell.contents ?? []).map(([item, quantity]) => ({container_add: {container: CONTAINER, item: itemRef(item), quantity}}));
    inserters.forEach(({hand, item, held}, k) => {
        steps.push(gate(k, held === undefined));
        if (hand) steps.push({hold: {inserter: `inserter:${k + 1}`, item: itemRef(item!), quantity: hand}});
    });
    const reads: number[] = [];
    for (let t = 0; t <= to; t++) {
        // an enabled inserter starts a tick after the control says so, and one more with a hand put in by a step
        inserters.forEach(({held, hand}, k) => {if (held !== undefined && held_from + held - (hand ? 2 : 1) === t) steps.push(gate(k, true));});
        reads.push(steps.length);
        steps.push(...items.map((item): PartStep => ({container: {container: CONTAINER, item: itemRef(item)}})), ...inserters.map((_, k): PartStep => ({hand: {inserter: `inserter:${k + 1}`}})),
            ...drills.map((_, k): PartStep => ({drill: {drill: `drill:${k + 1}`}})), {tick: {}});
    }
    const {answers} = askCorePart(ConfigSchema.parse(configOfCell(cell)), steps, {configured_controls: true});
    const handOf = ({item, quantity}: PartHand) => item === null || quantity === 0 ? "" : `${item.name}=${quantity}`;
    return reads.map(read => ({
        contents: Object.fromEntries(items.map((item, k) => [item, answers[read + k] as number])),
        hands: Object.fromEntries(inserters.map(({id}, k) => [id, handOf(answers[read + items.length + k] as PartHand)])),
        bars: Object.fromEntries(drills.map(({id}, k) => [id, (answers[read + items.length + inserters.length + k] as PartDrill).progress])),
    }));
}
