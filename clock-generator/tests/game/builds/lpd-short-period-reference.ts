import path from "node:path";
import {loadConfigFromFile} from "../../../src/config/loader";
import {type PlanningConfig, withPlanningPeriod} from "../../../src/config/planning-period";
import type {Config} from "../../../src/config/schema";
import {stockSeriesOf, type StockRecording} from "../../../src/crafting/wake-ups/machine-stock";
import {itemRef, type ItemRef} from "../../../src/data/item-ref";
import {OverloadMultiplier} from "../../../src/entities/machine/traits/overload-multiplier";
import {RecipeMetadata} from "../../../src/entities/machine/recipe/recipe-metadata";
import {AutomatedInsertionLimit, OutputBlock} from "../../../src/rules-of-the-game";
import {readCommittedJson} from "../../committed-data.cjs";
import {heldBackPickup, type InputId, type Position, watched_inputs} from "./lpd-short-period-judgement";

export const short_clock_fixture = path.join(__dirname, "fixtures", "lpd-short-period");
export const recorded_repeats = 3;

/** The short clock's config. Its period of 11 output cycles is the planner's (a short-period clock), so it goes on the planner's copy. */
export async function shortClockConfig(): Promise<PlanningConfig> {
    return withPlanningPeriod(await loadConfigFromFile(path.join(short_clock_fixture, "two-stage-short-clock.config.json")), 11);
}

export function shortClockInputs(config: Config) {
    const input = (id: InputId) => {
        const arm = config.inserters.find(candidate => candidate.id === id)!;
        if (arm.sink.type !== "machine") throw new Error(`Inserter ${id} must feed a machine`);
        const machine = config.machines.find(candidate => candidate.id === arm.sink.id)!;
        const recipe = RecipeMetadata.fromRecipeName(machine.recipe);
        const item = arm.filters![0];
        const ingredient = recipe.inputs_per_craft.get(item);
        if (!ingredient) throw new Error(`Inserter ${id} feeds ${item.name}, which is not an ingredient of ${recipe.name}`);
        const overload = OverloadMultiplier.fromCraftingSpeed(machine.crafting_speed!, recipe.energy_required);
        return {
            id, machine: machine.id, item: item.name, product: recipe.output.name.name, source: arm.source.id,
            ingredient_limit: AutomatedInsertionLimit.fromIngredient(ingredient, overload).quantity,
            output_block: OutputBlock.forMachine(recipe, overload).ingredients_blocked_at,
        };
    };
    return {1: input(1), 4: input(4), 7: input(7)};
}

interface SimulatorDrop {
    tick: number;
    items: number;
    item: ItemRef;
}

/** Find the shortest whole-window repeat after allowing that much time to settle. */
function settledRepeat(stock: StockRecording, period: number, available_windows: number, event_tick_offset: number) {
    const series = [
        ...stock.machines.flatMap(machine => [machine.crafting_progress, machine.bonus_progress, machine.status,
            ...machine.inputs.map(input => input.series), ...machine.outputs.map(output => output.series)]),
        ...stock.inserters.flatMap(arm => [arm.held, arm.status, arm.factorio_state]),
    ];
    for (let windows_per_repeat = 1; (recorded_repeats + 1) * windows_per_repeat <= available_windows; windows_per_repeat++) {
        const repeat_ticks = period * windows_per_repeat;
        const start = repeat_ticks + 1 - event_tick_offset;
        const record_ticks = recorded_repeats * repeat_ticks;
        const end = start + record_ticks;
        if (start < 0 || end >= stock.ticks) continue;
        const matches = series.every(rows => {
            if (rows.length <= end) throw new Error("Simulator stock series is incomplete");
            for (let index = start + repeat_ticks; index <= end; index++) {
                if (rows[index] !== rows[index - repeat_ticks]) return false;
            }
            return true;
        });
        if (matches) return {windowsPerRepeat: windows_per_repeat, repeatTicks: repeat_ticks, recordTicks: record_ticks, start, end};
    }
    throw new Error("Simulator trace does not enclose three settled repeats");
}

