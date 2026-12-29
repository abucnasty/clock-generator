import { itemLabel } from "../../data/item-ref";
import { ItemSet, sameItem, sameRecipe } from "../../data/item-ref";
import { type ItemRef } from "../../data/item-ref";
import type { Config } from "../../config/schema";
import { ownWindowsOf, windowsThatOpen } from "../../config/outside-supply";
import { splitterFeedCounts } from "../../config/splitter-feeds";
import { OpenRange } from "../../data-types";
import { Belt, Chest, Entity, EntityId, handSizeFor, Inserter, Machine, ReadableEntityRegistry } from "../../entities";
import { reachesMachine, type ItemStep } from "../../entities/inserter/item-route";
import type { MachineOutput } from "../../entities/machine/output";

/** Ticks added to the end of a window, so a late pickup from a busy belt or a machine still fills the hand */
const WINDOW_SLACK_TICKS = 4;

/**
 * An inserter, or a drill in windows of the user's, whose windows do not come from the transfer plan is enabled by a window that
 * repeats every `modulus` ticks. A machine's inventory is only looked at inside the window: the rest of the time the inserter ignores it.
 *
 * - "fuel": fills the fuel slot of a burner machine. Nothing in the plan depends on when it swings, so it runs on a
 *   clock of its own that counts `modulus` ticks, whatever the window cycle is: the fewer windows, the less often the
 *   inserter is woken up to find the fuel slot full.
 * - "by-product": takes a product that the build has no use for (`isByProductOnlyInserter`) off its machine. Its `modulus` is a divisor
 *   of the window cycle, so the clock of the window cycle holds a whole number of repeats. Where no divisor fits, it is
 *   the window cycle, with several windows in it (`severalWindowStarts`).
 * - "own-windows": an inserter or a drill in the windows that the user gives it, wherever it takes from and drops. The
 *   generator changes none of them. It has a clock of its own where the window cycle does not hold a whole number of its repeats.
 * - "off": serves only machines that the plan gives no work (`UnusedMachine`), and is never enabled: `windows` is empty and
 *   `window` holds no tick. An empty list of windows without such a clock does not say so.
 */
export interface InserterClock {
    /** The inserter, or the drill that "own-windows" may be of */
    inserter_id: EntityId;
    kind: "fuel" | "by-product" | "own-windows" | "off";
    /** Ticks between the starts of two windows; divides the window cycle unless the inserter has a clock of its own */
    modulus: number;
    /** The window is on a clock of its own that counts `modulus` ticks, not on the clock of the window cycle */
    own_clock: boolean;
    /** The window within the first `modulus` ticks */
    window: OpenRange;
    /** Every window within the first `modulus` ticks, where there are several (never "fuel") or, for "off", none; `window` is the first */
    windows?: readonly OpenRange[];
}

/** A machine the plan gives no work, by id, with the ids of the inserters that serve only machines like it */
export interface UnusedMachine {
    machine: string;
    /** Those the clock keeps off */
    off: string[];
    /** Those with a control of the user's, which they keep */
    kept: string[];
}

/** The clocks of the inserters that serve only unused machines: those the clock keeps off, and those in windows of the user's */
export function unusedMachineClocks(config: Config, unused: readonly UnusedMachine[], window_cycle_ticks: number): Map<string, InserterClock> {
    const kept = new Set(unused.flatMap(it => it.kept));
    return new Map([...ownWindowClocks(config, window_cycle_ticks).entries()].filter(([id]) => kept.has(id)).concat(
        unused.flatMap(it => it.off).map(id => [id, { inserter_id: EntityId.forInserter(Number(id.slice("inserter:".length))), kind: "off", modulus: window_cycle_ticks,
            own_clock: false, window: OpenRange.from(0, -1), windows: [] }] as const)));
}

/** The windows of a clock within its first `modulus` ticks */
export const windowsOfClock = (clock: InserterClock): readonly OpenRange[] => clock.windows ?? [clock.window];

/** The user's windows, joined where they overlap; touching ones only on a whole cycle: a fractional one also comes by the parts of a tick between them */
export const joinedOwnWindows = (ranges: OpenRange[], window_cycle_ticks: number): OpenRange[] => OpenRange.reduceRanges(ranges, Number.isInteger(window_cycle_ticks) ? 1 : 0);

/**
 * The clocks of the inserters and drills in windows of the user's (`ownWindowsOf`), by entity id. They take the place of whatever
 * windows or clock the generator made for the entity, in the checks of a clock and in its blueprint.
 * The windows are the user's, less what is past the end of their window cycle, which is the clock's where none is given.
 */
