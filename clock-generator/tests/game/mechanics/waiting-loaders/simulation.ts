import {ConfigSchema} from "../../../../src/config";
import {itemRef} from "../../../../src/data/item-ref";
import {askCorePart, type PartHand, type PartStep} from "../../../core/core-part";
import type {LoaderCell} from "./cases";

/** A row of the simulator, before the tick's update: the container's items and what each hand holds */
export interface SimulatedRow {contents: number; loader: number; taker: number}

const CONTAINER = "chest:1";
type Id = "loader" | "taker";
/** The two inserters in the order they were built in the game, which is the order of their ids */
const built = ({last}: LoaderCell): Id[] => last === "loader" ? ["taker", "loader"] : ["loader", "taker"];

export function configOfCell(cell: LoaderCell): unknown {
    const container = cell.container === "steel-chest" ? {type: "buffer-chest", id: 1, storage_size: 48, item_filter: itemRef(cell.item)} : {type: cell.container, id: 1};
    return {
        setpoint: {item: itemRef("iron-gear-wheel"), items_per_second: 1, copies: 1},
        machines: [{id: 1, recipe: {name: "iron-gear-wheel", quality: "normal"}, crafting_speed: 1, productivity: 0}],
        belts: [],
        chests: [container, {type: "infinity-chest", id: 10, item_filter: [{item_name: itemRef(cell.item), request_count: 200}]},
            {type: "infinity-chest", id: 11, item_filter: [], remove_unfiltered_items: true}],
        inserters: built(cell).map((id, k) => ({id: k + 1, stack_size: cell[id].stack, prototype: cell[id].prototype ?? "stack-inserter", quality: "legendary",
            overrides: {enable_control: {mode: "ALWAYS"}},
            source: {type: "chest", id: id === "loader" ? 10 : 1}, sink: {type: "chest", id: id === "loader" ? 1 : 11}})),
    };
}

/**
 * The cell in the simulator from the tick it is built in to row `to`. A hand put in by a step hangs over its source and
 * would not start towards a full container, nor a taker's away from an empty one. So the container lacks one of the
 * loader's hands until the loader is on its way: the loader finds it full when it arrives, as in the game.
 */
export function simulateCell(cell: LoaderCell, to: number): SimulatedRow[] {
    const order = built(cell), named = (id: Id) => `inserter:${order.indexOf(id) + 1}`;
    const gate = (id: Id, enabled: boolean): PartStep => ({control: {inserter: named(id), enabled, looks_ahead: false, game_clock: false}});
    const steps: PartStep[] = [];
    /** The tick before whose update the control changes: an inserter starts a tick after it, and one more with a hand put in by a step */
    const starts = (id: Id) => (cell[id].held ?? 0) - (cell[id].hand ? 2 : 1);
    for (const id of order) {
        steps.push(gate(id, starts(id) < 0));
        if (cell[id].hand) steps.push({hold: {inserter: named(id), item: itemRef(cell.item), quantity: cell[id].hand}});
    }
    const add = (quantity: number): PartStep[] => cell.contents === 0 ? [] : [{container_add: {container: CONTAINER, item: itemRef(cell.item), quantity}}];
    steps.push(...add(cell.contents - cell.loader.stack));
    const under_way = (cell.loader.held ?? 1) + 1;
    const reads: number[] = [];
    for (let t = 0; t <= to; t++) {
        if (t === under_way) steps.push(...add(cell.loader.stack));
        for (const id of order) {
            if (starts(id) === t) steps.push(gate(id, true));
            const {switched} = cell[id];
            if (switched && t === switched.off - 1) steps.push(gate(id, false));
            if (switched && t === switched.on - 1) steps.push(gate(id, true));
        }
        reads.push(steps.length);
        steps.push({container: {container: CONTAINER, item: itemRef(cell.item)}}, {hand: {inserter: named("loader")}}, {hand: {inserter: named("taker")}}, {tick: {}});
    }
    const {answers} = askCorePart(ConfigSchema.parse(configOfCell(cell)), steps, {configured_controls: true});
    return reads.map(read => ({contents: answers[read] as number, loader: (answers[read + 1] as PartHand).quantity, taker: (answers[read + 2] as PartHand).quantity}));
}
