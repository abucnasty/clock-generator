import {ConfigSchema, type Config} from "../../../../src/config";
import {itemRef, type ItemRef} from "../../../../src/data/item-ref";
import {askCorePart, type PartHand, type PartStep} from "../../../core/core-part";
import type {LineInserter} from "./cases";

/** What the simulator holds after a tick: each inserter's hand and the wagon's slots, as the recording writes them */
export interface SimRow { hands: string[]; slots: string[] }

type Content = { slot: number; item: ItemRef; count: number };

const contentsOf = (slots: string[]): Content[] => slots.flatMap((text, index) => {
    const [item, count] = text.split(":");
    return text === "" ? [] : [{slot: index + 1, item: itemRef(item), count: Number(count)}];
});

/** A chest's items by stacks of 100, as the probe's insert lays them */
const stacksOf = (chest: [item: string, count: number][]): string[] => chest.flatMap(([item, count]) =>
    Array.from({length: Math.ceil(count / 100)}, (_, index) => `${item}:${Math.min(100, count - 100 * index)}`));

/**
 * A line's inserters at a wagon that stands: the wagon with the slots and filters of the train that has stopped. The filling
 * inserter's steel chest is a car here (the config has no steel chest of several items), the emptying one's chest takes all.
 */
export function standingWagonConfig(inserters: LineInserter[], slots: string[], filters: [slot: number, item: string][] = []): Config {
    return ConfigSchema.parse({
        setpoint: {item: itemRef("iron-gear-wheel"), items_per_second: 1, copies: 1},
        machines: [{id: 1, recipe: {name: "iron-gear-wheel", quality: "normal"}, crafting_speed: 1, productivity: 0}],
        belts: [],
        chests: [
            {type: "cargo-wagon", id: 1, contents: contentsOf(slots), slot_filters: filters.map(([slot, item]) => ({slot, item: itemRef(item)}))},
            ...inserters.map((inserter, index) => inserter.side === "in"
                ? {type: "car", id: 10 + index, contents: contentsOf(stacksOf(inserter.chest ?? []))}
                : {type: "infinity-chest", id: 10 + index, item_filter: [], remove_unfiltered_items: true}),
        ],
        inserters: inserters.map((inserter, index) => {
            const wagon = {type: "chest", id: 1}, chest = {type: "chest", id: 10 + index};
            return {id: index + 1, source: inserter.side === "in" ? chest : wagon, sink: inserter.side === "in" ? wagon : chest,
                prototype: inserter.name, quality: inserter.quality ?? "normal", stack_size: inserter.name === "stack-inserter" ? 16 : 4};
        }),
    });
}

/** The simulator's rows of `ticks` ticks from the hands given, "" for an empty one. A hand always starts at the pickup side */
export function simulateStanding(config: Config, ticks: number, held: string[] = []): SimRow[] {
    const steps: PartStep[] = held.flatMap((hand, index) => {
        const [item, count] = hand.split(":");
        return hand === "" ? [] : [{hold: {inserter: `inserter:${index + 1}`, item: itemRef(item), quantity: Number(count)}}];
    });
    const reads = Array.from({length: ticks}, (_, tick) => {
        steps.push({probe_tick: {tick: tick + 1}});
        const hands = config.inserters.map((_, index) => steps.push({hand: {inserter: `inserter:${index + 1}`}}) - 1);
        return {hands, slots: steps.push({slots: {container: "chest:1"}}) - 1};
    });
    const {answers} = askCorePart(config, steps);
    return reads.map(read => ({
        hands: read.hands.map(at => {
            const hand = answers[at] as PartHand;
            return hand.item === null ? "" : `${hand.item.name}:${hand.quantity}`;
        }),
        slots: (answers[read.slots] as [ItemRef | null, number][]).map(([item, count]) => item === null ? "" : `${item.name}:${count}`),
    }));
}
