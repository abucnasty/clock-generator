import path from "node:path";
import type {Config} from "../../../src/config/schema";
import {stockSeriesOf, type StockRecording} from "../../../src/crafting/machine-stock";
import {itemRef, type ItemRef} from "../../../src/data/item-ref";
import {OverloadMultiplier} from "../../../src/entities/machine/traits/overload-multiplier";
import {RecipeMetadata} from "../../../src/entities/machine/recipe/recipe-metadata";
import {AutomatedInsertionLimit, OutputBlock} from "../../../src/rules-of-the-game";
import {readCommittedJson} from "../../committed-data.cjs";
import {heldBackPickup, type InputId, type Position, watchedInputs} from "./lpd-short-period-judgement";

export const shortClockFixture = path.join(__dirname, "fixtures", "lpd-short-period");
export const period = 528;
export const windowsPerRepeat = 11;
export const repeatTicks = period * windowsPerRepeat;
export const recordTicks = 3 * repeatTicks;

export function shortClockInputs(config: Config) {
    const input = (id: InputId) => {
        const arm = config.inserters.find(candidate => candidate.id === id)!;
        if (arm.sink.type !== "machine") throw new Error(`Inserter ${id} must feed a machine`);
        const machine = config.machines.find(candidate => candidate.id === arm.sink.id)!;
        const recipe = RecipeMetadata.fromRecipeName(machine.recipe);
        const item = arm.filters![0];
        const ingredient = recipe.inputsPerCraft.get(item);
        if (!ingredient) throw new Error(`Inserter ${id} feeds ${item.name}, which is not an ingredient of ${recipe.name}`);
        const overload = OverloadMultiplier.fromCraftingSpeed(machine.crafting_speed!, recipe.energy_required);
        return {
            id, machine: machine.id, item: item.name, product: recipe.output.name.name, source: arm.source.id,
            ingredientLimit: AutomatedInsertionLimit.fromIngredient(ingredient, overload).quantity,
            outputBlock: OutputBlock.forMachine(recipe, overload).ingredients_blocked_at,
        };
    };
    return {1: input(1), 4: input(4), 7: input(7)};
}

interface SimulatorDrop {
    tick: number;
    items: number;
    item: ItemRef;
}

/** Full stock and native drops from the handoff clock's 47-window cold replay (heldback-cold-start-replay).
 * Leave out the first raw-bit repeat so all three judged repeats come from settled simulator updates. */
export function shortClockReference(config: Config, feeds = shortClockInputs(config)) {
    const stock: StockRecording = readCommittedJson(path.join(shortClockFixture, "simulator-stock.json.zst"));
    const native: {period: number; drops: {id: string; hands: SimulatorDrop[]}[]} =
        readCommittedJson(path.join(shortClockFixture, "simulator-drops.json.zst"));
    if (native.period !== period) throw new Error("Simulator trace has the wrong clock period");
    const arm = (id: number) => {
        const trace = stock.inserters.find(entry => entry.inserter_id === `inserter:${id}`);
        if (!trace) throw new Error(`Simulator trace is missing inserter ${id}`);
        return trace;
    };
    const arms = {1: arm(1), 4: arm(4), 7: arm(7)};
    const dropsOf = (id: InputId) => {
        const entry = native.drops.find(drop => drop.id === `inserter:${id}`);
        if (!entry?.hands.length) throw new Error(`Simulator trace is missing drops of inserter ${id}`);
        return entry.hands;
    };

    // Stock rows show the state before the next update. Put event ticks and stock indices
    // on the same timeline using the first decrease in inserter 1's hand.
    const firstDrop = arms[1].held.findIndex((hand, k, series) => hand > series[k + 1]);
    if (firstDrop < 0) throw new Error("Simulator hand trace has no drop for inserter 1");
    const eventTickOffset = dropsOf(1)[0].tick - firstDrop;
    const start = repeatTicks + 1 - eventTickOffset;
    const end = start + recordTicks;
    if (start < 0 || end >= stock.ticks) throw new Error("Simulator trace does not enclose three settled repeats");
    const eventTick = (index: number) => index + eventTickOffset;

    const bridgeFeed = arm(6).held;
    const bridgeTake = arms[7].held;
    let bridgeStock = 0;
    // The cold replay starts empty. Inserter 6 fills the bridge and inserter 7 drains it.
    const bridge = bridgeTake.map((hand, index) => {
        bridgeStock += Math.max(0, (bridgeFeed[index - 1] ?? 0) - bridgeFeed[index])
            - Math.max(0, hand - (bridgeTake[index - 1] ?? 0));
        return bridgeStock;
    });
    const infiniteSupply = (id: 1 | 4) => {
        const chest = config.chests?.find(entry => entry.id === feeds[id].source);
        const count = chest?.type === "infinity-chest"
            ? chest.item_filter.find(filter => filter.item_name.name === feeds[id].item)?.request_count
            : undefined;
        if (!count) throw new Error(`Inserter ${id} must have an unlimited supply of ${feeds[id].item}`);
        return count;
    };
    const outside = {1: infiniteSupply(1), 4: infiniteSupply(4)};
    const machineStock = (id: InputId) => {
        const feed = feeds[id];
        const machine = stock.machines.find(entry => entry.machine_id === `machine:${feed.machine}`);
        const ingredient = stockSeriesOf(machine?.inputs, itemRef(feed.item));
        const output = stockSeriesOf(machine?.outputs, itemRef(feed.product));
        if (!ingredient || !output) throw new Error(`Simulator trace is missing machine stock for inserter ${id}`);
        return {ingredient, output};
    };
    const stocks = {1: machineStock(1), 4: machineStock(4), 7: machineStock(7)};
    const inputAt = (id: InputId, index: number) => {
        const arm = arms[id];
        return {
            enabled: arm.factorio_state[index] !== "disabled_by_control_behavior",
            // Native at_pickup names the PICKUP phase after a grab. An empty hand resting at its
            // source before an update is in IDLE or DISABLED, after the return swing has ended.
            atPickup: arm.status[index] === "IDLE" || arm.status[index] === "DISABLED",
            hand: arm.held[index],
            source: id === 7 ? bridge[index] : outside[id],
            ingredient: stocks[id].ingredient[index],
            output: stocks[id].output[index],
        };
    };
    const count = (id: InputId, from: number) => {
        let heldBack = 0;
        for (let index = from; index < from + repeatTicks; index++) {
            if (heldBackPickup(inputAt(id, index), arms[id].held[index + 1], feeds[id])) heldBack++;
        }
        return heldBack;
    };
    const expected = {1: count(1, start), 4: count(4, start), 7: count(7, start)};
    for (const id of watchedInputs) {
        if (expected[id] !== count(id, start + repeatTicks) || expected[id] !== count(id, start + 2 * repeatTicks)) {
            throw new Error(`Simulator held-back count does not repeat for inserter ${id}`);
        }
    }
    return {start, end, eventTick, inputAt, dropsOf, expected};
}

export function shortClockRule(
    feeds: ReturnType<typeof shortClockInputs>,
    pickup: Record<InputId, Position>,
    heldBack: Record<InputId, number>,
) {
    return {
        period, windowsPerRepeat, dropsPerWindow: 176,
        inputs: {
            1: {...feeds[1], pickup: pickup[1], heldBackPerRepeat: heldBack[1]},
            4: {...feeds[4], pickup: pickup[4], heldBackPerRepeat: heldBack[4]},
            7: {...feeds[7], pickup: pickup[7], heldBackPerRepeat: heldBack[7]},
        },
    };
}