/** Full stock and native drops from the handoff clock's 47-window cold replay (heldback-cold-start-replay).
 * Leave out the first raw-bit repeat so all three judged repeats come from settled simulator updates. */
export function shortClockReference(config: Config, feeds = shortClockInputs(config)) {
    const stock: StockRecording = readCommittedJson(path.join(short_clock_fixture, "simulator-stock.json.zst"));
    const native: {period: number; output_per_window: number[]; drops: {id: string; hands: SimulatorDrop[]}[]} =
        readCommittedJson(path.join(short_clock_fixture, "simulator-drops.json.zst"));
    const period = native.period;
    if (!Number.isSafeInteger(period) || period <= 0) throw new Error("Simulator trace has an invalid clock period");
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
    const first_drop = arms[1].held.findIndex((hand, k, series) => hand > series[k + 1]);
    if (first_drop < 0) throw new Error("Simulator hand trace has no drop for inserter 1");
    const event_tick_offset = dropsOf(1)[0].tick - first_drop;
    const timeline = settledRepeat(stock, period, native.output_per_window.length, event_tick_offset);
    const {windowsPerRepeat, repeatTicks, start} = timeline;
    const output_per_window = native.output_per_window.slice(windowsPerRepeat, (recorded_repeats + 1) * windowsPerRepeat);
    const [drops_per_window] = output_per_window;
    if (!Number.isSafeInteger(drops_per_window) || drops_per_window <= 0 || output_per_window.some(count => count !== drops_per_window)) {
        throw new Error("Simulator output must be positive and equal in every settled window");
    }
    const eventTick = (index: number) => index + event_tick_offset;

    const bridge_feed = arm(6).held;
    const bridge_take = arms[7].held;
    let bridge_stock = 0;
    // The cold replay starts empty. Inserter 6 fills the bridge and inserter 7 drains it.
    const bridge = bridge_take.map((hand, index) => {
        bridge_stock += Math.max(0, (bridge_feed[index - 1] ?? 0) - bridge_feed[index])
            - Math.max(0, hand - (bridge_take[index - 1] ?? 0));
        return bridge_stock;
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
            at_pickup: arm.status[index] === "IDLE" || arm.status[index] === "DISABLED",
            hand: arm.held[index],
            source: id === 7 ? bridge[index] : outside[id],
            ingredient: stocks[id].ingredient[index],
            output: stocks[id].output[index],
        };
    };
    const count = (id: InputId, from: number) => {
        let held_back = 0;
        for (let index = from; index < from + repeatTicks; index++) {
            if (heldBackPickup(inputAt(id, index), arms[id].held[index + 1], feeds[id])) held_back++;
        }
        return held_back;
    };
    const expected = {1: count(1, start), 4: count(4, start), 7: count(7, start)};
    for (const id of watched_inputs) {
        for (let repeat = 1; repeat < recorded_repeats; repeat++) {
            if (expected[id] !== count(id, start + repeat * repeatTicks)) {
                throw new Error(`Simulator held-back count does not repeat for inserter ${id}`);
            }
        }
    }
    return {...timeline, period, dropsPerWindow: drops_per_window, outputPerWindow: output_per_window, eventTick, inputAt, dropsOf, expected};
}

export function shortClockRule(
    feeds: ReturnType<typeof shortClockInputs>,
    pickup: Record<InputId, Position>,
    reference: Pick<ReturnType<typeof shortClockReference>, "period" | "windowsPerRepeat" | "dropsPerWindow" | "expected">,
) {
    return {
        period: reference.period, windows_per_repeat: reference.windowsPerRepeat, drops_per_window: reference.dropsPerWindow,
        inputs: {
            1: {...feeds[1], pickup: pickup[1], held_back_per_repeat: reference.expected[1]},
            4: {...feeds[4], pickup: pickup[4], held_back_per_repeat: reference.expected[4]},
            7: {...feeds[7], pickup: pickup[7], held_back_per_repeat: reference.expected[7]},
        },
    };
}