export function ownWindowClocks(config: Config, window_cycle_ticks: number): Map<string, InserterClock> {
    return new Map(ownWindowsOf(config).flatMap(({ type, number, control }) => {
        const modulus = control.window_cycle_ticks ?? window_cycle_ticks;
        const ranges = windowsThatOpen(control.ranges, modulus);
        if (ranges.length === 0) return [];
        const windows = joinedOwnWindows(ranges.map(({ start, end }) => OpenRange.from(start, end)), modulus);
        const inserter_id = type === "drill" ? EntityId.forDrill(number) : EntityId.forInserter(number);
        return [[inserter_id.id, { inserter_id, kind: "own-windows", modulus, own_clock: window_cycle_ticks % modulus !== 0, window: windows[0],
            ...(windows.length > 1 && { windows }) }] as const];
    }));
}

export function fuelOnlyInserters(entity_registry: ReadableEntityRegistry): Inserter[] {
    return entity_registry.getAll().filter(Entity.isInserter).filter(inserter => {
        const sink = entity_registry.getEntityById(inserter.sink.entity_id);
        return sink !== null && Entity.isMachine(sink) && sink.isFuelOnly(inserter.filtered_items);
    });
}

/**
 * Inserters between machines that feed each other in a loop, like two pentapod egg biochambers that give each other
 * eggs. A hand of such an inserter fills as slowly as the loop makes its item, and the loop stops for good if it ever
 * runs dry, so the plan leaves these inserters always enabled: they take what there is whenever their machine has room.
 * A clock gives them windows placed by arithmetic where it holds and gets back from every loss with them
 * (`inLoopInserterWindows`; see `alwaysEnabledInserters` for the windows of the inserters that take from the loop).
 */
export function loopInserters(entity_registry: Pick<ReadableEntityRegistry, "getAll">): Inserter[] {
    const inserters = entity_registry.getAll().filter(Entity.isInserter);
    const machine_ids = new Set(entity_registry.getAll().filter(Entity.isMachine).map(it => it.entity_id.id));
    const isMachine = (id: string) => machine_ids.has(id);
    const between_machines = inserters.filter(it => isMachine(it.source.entity_id.id) && isMachine(it.sink.entity_id.id));
    // machines reached from a machine by following inserters from machine to machine
    const reaches = (from: string, to: string): boolean => {
        const seen = new Set<string>();
        const queue = [from];
        while (queue.length > 0) {
            const current = queue.pop()!;
            if (current === to) {
                return true;
            }
            if (seen.has(current)) {
                continue;
            }
            seen.add(current);
            between_machines.filter(it => it.source.entity_id.id === current).forEach(it => queue.push(it.sink.entity_id.id));
        }
        return false;
    };
    return between_machines.filter(it => reaches(it.sink.entity_id.id, it.source.entity_id.id));
}

/**
 * Inserters that are left always enabled, with no clock windows: those of a loop of machines, and those that take
 * the product of a machine of the loop to another machine.
 *
 * The loop runs free, since it stops for good if it ever runs dry, and a machine of it makes a hand slowly, shared
 * between the inserters taking from it. When a hand is full does not repeat with the clock: in game an inserter
 * whose window closed on a partly filled hand of pentapod eggs left the science biochamber waiting for them.
 *
 * An inserter between machines that takes from a machine outside the loop (nutrients for the egg biochambers) keeps
 * its clock: that machine has a hand ready whenever the window opens.
 *
 * "Always enabled" is where the plan leaves them. A clock gives an inserter that takes from the loop to a machine
 * outside it windows (`loopInserterWindows`) where that machine takes nothing for a stretch of every cycle, its output
 * being at its block, when the clock holds and gets back from every loss with them; the inserters of the loop itself
 * get windows of their own after those (`inLoopInserterWindows`), on the same condition.
 */
export function alwaysEnabledInserters(entity_registry: Pick<ReadableEntityRegistry, "getAll">): Inserter[] {
    const in_a_loop = loopInserters(entity_registry);
    const loop_machine_ids = new Set(in_a_loop.flatMap(it => [it.source.entity_id.id, it.sink.entity_id.id]));
    const machine_ids = new Set(entity_registry.getAll().filter(Entity.isMachine).map(it => it.entity_id.id));
    return entity_registry.getAll().filter(Entity.isInserter)
        .filter(inserter => loop_machine_ids.has(inserter.source.entity_id.id) && machine_ids.has(inserter.sink.entity_id.id));
}

/**
 * An inserter that only takes by-products no machine in the config uses just clears them out of the machine,
 * whatever it puts them on. Nothing in the chain depends on its rate, so it is not part of the plan.
 *
 * A by-product that only machines of the same recipe take in, as uranium enrichment does its uranium-238, counts too: their
 * ingredient is planned in full, and what comes out has to leave. Not where a machine gets the item from where the
 * inserter puts it: then the inserter is a supply. A by-product that a machine burns is one only where the inserter puts it straight
 * into that machine, or where its source works for it alone.
 *
 * The main product counts too where the machine works for its by-product alone (`clearsMainProduct`).
 */
