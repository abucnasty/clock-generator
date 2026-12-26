import {ConfigSchema} from "../../../../src/config";
import {itemRef} from "../../../../src/data/item-ref";
import {askCorePart, type PartHand, type PartStep} from "../../../core/core-part";
import type {SiloCell} from "./cases";
import {countOf} from "./recording";

/** A row of the simulator beside the game's: what each hand holds and the cargo's items, before the tick's update */
export interface SimulatedRow {hands: string[]; cargo: string}

const CARGO = "chest:1";
const listed = (items: [string, number][]) => items.filter(([, count]) => count > 0).map(([item, count]) => `${item}=${count}`).sort().join(",");

/** The cell as a config: the silo as a chest, which is all the simulator knows of it, its loaders and its takers */
export function configOfCell(cell: SiloCell): unknown {
    const inserters = cell.inserters ?? [];
    return {
        setpoint: {item: itemRef("iron-gear-wheel"), items_per_second: 1, copies: 1},
        machines: [{id: 1, recipe: {name: "iron-gear-wheel", quality: "normal"}, crafting_speed: 1, productivity: 0}],
        belts: cell.belt ? [{id: 1, type: "turbo-transport-belt", lanes: [true, !cell.belt.near_lane_only].map(filled => filled
            ? {ingredient: itemRef("iron-plate"), stack_size: 4, lane_end: {kind: "dead_end"}} : {ingredient: null, stack_size: 4})}] : [],
        ...(cell.drill && {drills: {configs: [{id: 1, type: "big-mining-drill", mined_item_name: itemRef("iron-ore"), speed_bonus: 5, productivity: 70,
            overrides: {enable_control: {mode: "ALWAYS"}}, target: {type: "chest", id: 1}}]}}),
        chests: [{type: "rocket-silo", id: 1}, ...inserters.flatMap(({source}, k) => source === "belt" ? [] : [source === "silo"
            ? {type: "infinity-chest", id: 10 + k, item_filter: [], remove_unfiltered_items: true}
            : {type: "infinity-chest", id: 10 + k, item_filter: [{item_name: itemRef(source.chest), request_count: 200}]}])],
        inserters: inserters.map(({source}, k) => ({id: k + 1, stack_size: 16, prototype: "stack-inserter", quality: "legendary",
            overrides: {enable_control: {mode: "ALWAYS"}},
            source: source === "belt" ? {type: "belt", id: 1, near_lane: 1, pickup_length: 1, pickup_layout: "side-straight"} : {type: "chest", id: source === "silo" ? 1 : 10 + k},
            sink: {type: "chest", id: source === "silo" ? 10 + k : 1}})),
    };
}

/**
 * The cell in the simulator from row `from` (the cell just prepared) to row `to`. The simulator launches nothing: with
 * `order` the cargo is taken out by hand in that row, as the order does in the game, so that what is left is how the hands act.
 */
export function simulateCell(cell: SiloCell, from: number, to: number, order?: number): SimulatedRow[] {
    const inserters = cell.inserters ?? [];
    const items = [...new Set([...(cell.cargo ?? []).map(([item]) => item), ...(cell.drill ? ["iron-ore"] : []), ...inserters.flatMap(({source}) => source === "belt" ? ["iron-plate"] : source === "silo" ? [] : [source.chest])])];
    // the cargo is taken out item by item, so what it holds in the order's row is read from a run up to there
    const leaves = order === undefined ? "" : simulateCell(cell, from, order).at(-1)!.cargo;
    const gate = (k: number, enabled: boolean): PartStep => ({control: {inserter: `inserter:${k + 1}`, enabled, looks_ahead: true, game_clock: false}});
    const steps: PartStep[] = [];
    inserters.forEach(({hand, release}, k) => {
        steps.push(gate(k, release === undefined && hand !== undefined));
        if (hand) steps.push({hold: {inserter: `inserter:${k + 1}`, item: itemRef(hand[0]), quantity: hand[1]}});
    });
    // a hand put in by a step hangs over its source: it swings to the empty silo first, and finds the cargo full there, as in the game
    steps.push({tick: {}}, {tick: {}});
    for (const [item, quantity] of cell.cargo ?? []) steps.push({container_add: {container: CARGO, item: itemRef(item), quantity}});
    inserters.forEach(({release}, k) => {if (release === undefined) steps.push(gate(k, true));});
    const reads: {hands: number; cargo: number}[] = [];
    for (let t = from; t <= to; t++) {
        if (t === order) for (const item of items) {
            const quantity = countOf(leaves, item);
            if (quantity > 0) steps.push({container_take: {container: CARGO, item: itemRef(item), quantity}});
        }
        // an enabled inserter starts a tick after the control says so, and one more with a hand put in by a step; freed by script, at once
        inserters.forEach(({release, hand}, k) => {if (release !== undefined && release - (hand ? 2 : 1) === t) steps.push(gate(k, true));});
        reads.push({hands: steps.length, cargo: steps.length + inserters.length});
        inserters.forEach((_, k) => steps.push({hand: {inserter: `inserter:${k + 1}`}}));
        for (const item of items) steps.push({container: {container: CARGO, item: itemRef(item)}});
        steps.push({tick: {}});
    }
    const {answers} = askCorePart(ConfigSchema.parse(configOfCell(cell)), steps, {configured_controls: true});
    return reads.map(read => ({
        hands: inserters.map((_, k) => {
            const hand = answers[read.hands + k] as PartHand;
            return hand.item === null || hand.quantity === 0 ? "" : `${hand.item.name}=${hand.quantity}`;
        }),
        cargo: listed(items.map((item, k) => [item, answers[read.cargo + k] as number])),
    }));
}
