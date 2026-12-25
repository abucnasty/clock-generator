import {ConfigSchema} from "../../../../src/config";
import {itemRef} from "../../../../src/data/item-ref";
import {askCorePart, type PartHand, type PartStep} from "../../../core/core-part";
import type {LoaderCell} from "./cases";
import {orderCell, type OrderCell} from "./order-cases";

/** A row of the simulator, before the tick's update: the container's items and what each hand holds */
export interface SimulatedRow {contents: number; loader: number; taker: number}

const CONTAINER = "chest:1";
const inserters = (cell: OrderCell) => cell.built.filter(id => id !== "drill");

/** The inserters' ids are in the order they were built in the game */
export function configOfCell(cell: OrderCell): unknown {
    const container = cell.container === "steel-chest" ? {type: "buffer-chest", id: 1, storage_size: 48, item_filter: itemRef(cell.item)} : {type: cell.container, id: 1};
    return {
        setpoint: {item: itemRef("iron-gear-wheel"), items_per_second: 1, copies: 1},
        machines: [{id: 1, recipe: {name: "iron-gear-wheel", quality: "normal"}, crafting_speed: 1, productivity: 0}],
        belts: [],
        ...cell.drill && {drills: {configs: [{id: 1, type: "big-mining-drill", mined_item_name: itemRef(cell.item), speed_bonus: 0.7, productivity: 95,
            overrides: {enable_control: {mode: "ALWAYS"}}, target: {type: "chest", id: 1}}]}},
        chests: [container, {type: "infinity-chest", id: 10, item_filter: [{item_name: itemRef(cell.item), request_count: 200}]},
            {type: "infinity-chest", id: 11, item_filter: [], remove_unfiltered_items: true}],
        inserters: inserters(cell).map((name, k) => {
            const {role, stack, prototype, quality} = cell.arms[name];
            return {id: k + 1, stack_size: stack, prototype: prototype ?? "stack-inserter", quality: quality ?? "legendary", overrides: {enable_control: {mode: "ALWAYS"}},
                source: {type: "chest", id: role === "load" ? 10 : 1}, sink: {type: "chest", id: role === "load" ? 1 : 11}};
        }),
    };
}

/**
 * The cell in the simulator from the tick it is built in to row `to`, each row as [contents, ...hands in the order built], and the state shown for each inserter.
 * A hand put in by a step hangs over its source and would not start towards a full container. So the container lacks the loaders' hands until the last loader is on its way: each of them finds it full
 * when it arrives, as in the game. The script of a cell sets loaders free up to 20 ticks apart, longer than one takes to
 * arrive. Here they are set free one tick apart in the same order, and wait at the container long before the first take.
 * Nor would a taker's given hand leave an empty container: such takers begin empty, in the order in which they come back.
 */
export function simulateOrder(recorded: OrderCell, to: number): {rows: number[][]; states: string[][]} {
    const cell: OrderCell = {...recorded, arms: Object.fromEntries(Object.entries(recorded.arms).map(([id, arm]) =>
        [id, recorded.contents === 0 && arm.role === "take" && arm.hand ? {...arm, hand: undefined, held: 1 + recorded.asleep.indexOf(id)} : arm]))};
    const order = inserters(cell), named = (id: string) => `inserter:${order.indexOf(id) + 1}`;
    const gate = (id: string, enabled: boolean): PartStep => ({control: {inserter: named(id), enabled, looks_ahead: true, game_clock: true}});
    const steps: PartStep[] = [];
    const loaders = order.filter(id => cell.arms[id].role === "load" && cell.arms[id].hand);
    const release = loaders.map(id => cell.arms[id].held ?? 0).sort((a, b) => a - b);
    const held = (id: string) => {
        const tick = cell.arms[id].held ?? 0;
        return loaders.length > 1 && loaders.includes(id) && tick > 0 ? release[0] + release.indexOf(tick) : tick;
    };
    /** The tick before whose update the control changes: an inserter acts in that update, and a tick later with a hand put in by a step */
    const starts = (id: string) => held(id) - (cell.arms[id].hand ? 1 : 0);
    for (const id of order) {
        steps.push(gate(id, starts(id) <= 0));
        if (cell.arms[id].hand) steps.push({hold: {inserter: named(id), item: itemRef(cell.item), quantity: cell.arms[id].hand}});
    }
    const add = (quantity: number): PartStep[] => cell.contents === 0 ? [] : [{container_add: {container: CONTAINER, item: itemRef(cell.item), quantity}}];
    const lacking = loaders.reduce((sum, id) => sum + cell.arms[id].stack, 0);
    steps.push(...add(cell.contents - lacking));
    const under_way = Math.max(1, ...loaders.map(held)) + 1;
    const reads: number[] = [];
    for (let t = 0; t <= to; t++) {
        if (t === under_way) steps.push(...add(lacking));
        // the circuit switches before the script sets free: of two in one tick, the one set free joins in front
        for (const id of order) {
            const {switched} = cell.arms[id];
            if (switched && (t === switched.off || t === switched.on)) steps.push(gate(id, t === switched.on));
        }
        for (const id of order) if (starts(id) === t) steps.push(gate(id, true));
        reads.push(steps.length);
        steps.push({container: {container: CONTAINER, item: itemRef(cell.item)}}, ...order.map((id): PartStep => ({hand: {inserter: named(id)}})),
            ...order.map((id): PartStep => ({inserter_state: {inserter: named(id)}})), {tick: {}});
    }
    const {answers} = askCorePart(ConfigSchema.parse(configOfCell(cell)), steps, {configured_controls: true});
    return {
        rows: reads.map(read => [answers[read] as number, ...order.map((_, k) => (answers[read + 1 + k] as PartHand).quantity)]),
        states: reads.map(read => order.map((_, k) => answers[read + 1 + order.length + k] as string)),
    };
}

export const simulateRows = (cell: OrderCell, to: number): number[][] => simulateOrder(cell, to).rows;

/** A loader and a taker in the simulator */
export function simulateCell(cell: LoaderCell, to: number): SimulatedRow[] {
    const {built} = orderCell(cell);
    return simulateRows(orderCell(cell), to).map(([contents, ...hands]) => ({contents, loader: hands[built.indexOf("loader")], taker: hands[built.indexOf("taker")]}));
}