export function isByProductOnlyInserter(entity_registry: ClearedRegistry, inserter: Inserter): boolean {
    const source = entity_registry.getEntityById(inserter.source.entity_id);
    if (!source || !Entity.isMachine(source) || inserter.filtered_items.size === 0) {
        return false;
    }
    const inserters = entity_registry.getAll().filter(Entity.isInserter);
    const belts = entity_registry.getAll().filter(Entity.isBelt);
    const by_products = new ItemSet(source.outputs.slice(1).map(it => it.item_name));
    if (clearsMainProduct(entity_registry, inserter, source, inserters, belts)) return true;
    // a machine that also works for its main product makes the fuel whatever its inserter does
    const sink = entity_registry.getEntityById(inserter.sink.entity_id);
    const supplies_fuel = sink !== null && Entity.isMachine(sink)
        || inserters.some(it => it.source.entity_id.id === source.entity_id.id && clearsMainProduct(entity_registry, it, source, inserters, belts));
    return Array.from(inserter.filtered_items).every(item_name => {
        if (!by_products.has(item_name)) return false;
        const takers = entity_registry.getAll().filter(Entity.isMachine).filter(machine => machine.inputs.has(item_name));
        const burned = supplies_fuel && entity_registry.getAll().filter(Entity.isMachine).some(machine => sameItem(machine.fuel_slot?.fuel.item_name, item_name));
        return takers.every(machine => sameRecipe(machine.metadata.recipe.ref, source.metadata.recipe.ref))
            && (takers.length === 0 && !burned || !reachesMachine(itemStepOf(inserter, belts, inserters), item_name, inserters.map(other => itemStepOf(other, belts, inserters))));
    });
}

/**
 * Whether an inserter takes away the main product of a machine that works for its by-product alone: every inserter with that
 * product puts it into an infinity chest that none takes it from, and another machine gets a by-product. Nothing in the plan
 * asks for the product then, but the machine stops when it is full of it.
 */
function clearsMainProduct(registry: ClearedRegistry, inserter: Inserter, source: Machine, inserters: readonly Inserter[], belts: readonly Belt[]): boolean {
    const main = source.outputs[0].item_name;
    if (!inserter.filtered_items.has(main) || sameItem(registry.made_target, main)) return false;
    const ends = ({ sink }: Inserter, item: ItemRef) => {
        const chest = registry.getEntityById(sink.entity_id);
        return chest !== null && Entity.isChest(chest) && Chest.isInfinityChest(chest)
            && !inserters.some(it => it.source.entity_id.id === sink.entity_id.id && it.filtered_items.has(item));
    };
    const from_source = inserters.filter(it => it.source.entity_id.id === source.entity_id.id);
    const steps = inserters.map(it => itemStepOf(it, belts, inserters));
    return [...inserter.filtered_items].every(item => ends(inserter, item))
        && from_source.every(it => !it.filtered_items.has(main) || ends(it, main))
        && from_source.some(it => [...it.filtered_items].some(item => !sameItem(item, main) && reachesMachine(itemStepOf(it, belts, inserters), item, steps)));
}

type ClearedRegistry = Pick<ReadableEntityRegistry, "getAll" | "getEntityById" | "made_target">;

const itemStepOf = (inserter: Inserter, belts: readonly Belt[], inserters: readonly Inserter[]): ItemStep => {
    const lanes = belts.find(belt => belt.entity_id.number === inserter.source.entity_id.number)?.lanes.map(lane => lane.ingredient_name) ?? [];
    return {
        id: inserter.entity_id.id, source: inserter.source.entity_id.id, sink: inserter.sink.entity_id.id,
        carries: item => inserter.filtered_items.has(item),
        fedThroughSplitters: (id, item) => inserter.splitter_feeds?.some(feed => {
            const feeder = inserters.find(other => other.entity_id.number === feed.inserter);
            const feeder_sink = feeder && EntityId.isBelt(feeder.sink.entity_id) ? `belt:${feeder.sink.entity_id.number}` : undefined;
            return EntityId.forInserter(feed.inserter).id === id && sameItem(feed.item, item)
                && splitterFeedCounts(feed, inserter.source.entity_id.number, lanes, feeder_sink);
        }) === true,
    };
};

export function byProductOnlyInserters(entity_registry: ReadableEntityRegistry): Inserter[] {
    return entity_registry.getAll().filter(Entity.isInserter).filter(inserter => isByProductOnlyInserter(entity_registry, inserter));
}

/** The largest divisor of `period` that is at most `limit`, or null when there is none of at least `minimum` */
export function largestDivisorAtMost(window_cycle_ticks: number, limit: number, minimum: number = 1): number | null {
    for (let divisor = Math.min(Math.floor(limit), window_cycle_ticks); divisor >= Math.max(minimum, 1); divisor--) {
        if (window_cycle_ticks % divisor === 0) {
            return divisor;
        }
    }
    return null;
}

