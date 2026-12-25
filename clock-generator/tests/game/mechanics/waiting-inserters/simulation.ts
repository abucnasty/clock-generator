import {ConfigSchema} from "../../../../src/config";
import {itemRef} from "../../../../src/data/item-ref";
import {askCorePart, type PartHand, type PartStep} from "../../../core/core-part";
import {ITEMS, type Box, type WaitingArm, type WaitingCell} from "./cases";
import {type WaitingRecording} from "./recording";

type Letter = keyof typeof ITEMS;
const item = (letter: Letter) => itemRef(ITEMS[letter]);
/** The items of a full slot */
const STACK: Record<Letter, number> = {A: 100, B: 100, C: 100, R: 50};
const wanted = (arm: WaitingArm): Letter => arm.filter ?? arm.hand![0];

/**
 * A chest of the simulator holds one item. A steel chest that only one item goes into or out of is such a chest, with the slots
 * that nothing else fills. Where several items move, a cargo wagon stands in: it has the wake lists of a chest in the game
 * and in the simulator (`states-steel-chest` and `states-cargo-wagon` are alike), but not the state shown for an empty
 * hand that comes back from a full one
 */
function chestOf(id: number, box: Box, slots: number, carried: Letter[]): {config: object; steps: PartStep[]} {
    if (box.supply) return {config: {type: "infinity-chest", id, item_filter: [{item_name: item(box.supply), request_count: 200}]}, steps: []};
    const held = box.slots ?? [], moving = new Set(carried);
    if (!box.name && moving.size === 1) {
        const [only] = moving, own = held.filter(([letter]) => letter === only), count = own.reduce((sum, [, n]) => sum + n, 0);
        const free = box.rest ? 0 : slots - held.length;
        return {config: {type: "buffer-chest", id, storage_size: own.length + free, item_filter: item(only)},
            steps: count === 0 ? [] : [{container_add: {container: `chest:${id}`, item: item(only), quantity: count}}]};
    }
    const type = box.name ?? "cargo-wagon", size = box.name ? slots : 40;
    const all: [Letter, number][] = [...held, ...box.rest ? Array.from({length: size - held.length}, (): [Letter, number] => [box.rest!, STACK[box.rest!]]) : []];
    return {config: {type, id, contents: all.map(([letter, count], k) => ({slot: k + 1, item: item(letter), count}))}, steps: []};
}

export interface SimulatedArm {hands: number[]; states: string[]}

/** A cell with a container in the simulator, from the tick it is built in to row `to`: each inserter's hand and the state shown for it, row by row */
export function simulateCell(recording: WaitingRecording, cell: WaitingCell, to: number): Record<string, SimulatedArm> {
    const facts = recording.info.cells.find(({name}) => name === cell.name)!, arms = Object.entries(cell.arms), boxes = Object.entries(cell.boxes);
    const chests = boxes.map(([id, box], k) => chestOf(k + 1, box, facts.slots[id],
        arms.filter(([arm]) => [facts.arms[arm].from, facts.arms[arm].to].includes(id)).map(([, arm]) => wanted(arm))));
    const end = (box: string) => ({type: "chest", id: boxes.findIndex(([id]) => id === box) + 1});
    const config = {
        setpoint: {item: itemRef("iron-gear-wheel"), items_per_second: 1, copies: 1},
        machines: [{id: 1, recipe: {name: "iron-gear-wheel", quality: "normal"}, crafting_speed: 1, productivity: 0}],
        belts: [],
        chests: chests.map(chest => chest.config),
        // the ids are in the order the inserters were built in the game
        inserters: arms.map(([id, arm], k) => ({id: k + 1, stack_size: arm.stack, prototype: facts.arms[id].name, quality: facts.arms[id].quality, filters: [item(wanted(arm))],
            source: end(facts.arms[id].from), sink: end(facts.arms[id].to), overrides: {enable_control: {mode: "ALWAYS"}}})),
    };
    /** A hand put in by a step starts only when the chest it hangs over has an item. That one is taken out again when the hand is on its way */
    const starter = (arm: string, kind: "container_add" | "container_take"): PartStep[] => {
        const {from} = facts.arms[arm], {hand} = cell.arms[arm];
        return hand && !cell.boxes[from].supply ? [{[kind]: {container: `chest:${end(from).id}`, item: item(hand[0]), quantity: 1}} as PartStep] : [];
    };
    const named = (k: number) => `inserter:${k + 1}`;
    const gate = (k: number, enabled: boolean): PartStep => ({control: {inserter: named(k), enabled, looks_ahead: true, game_clock: true}});
    const steps = chests.flatMap(chest => chest.steps);
    arms.forEach(([id, arm], k) => {
        if (arm.held) steps.push(gate(k, false));
        steps.push(...starter(id, "container_add"));
        if (arm.hand) steps.push({hold: {inserter: named(k), item: item(arm.hand[0]), quantity: arm.hand[1]}});
    });
    const reads: number[] = [];
    for (let t = 0; t <= to; t++) {
        // an inserter acts in the update its control opens before, and a tick later with a hand put in by a step
        arms.forEach(([id, arm], k) => {
            if (t === (arm.held ?? 0) + 1) steps.push(...starter(id, "container_take"));
            if (arm.held && t === arm.held - (arm.hand ? 1 : 0)) steps.push(gate(k, true));
            if (arm.once && t === arm.held! + 1) steps.push(gate(k, false));
        });
        reads.push(steps.length);
        steps.push(...arms.flatMap((_, k): PartStep[] => [{hand: {inserter: named(k)}}, {inserter_state: {inserter: named(k)}}]), {tick: {}});
    }
    const {answers} = askCorePart(ConfigSchema.parse(config), steps, {configured_controls: true});
    return Object.fromEntries(arms.map(([id], k) => [id, {
        hands: reads.map(read => (answers[read + 2 * k] as PartHand).quantity),
        states: reads.map(read => answers[read + 2 * k + 1] as string),
    }]));
}
