import {ConfigSchema, type Config} from "../../../../src/config";
import {itemRef, type ItemRef} from "../../../../src/data/item-ref";
import {askCorePart, type PartHand, type PartStep} from "../../../core/core-part";
import type {Cell, Part, SlotContent} from "./cases";

/**
 * What the simulator holds before a tick: each inserter's hand by its id, the container's slots, and a vehicle's fuel and ammunition
 * slots, as the recording writes them, with the state shown for each inserter. Fuel and ammunition are missing where nothing that is brought goes into one: the simulator then has none
 */
export interface SimRow { hands: Record<string, string>; states: Record<string, string>; slots: string; fuel?: string; ammo?: string }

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
 * bar, and the core refuses items in a blocked slot. Where an inserter only empties the wagon the bar is left out. The config
 * cannot state what a vehicle's fuel and ammunition slots hold (`ownContents` sets them). The chest an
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
            // a chest that nothing touches: it makes the items of the fuel and ammunition slots known to the simulator
            ...ownContents(cell).length === 0 ? [] : [{type: "infinity-chest", id: 99, item_filter: ownContents(cell).map(({item}) => ({item_name: item, request_count: 1}))}],
        ],
        inserters: arms.map((arm, index) => {
            const own = {type: "chest", id: 1}, chest = {type: "chest", id: 10 + index};
            return {id: index + 1, source: arm.id === "in" ? chest : own, sink: arm.id === "in" ? own : chest,
                prototype: arm.name, quality: arm.quality ?? "normal", stack_size: arm.name === "stack-inserter" ? 16 : 4,
                overrides: {enable_control: {mode: "ALWAYS"}}};
        }),
    });
}

const FUEL_SLOTS = {car: 1, tank: 2};

/** What the fuel and ammunition slots hold at the start, in cells where something is brought; the ammunition slots come after the fuel slots */
function ownContents(cell: Cell): {slot: number; item: ItemRef; count: number}[] {
    const container = containerOf(cell);
    if (container.kind !== "vehicle" || !cell.parts.some(part => part.kind === "drill" || part.id === "in")) return [];
    return [...contentsOf(container.fuel), ...contentsOf(container.ammo).map(content => ({...content, slot: content.slot + FUEL_SLOTS[container.name]}))];
}
const setOwnSlots = (cell: Cell): PartStep[] => ownContents(cell).map(content => ({own_slots: {container: "chest:1", ...content}}));

const handText = (answer: unknown): string => {
    const {item, quantity} = answer as PartHand;
    return item === null ? "" : `${item.name}:${quantity}`;
};
const slotsText = (answer: unknown): string =>
    (answer as [ItemRef | null, number][]).map(([item, count]) => item === null ? "" : `${item.name}:${count}`).join("|").replace(/\|+$/, "");

function ownText(cell: Cell, answer: unknown): Pick<SimRow, "fuel" | "ammo"> {
    const container = containerOf(cell), own = answer as unknown[];
    if (container.kind !== "vehicle" || own.length === 0) return {};
    return {fuel: slotsText(own.slice(0, FUEL_SLOTS[container.name])), ammo: slotsText(own.slice(FUEL_SLOTS[container.name]))};
}

/**
 * The simulator's rows from the one in which the contents are put in, in whole ticks of the world, so that an inserter sleeps until
 * something wakes it, and with the cell's drill. A row's index is its tick since then
 */
export function simulateStanding(cell: Cell, ticks: number): SimRow[] {
    const arms = partOf(cell, "inserter"), config = standingConfig(cell);
    const steps: PartStep[] = [...setOwnSlots(cell),
        ...arms.map((_, index): PartStep => ({control: {inserter: `inserter:${index + 1}`, enabled: true, looks_ahead: true, game_clock: true}}))];
    const reads = Array.from({length: ticks + 1}, () => steps.push({slots: {container: "chest:1"}}, {own_slots: {container: "chest:1"}},
        ...arms.flatMap((_, index): PartStep[] => [{hand: {inserter: `inserter:${index + 1}`}}, {inserter_state: {inserter: `inserter:${index + 1}`}}]), {tick: {}}) - 3 - 2 * arms.length);
    const {answers} = askCorePart(config, steps, {configured_controls: true});
    return reads.map(at => ({
        slots: slotsText(answers[at]),
        ...ownText(cell, answers[at + 1]),
        hands: Object.fromEntries(arms.map(({id}, index) => [id, handText(answers[at + 2 + 2 * index])])),
        states: Object.fromEntries(arms.map(({id}, index) => [id, answers[at + 3 + 2 * index] as string])),
    }));
}