/**
 * The first ticks of the fewest windows in one window cycle that come at most `interval_ticks` apart, also from the last
 * to the first of the next cycle, or null when they would be closer than a swing. A window cycle that is not whole lasts
 * its whole ticks or one more, so the windows are spread over the whole ticks with the shortest gap last.
 */
function severalWindowStarts(window_cycle_ticks: number, interval_ticks: number, swing_ticks: number): number[] | null {
    const whole_ticks = Math.floor(window_cycle_ticks);
    const count = Math.ceil(window_cycle_ticks / interval_ticks);
    return count * swing_ticks <= whole_ticks ? Array.from({ length: count }, (_, index) => Math.ceil(index * whole_ticks / count)) : null;
}

/** Ticks it takes to fill a hand at the pickup: a belt gives a lane stack a tick, a machine or a chest is the pickup animation */
function pickupTicks(inserter: Inserter, entity_registry: ReadableEntityRegistry, item_name: ItemRef): number {
    const source = entity_registry.getEntityById(inserter.source.entity_id);
    const hand = handSizeFor(inserter, item_name);
    if (source !== null && Entity.isBelt(source)) {
        const lane_stack_size = (source as Belt).lanes.find(lane => sameItem(lane.ingredient_name, item_name))?.stack_size;
        return lane_stack_size ? Math.ceil(hand / lane_stack_size) : inserter.animation.pickup.ticks;
    }
    return inserter.animation.pickup.ticks;
}

/**
 * The clock of an inserter that repeats every at most `interval_ticks`, which `index` staggers from the others on the
 * same machine. On the clock of the window cycle (`window_cycle_ticks`) it repeats every divisor of the window cycle, or has several
 * windows in it where no divisor fits; on a clock of its own (`window_cycle_ticks` null) it repeats every `interval_ticks`.
 */
function clockEvery(
    inserter: Inserter,
    kind: InserterClock["kind"],
    interval_ticks: number,
    pickup_ticks: number,
    window_cycle_ticks: number | null,
    index: number,
    cannotKeepUp: () => string,
): InserterClock {
    const swing_ticks = inserter.animation.total.ticks + 1;
    const repeat_ticks = window_cycle_ticks === null
        ? (interval_ticks >= swing_ticks ? interval_ticks : null)
        : largestDivisorAtMost(window_cycle_ticks, interval_ticks, swing_ticks);
    const modulus = repeat_ticks ?? window_cycle_ticks;
    const starts = repeat_ticks !== null ? [0]
        : window_cycle_ticks === null ? null : severalWindowStarts(window_cycle_ticks, interval_ticks, swing_ticks);
    if (modulus === null || starts === null) {
        throw new Error(
            `Inserter ${inserter.entity_id.number} cannot keep up: ${cannotKeepUp()} lasts ${interval_ticks} ticks `
            + `and a swing takes ${swing_ticks}`
            + (interval_ticks >= swing_ticks && window_cycle_ticks !== null ? ` (and no divisor of the ${window_cycle_ticks} tick clock fits between them)` : "")
            + ". Add another inserter or raise its stack size."
        );
    }

    // the fewest ticks from the start of a window to that of the next
    const gap_ticks = repeat_ticks ?? Math.floor(Math.floor(modulus) / starts.length);
    const window_ticks = Math.min(pickup_ticks + WINDOW_SLACK_TICKS, gap_ticks);
    const stagger = index * (window_ticks + 1);
    const first = stagger + window_ticks <= gap_ticks ? stagger : 0;
    const windows = starts.map(start => OpenRange.from(first + start, first + start + window_ticks - 1));
    return {
        inserter_id: inserter.entity_id,
        kind,
        modulus,
        own_clock: window_cycle_ticks === null,
        window: windows[0],
        ...(windows.length > 1 && { windows }),
    };
}

/**
 * Fuel is burned while a machine crafts, and a machine burns more than its crafting share predicts: each time it stops
 * and starts it spends most of a tick's fuel without crafting (up to 5.3% more in recordings). The share is counted
 * this much higher.
 */
const CRAFTING_SHARE_MARGIN = 1.1;

/**
 * The fuel clock of an inserter. The fuel slot stops a swing once it holds its limit, so at a window the slot has
 * either the limit, or gets a hand. Either way it holds at least the limit (or the hand, if that is less), which lasts
 * the machine `items / burn rate` ticks of crafting. The window repeats that often, so the slot never runs dry; a
 * window more often than that only wakes the inserter up to find the slot full.
 *
 * `crafting_share` is the part of the time the machine crafts in the plan (1 when it never stops). A machine that
 * crafts 80% of the time burns its fuel 80% as fast, so its slot is looked at that much less often. A machine that
 * crafts more than planned, as it can while a build starts up, may run out of fuel for a few ticks before a window.
 *
 * `index` staggers the windows of the inserters that fill the same machine, so they do not all start on the same tick.
 * With `shared_clock_ticks`, the ticks one clock counts for the window cycle and every fuel clock, the window repeats every
 * divisor of that.
 */
