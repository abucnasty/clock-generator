import {ConfigSchema, type Config} from "../../../../src/config";
import {itemRef, type ItemRef} from "../../../../src/data/item-ref";
import {askCorePart, type PartHand, type PartStep} from "../../../core/core-part";
import type {Cell, Part, SlotContent} from "./cases";

/** What the simulator holds after a tick: each inserter's hand by its id, and the container's slots, as the recording writes them */
export interface SimRow { hands: Record<string, string>; slots: string }

const contentsOf = (contents: SlotContent[] = []) => contents.map(([slot, item, count]) => ({slot, item: itemRef(item), count}));

/** A steel chest's items by slots, as the probe's insert lays them */
const chestSlots = (contents: [item: string, count: number][] = []): SlotContent[] => contents.flatMap(([item, count]) => {
    const stack = item === "coal" ? 50 : 100;
    return Array.from({length: Math.ceil(count / stack)}, (_, index): SlotContent => [index + 1, item, Math.min(stack, count - stack * index)]);
});

const partOf = <K extends Part["kind"]>(cell: Cell, kind: K): Extract<Part, { kind: K }>[] => cell.parts.filter(part => part.kind === kind) as Extract<Part, { kind: K }>[];

/** The wagon or vehicle of a cell that stands */
export const containerOf = (cell: Cell) => [...partOf(cell, "wagon"), ...partOf(cell, "vehicle")][0];

/** Four speed modules 3, as the game reports it (`speed_bonus` of the recording) */
export const DRILL_SPEED_BONUS = 2;

/**
 * A cell's standing wagon or vehicle with its inserters. The slots behind a wagon's red bar are blocked slots: the config has no
 * bar, and the core refuses items in a blocked slot. Where an inserter only empties the wagon the bar is left out. A vehicle has its trunk only: the config has no fuel and no ammunition slot. The chest an
 * inserter takes from is a car here, which holds any item; the one it fills takes all. A drill drops into the wagon or vehicle.
 */
export function standingConfig(cell: Cell): Config {
    const container = containerOf(cell), arms = partOf(cell, "inserter");
    const filters = container.kind === "wagon" ? container.filters ?? [] : [];
    const filled = arms.some(arm => arm.id === "in"), open = container.kind === "wagon" && filled ? container.open ?? 40 : 40;
    const barred = container.kind === "wagon" && filled ? Array.from({length: 40 - open}, (_, index) => ({slot: open + 1 + index, blocked: true})) : [];
    return ConfigSchema.parse({
        setpoint: {item: itemRef("iron-gear-wheel"), items_per_second: 1, copies: 1},
        machines: [{id: 1, recipe: {name: "iron-gear-wheel", quality: "normal"}, crafting_speed: 1, productivity: 0}],
        belts: [],
        drills: {configs: partOf(cell, "drill").map((drill, index) => ({id: index + 1, type: drill.name, mined_item_name: itemRef(drill.item),
            speed_bonus: DRILL_SPEED_BONUS, productivity: 100 * drill.productivity, target: {type: "chest", id: 1}, overrides: {enable_control: {mode: "ALWAYS"}}}))},
        chests: [
            {type: container.kind === "wagon" ? "cargo-wagon" : container.name, id: 1, contents: contentsOf(container.contents),
                slot_filters: [...filters.filter(([slot]) => slot <= open).map(([slot, item]) => ({slot, item: itemRef(item)})), ...barred]},
            ...arms.map((arm, index) => arm.id === "in"
                ? {type: "car", id: 10 + index, contents: contentsOf(chestSlots(partOf(cell, "chest").find(chest => chest.id === "in_chest")!.contents))}
                : {type: "infinity-chest", id: 10 + index, item_filter: [], remove_unfiltered_items: true}),
        ],
        inserters: arms.map((arm, index) => {
            const own = {type: "chest", id: 1}, chest = {type: "chest", id: 10 + index};
            return {id: index + 1, source: arm.id === "in" ? chest : own, sink: arm.id === "in" ? own : chest,
                prototype: arm.name, quality: arm.quality ?? "normal", stack_size: arm.name === "stack-inserter" ? 16 : 4,
                overrides: {enable_control: {mode: "ALWAYS"}}};
        }),
    });
}

const handText = (answer: unknown): string => {
    const {item, quantity} = answer as PartHand;
    return item === null ? "" : `${item.name}:${quantity}`;
};
const slotsText = (answer: unknown): string =>
    (answer as [ItemRef | null, number][]).map(([item, count]) => item === null ? "" : `${item.name}:${count}`).join("|").replace(/\|+$/, "");

/** The simulator's rows of `ticks` ticks from empty hands */
export function simulateStanding(cell: Cell, ticks: number): SimRow[] {
    const arms = partOf(cell, "inserter"), steps: PartStep[] = [];
    const reads = Array.from({length: ticks}, (_, tick) => {
        steps.push({probe_tick: {tick: tick + 1}});
        const hands = arms.map((_, index) => steps.push({hand: {inserter: `inserter:${index + 1}`}}) - 1);
        return {hands, slots: steps.push({slots: {container: "chest:1"}}) - 1};
    });
    const {answers} = askCorePart(standingConfig(cell), steps);
    return reads.map(read => ({
        hands: Object.fromEntries(read.hands.map((at, index) => [arms[index].id, handText(answers[at])])),
        slots: slotsText(answers[read.slots]),
    }));
}

/** A row of the simulator before its tick, with the state shown for each inserter */
interface SimStateRow extends SimRow { states: Record<string, string> }

/**
 * The simulator's rows from the one in which the contents are put in, in whole ticks of the world, so that an inserter sleeps until
 * something wakes it, and with the cell's drill. A row's index is its tick since then
 */
export function simulateWakes(cell: Cell, ticks: number): SimStateRow[] {
    const arms = partOf(cell, "inserter"), config = standingConfig(cell);
    const steps: PartStep[] = arms.map((_, index) => ({control: {inserter: `inserter:${index + 1}`, enabled: true, looks_ahead: true, game_clock: true}}));
    const reads = Array.from({length: ticks + 1}, () => steps.push({slots: {container: "chest:1"}},
        ...arms.flatMap((_, index): PartStep[] => [{hand: {inserter: `inserter:${index + 1}`}}, {inserter_state: {inserter: `inserter:${index + 1}`}}]), {tick: {}}) - 2 - 2 * arms.length);
    const {answers} = askCorePart(config, steps, {configured_controls: true});
    return reads.map(at => ({
        slots: slotsText(answers[at]),
        hands: Object.fromEntries(arms.map(({id}, index) => [id, handText(answers[at + 1 + 2 * index])])),
        states: Object.fromEntries(arms.map(({id}, index) => [id, answers[at + 2 + 2 * index] as string])),
    }));
}