function fuelClockFor(
    inserter: Inserter,
    machine: Machine,
    entity_registry: ReadableEntityRegistry,
    index: number = 0,
    crafting_share: number = 1,
    shared_clock_ticks: number | null = null,
    measured_interval_ticks?: number,
): InserterClock {
    const slot = machine.fuel_slot;
    if (!machine.fuel_consumption || !slot) {
        throw new Error(`${machine} does not burn fuel`);
    }

    const items_in_slot_at_a_window = Math.min(handSizeFor(inserter, slot.fuel.item_name), slot.automated_insertion_limit);
    const lasts_ticks = measured_interval_ticks ?? fuelBurnIntervalTicks(inserter, machine, entity_registry, crafting_share);
    // the fuel also has to last while the hand that a window starts is on its way
    const burn_interval_ticks = lasts_ticks - fuelDeliveryTicks(inserter, entity_registry, slot.fuel.item_name);
    const swing_ticks = inserter.animation.total.ticks + 1;
    // a little more often than the fuel lasts, where that lets one short clock hold every fuel clock
    const interval_ticks = shared_clock_ticks === null
        ? burn_interval_ticks
        : largestDivisorAtMost(shared_clock_ticks, burn_interval_ticks, swing_ticks) ?? burn_interval_ticks;
    return clockEvery(
        inserter, "fuel", interval_ticks, pickupTicks(inserter, entity_registry, slot.fuel.item_name), null, index,
        () => `${items_in_slot_at_a_window} ${slot.fuel.item_name.name} in the fuel slot of ${machine.entity_id.id}`,
    );
}

/** Ticks kept spare on top of what a hand of fuel takes to arrive */
const FUEL_DELIVERY_SPARE_TICKS = 2;

/**
 * Ticks from the start of a window until the hand it starts is in the fuel slot: the pickup with its slack for a late
 * belt, the swing and the drop. A slot that was just full enough to be passed over at one window is down to its last
 * fuel at the next, and burns on until that hand arrives: in game a biochamber whose fuel clock left 5 ticks was 17
 * ticks from running out.
 */
export function fuelDeliveryTicks(inserter: Inserter, entity_registry: ReadableEntityRegistry, fuel_item_name: ItemRef): number {
    return pickupTicks(inserter, entity_registry, fuel_item_name) + WINDOW_SLACK_TICKS
        + inserter.animation.rotation.ticks + inserter.animation.drop.ticks + FUEL_DELIVERY_SPARE_TICKS;
}

/** A hand leaves a machine full, and a machine that stops with less than a hand fills it in several windows */
function windowsForAHand(inserter: Inserter, entity_registry: ReadableEntityRegistry, item_name: ItemRef): number {
    const source = entity_registry.getEntityById(inserter.source.entity_id);
    const block = source !== null && Entity.isMachine(source) ? source.outputs.find(it => sameItem(it.item_name, item_name))?.output_block : undefined;
    const held = Math.min(block?.ingredients_blocked_at ?? Infinity, block?.max_stack_size ?? Infinity);
    return Math.max(1, Math.ceil(handSizeFor(inserter, item_name) / held));
}

/**
 * Ticks the fuel a slot is sure to hold at a window lasts a machine that crafts `crafting_share` of the time, over the
 * windows that fill a hand, but no less than an arm can do where the fuel itself lasts that long
 */
function fuelBurnIntervalTicks(inserter: Inserter, machine: Machine, entity_registry: ReadableEntityRegistry, crafting_share: number = 1): number {
    const consumption = machine.fuel_consumption;
    const slot = machine.fuel_slot;
    if (!consumption || !slot) {
        throw new Error(`${machine} does not burn fuel`);
    }
    const items_in_slot_at_a_window = Math.min(handSizeFor(inserter, slot.fuel.item_name), slot.automated_insertion_limit);
    const burning_share = Math.min(1, Math.max(crafting_share, 0) * CRAFTING_SHARE_MARGIN) || 1;
    const lasts_ticks = items_in_slot_at_a_window / (consumption.rate_per_tick * burning_share);
    const shortest_ticks = fuelDeliveryTicks(inserter, entity_registry, slot.fuel.item_name) + inserter.animation.total.ticks + 1;
    return Math.max(Math.floor(lasts_ticks / windowsForAHand(inserter, entity_registry, slot.fuel.item_name)), Math.min(Math.floor(lasts_ticks), shortest_ticks));
}

/** Longest the one clock for the window cycle and the fuel clocks is made to count: 10 minutes */
const MAX_SHARED_FUEL_CLOCK_TICKS = 36_000;

/** How many more enables than the fuel needs are taken for a shorter clock */
const SHARED_FUEL_CLOCK_TOLERANCE = 1.05;

/**
 * The ticks one clock counts to hold the window cycle and every fuel clock: a few window cycles, with each fuel clock a divisor of
 * it that is no longer than its fuel lasts. Fuel clocks of exactly the ticks their fuel lasts seldom share a factor
 * with the window cycle or each other, and the clock that holds them all counts for hours (839040 ticks for a window cycle of 128
 * with fuel clocks of 95 and 138). Looking a little more often gives a short one: 1408 ticks holds fuel clocks of 88
 * and 128.
 *
 * It is the fewest window cycles whose fuel clocks enable no more than `SHARED_FUEL_CLOCK_TOLERANCE` times as often as the
 * fuel needs, or, when no count up to `MAX_SHARED_FUEL_CLOCK_TICKS` does, the one that enables the least. Null when
 * the window cycle is not a whole number of ticks, or no count has a divisor for every fuel clock.
 */
export function sharedFuelClockTicks(
    window_cycle_ticks: number,
    fuel_clocks: ReadonlyArray<{ burn_interval_ticks: number; swing_ticks: number }>,
): number | null {
    if (!Number.isInteger(window_cycle_ticks) || window_cycle_ticks < 1 || fuel_clocks.length === 0) {
        return null;
    }
    const needed = fuel_clocks.reduce((sum, clock) => sum + 1 / clock.burn_interval_ticks, 0);
    let best: { ticks: number; enables: number } | null = null;
    for (let ticks = window_cycle_ticks; ticks <= Math.max(window_cycle_ticks, MAX_SHARED_FUEL_CLOCK_TICKS); ticks += window_cycle_ticks) {
        const moduli = fuel_clocks.map(clock => largestDivisorAtMost(ticks, clock.burn_interval_ticks, clock.swing_ticks));
        if (moduli.some(modulus => modulus === null)) {
            continue;
        }
        const enables = moduli.reduce((sum: number, modulus) => sum + 1 / modulus!, 0);
        if (enables <= needed * SHARED_FUEL_CLOCK_TOLERANCE + 1e-12) {
            return ticks;
        }
        if (best === null || enables < best.enables - 1e-12) {
            best = { ticks, enables };
        }
    }
    return best?.ticks ?? null;
}

/**
 * How many of a by-product the machine may make between two windows of its inserter and still go on.
 *
 * Never more than a hand: a window takes one hand, and what is over adds up from window to window until the machine stops.
 * From its output block on the machine takes no ingredients. Where that is less than a stack, the machine may make no more
 * than what stays a craft's amount under the block. Else its stack stops it: the hand takes what is there when the window
 * opens, but the machine can still hold what it did not take, and a by-product made by chance (a probability per craft) comes
 * in streaks, so only the room the stack has over a hand is counted on.
 */
function roomForByProduct({ output_block, ingredient }: MachineOutput, hand: number): number {
    const { ingredients_blocked_at, max_stack_size } = output_block;
    const room = ingredients_blocked_at < max_stack_size ? ingredients_blocked_at - ingredient.amount : max_stack_size - hand;
    return Math.max(Math.min(hand, room), 1);
}

/** Whole ticks in which a machine makes `items`. A speed is a decimal, so a time a hair under a whole tick is that tick. */
const ticksToMake = (items: number, rate_per_tick: number): number => Math.floor(items / rate_per_tick * (1 + 1e-12));

/**
 * The clock of an inserter that takes by-products, or a main product that nothing asks for, off a machine. The machine makes `rate` of a by-product a tick, and
 * the window repeats often enough for two things:
 *
 * - a hand of it builds up in `hand / rate` ticks, which the window repeats within, so everything the machine made is taken;
 * - the machine never holds so much of it that it stops until the next window: `room / rate` ticks (`roomForByProduct`).
 *
 * The window is short: the inserter checks the machine's output only there, picks up what is ready, and swings once its
 * hand is full. When no divisor of the window cycle fits the room, the hand's interval is used instead. When none fits
 * that either, several windows in the window cycle do the same: close enough for the room, else for the hand.
 */
export function byProductClockFor(
    inserter: Inserter,
    machine: Machine,
    entity_registry: ReadableEntityRegistry,
    window_cycle_ticks: number,
    index: number = 0,
): InserterClock {
    const by_products = machine.outputs.filter(output => inserter.filtered_items.has(output.item_name));
    if (by_products.length === 0) {
        throw new Error(`${inserter.entity_id.id} does not take a by-product of ${machine.entity_id.id}`);
    }
    const swing_ticks = inserter.animation.total.ticks + 1;
    // the item that fills first sets how often the inserter has to look
    const limits = by_products.map(output => {
        const hand = handSizeFor(inserter, output.item_name);
        const rate = output.production_rate.amount_per_tick.toDecimal();
        return {
            output,
            hand_ticks: ticksToMake(hand, rate),
            room_ticks: ticksToMake(roomForByProduct(output, hand), rate),
        };
    });
    const soonest = (key: "hand_ticks" | "room_ticks") =>
        limits.reduce((first, next) => next[key] < first[key] ? next : first);

    // a divisor that keeps the machine going if there is one, else one that at least takes a hand as it builds up
    const for_room = soonest("room_ticks");
    const for_hand = soonest("hand_ticks");
    const divisorFits = (ticks: number) => largestDivisorAtMost(window_cycle_ticks, ticks, swing_ticks) !== null;
    const room_fits = divisorFits(for_room.room_ticks)
        || !divisorFits(for_hand.hand_ticks) && severalWindowStarts(window_cycle_ticks, for_room.room_ticks, swing_ticks) !== null;
    const chosen = room_fits ? for_room : for_hand;
    const interval_ticks = room_fits ? chosen.room_ticks : chosen.hand_ticks;
    return clockEvery(
        inserter, "by-product", interval_ticks,
        pickupTicks(inserter, entity_registry, chosen.output.item_name), window_cycle_ticks, index,
        () => `a hand of ${itemLabel(chosen.output.item_name)} the machine makes`,
    );
}

/**
 * The clock of every inserter outside the plan that has one, keyed by inserter id. `crafting_shares` is the part of the
 * time each machine crafts in the plan, by machine id; a machine without one is taken to craft all the time.
 * `measured_fuel_intervals` is, by machine id, how many ticks the fuel its slot is filled up to lasted at the least in
 * a run of the build: where it is known, the fuel clock is made from it and not from the crafting share.
 */
export function unplannedInserterClocks(
    entity_registry: ReadableEntityRegistry,
    window_cycle_ticks: number,
    crafting_shares: ReadonlyMap<string, number> = new Map(),
    measured_fuel_intervals: ReadonlyMap<string, number> = new Map(),
    /** Ids of the inserters the config sets to always enabled, which are on no clock */
    always_enabled_ids: ReadonlySet<string> = new Set(),
    /** Ids of those the user gives enable windows, which take the place of the clock: none is made for one that no clock keeps up for */
    own_window_ids: ReadonlySet<string> = new Set(),
): Map<string, InserterClock> {
    const clocks = new Map<string, InserterClock>();
    const add = ({ entity_id: { id } }: Inserter, make: () => InserterClock) => {
        try {
            clocks.set(id, make());
        } catch (error) {
            if (!own_window_ids.has(id)) throw error;
        }
    };
    const used_per_machine = new Map<string, number>();
    const nextIndex = (machine: Machine) => {
        const index = used_per_machine.get(machine.entity_id.id) ?? 0;
        used_per_machine.set(machine.entity_id.id, index + 1);
        return index;
    };

    const fuel_inserters = fuelOnlyInserters(entity_registry).filter(inserter => !always_enabled_ids.has(inserter.entity_id.id)).flatMap(inserter => {
        const machine = entity_registry.getEntityByIdOrThrow(inserter.sink.entity_id);
        return Entity.isMachine(machine) ? [{ inserter, machine, crafting_share: crafting_shares.get(machine.entity_id.id) ?? 1 }] : [];
    });
    // the measured interval is for a slot filled to its limit in one window
    const measuredInterval = (inserter: Inserter, machine: Machine): number | undefined => {
        const slot = machine.fuel_slot;
        const measured = measured_fuel_intervals.get(machine.entity_id.id);
        return slot && measured !== undefined && handSizeFor(inserter, slot.fuel.item_name) >= slot.automated_insertion_limit
            && windowsForAHand(inserter, entity_registry, slot.fuel.item_name) === 1
            ? measured
            : undefined;
    };
    const shared_clock_ticks = sharedFuelClockTicks(window_cycle_ticks, fuel_inserters.map(({ inserter, machine, crafting_share }) => ({
        burn_interval_ticks: (measuredInterval(inserter, machine) ?? fuelBurnIntervalTicks(inserter, machine, entity_registry, crafting_share))
            - fuelDeliveryTicks(inserter, entity_registry, machine.fuel_slot!.fuel.item_name),
        swing_ticks: inserter.animation.total.ticks + 1,
    })));
    for (const { inserter, machine, crafting_share } of fuel_inserters) {
        add(inserter, () => fuelClockFor(
            inserter, machine, entity_registry, nextIndex(machine), crafting_share, shared_clock_ticks, measuredInterval(inserter, machine),
        ));
    }
    for (const inserter of byProductOnlyInserters(entity_registry)) {
        const machine = entity_registry.getEntityByIdOrThrow(inserter.source.entity_id);
        if (Entity.isMachine(machine) && !always_enabled_ids.has(inserter.entity_id.id)) {
            add(inserter, () => byProductClockFor(inserter, machine, entity_registry, window_cycle_ticks, nextIndex(machine)));
        }
    }
    return clocks;
}

/**
 * The several windows of the by-product clocks of a window cycle that is not whole and is rounded down to `whole_ticks`, by
 * inserter id. The intervals are whole ticks, so every such window cycle has the same windows: they are made for half a tick more.
 */
export function roundedByProductWindows(entity_registry: ReadableEntityRegistry, whole_ticks: number, always_enabled_ids?: ReadonlySet<string>, own_window_ids?: ReadonlySet<string>): Map<string, readonly OpenRange[]> {
    try {
        const clocks = unplannedInserterClocks(entity_registry, whole_ticks + 0.5, undefined, undefined, always_enabled_ids, own_window_ids);
        return new Map(Array.from(clocks).flatMap(([id, { kind, windows }]) => kind === "by-product" && windows !== undefined ? [[id, windows] as const] : []));
    } catch {
        // an inserter that cannot keep up on such a window cycle: no clock of one can be rounded down to these ticks
        return new Map();
    }
}

/** The machines that work for their by-product alone (`clearsMainProduct`), by id */
function byProductMachines(registry: ReadableEntityRegistry): Map<string, Machine> {
    const inserters = registry.getAll().filter(Entity.isInserter), belts = registry.getAll().filter(Entity.isBelt);
    return new Map(registry.getAll().filter(Entity.isMachine).filter(machine => inserters.some(it =>
        it.source.entity_id.id === machine.entity_id.id && clearsMainProduct(registry, it, machine, inserters, belts))).map(it => [it.entity_id.id, it]));
}

/**
 * The windows of the inserters that bring ingredients to a machine that works for its by-product alone, by inserter id, as often
 * as the machine uses up what it is sure to hold after one. It stops for a few of the by-product and goes on when these are taken,
 * at another time in every window cycle: windows only where it crafted in the planning run would leave it without ingredients.
 */
export function byProductFeedWindows(registry: ReadableEntityRegistry, window_cycle_ticks: number): Map<string, OpenRange[]> {
    const machines = byProductMachines(registry);
    return new Map(registry.getAll().filter(Entity.isInserter).flatMap(inserter => {
        const inputs = [...machines.get(inserter.sink.entity_id.id)?.inputs.values() ?? []].filter(input => inserter.filtered_items.has(input.item_name));
        if (inputs.length === 0) return [];
        const windows_per_tick = inputs.reduce((sum, input) =>
            sum + input.consumption_rate.rate_per_tick / Math.min(handSizeFor(inserter, input.item_name), input.automated_insertion_limit.quantity), 0);
        const interval_ticks = Math.max(ticksToMake(1, windows_per_tick), 2 * (inserter.animation.total.ticks + 1));
        const pickup_ticks = Math.max(...inputs.map(input => pickupTicks(inserter, registry, input.item_name)));
        const clock = clockEvery(inserter, "by-product", interval_ticks, pickup_ticks, window_cycle_ticks, 0, () => "a hand of ingredients");
        return [[inserter.entity_id.id, clockWindowsOverWindowCycle(clock, window_cycle_ticks)] as const];
    }));
}

/**
 * Ticks in which such a machine makes one more of the by-product that an inserter takes, by inserter id. It goes on a little later
 * on its clocks than in the planning run, whose windows end with the last item of a hand.
 */
export function byProductRoomTicks(registry: ReadableEntityRegistry): Map<string, number> {
    const machines = byProductMachines(registry);
    return new Map(registry.getAll().filter(Entity.isInserter).flatMap(({ entity_id, source, filtered_items }) => {
        const taken = machines.get(source.entity_id.id)?.outputs.slice(1).filter(output => filtered_items.has(output.item_name)) ?? [];
        return taken.length === 0 ? [] : [[entity_id.id, Math.max(...taken.map(it => Math.ceil(1 / it.production_rate.amount_per_tick.toDecimal())))] as const];
    }));
}

/** The windows of a clock repeated over a window cycle, for a clock whose modulus divides it or is all of it */
export function clockWindowsOverWindowCycle(clock: InserterClock, window_cycle_ticks: number): OpenRange[] {
    const windows: OpenRange[] = [];
    for (let start = 0; start < window_cycle_ticks; start += clock.modulus) {
        for (const window of windowsOfClock(clock)) windows.push(OpenRange.from(start + window.start_inclusive, start + window.end_inclusive));
    }
    return windows;
}
