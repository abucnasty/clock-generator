import { ItemSet, type ItemRef } from "../../data/item-ref";
import { rateText } from "../../config/setpoint-rate";
import { lcm } from "../../data-types/fraction";
import { FactorioBlueprint, BlueprintBuilder } from "../../blueprints/blueprint";
import { Direction, Entity as CircuitEntity, fitPlayerDescription, Position, SignalId, wire, WireConnection } from "../../blueprints/components";
import { DeciderCombinatorEntity } from "../../blueprints/entity/decider-combinator";
import { ArithmeticCombinatorEntity } from "../../blueprints/entity/arithmetic-combinator";
import { ConstantCombinatorEntity } from "../../blueprints/entity/constant-combinator";
import { Duration, OpenRange } from "../../data-types";
import { ReadableEntityRegistry, EntityId, Entity } from "../../entities";
import { InventoryTransfer } from "../sequence/inventory-transfer";
import type { WindowTransferHistory } from "../sequence/inventory-transfer-history";
import { OutputCyclePlan } from "../sequence/cycle/output-cycle";
import { InserterClock, windowsOfClock } from "../sequence/unplanned-inserter-clock";
import {
    chestDrillDescriptionLines, clockDescriptionLines, deciderWindows, formatRate, generatorDescriptionLines, itemIcons, lockFilterDescription, PART_OF_THE_CLOCK,
    ownWindowsDescriptionLines, plannedDescriptionLines, shownWindowCycleTicks, turnLine, unplannedDescriptionLines,
} from "./descriptions";
import { GENERATOR } from "../../generator";
import { wholeBounds } from "../../common/subtick-window-cycle";
import { GROUP_GAP_TILES, placeByTurns, TurnGroup, turnTicks } from "./turn-groups";
import { FactorioDataService } from "../../data/factorio-data-service";
import { combinatorKey, combinatorLetters, type CombinatorLetter } from "./combinator-letters";

/** The config's inserters and drills that are not among those with windows: no combinator switches them on */
function notClocked(entity_registry: ReadableEntityRegistry, clocked: EntityId[]): { inserters: number[]; drills: number[] } {
    const on_the_clock = new Set(clocked.map(it => it.id));
    const numbers = (is: (entity: Entity) => boolean) => entity_registry.getAll()
        .filter(entity => is(entity) && !on_the_clock.has(entity.entity_id.id))
        .map(entity => entity.entity_id.number)
        .sort((a, b) => a - b);
    return { inserters: numbers(Entity.isInserter), drills: numbers(Entity.isDrill) };
}

/** Independent own-clock inserters, and drills in windows of the user's, grouped by ascending modulus, then by kind and window in ascending id order. */
export function ownClockGroups(inserter_clocks: ReadonlyMap<string, InserterClock>): { modulus: number; groups: { inserter_clock: InserterClock; clocks: InserterClock[] }[] }[] {
    const own_clocks = Array.from(inserter_clocks.values()).filter(clock => clock.own_clock).sort((a, b) => a.inserter_id.number - b.inserter_id.number);
    return Array.from(new Set(own_clocks.map(clock => clock.modulus))).sort((a, b) => a - b).map(modulus => {
        const by_window = new Map<string, { inserter_clock: InserterClock; clocks: InserterClock[] }>();
        for (const clock of own_clocks.filter(it => it.modulus === modulus)) {
            const key = [clock.inserter_id.type, clock.kind, ...windowsOfClock(clock).map(window => `${window.start_inclusive}-${window.end_inclusive}`)].join();
            const shared = by_window.get(key) ?? { inserter_clock: clock, clocks: [] };
            shared.clocks.push(clock);
            by_window.set(key, shared);
        }
        return { modulus, groups: Array.from(by_window.values()) };
    });
}

/** The inserters or the drills of each group of `ownClockGroups`, with the items they carry or mine */
function ownWindowGroups(clocks: readonly { inserter_clock: InserterClock; clocks: InserterClock[] }[], entity_registry: ReadableEntityRegistry) {
    return clocks.flatMap(({ inserter_clock, clocks }) => {
        const entities = clocks.flatMap(clock => {
            const entity = entity_registry.getEntityById(clock.inserter_id);
            return entity === null ? [] : Entity.isInserter(entity) ? [{ id: entity.entity_id, items: [...entity.filtered_items] }]
                : Entity.isDrill(entity) ? [{ id: entity.entity_id, items: [entity.item.name] }] : [];
        });
        const kind = EntityId.isDrill(inserter_clock.inserter_id) ? "drill" as const : "inserter" as const;
        return entities.length > 0 ? [{ inserter_clock, kind, entities }] : [];
    });
}

/** What the lines of an enabling combinator say about the clock it reads */
interface WindowCycleText {
    /** The window cycle as its lines give it (shownWindowCycleTicks) */
    ticks: string;
    /** The scale of a subtick clock, whose windows are in 1/scale ticks */
    subtick_scale?: number;
}

function createDeciderCombinatorForTransfers(
    inventory_transfers: readonly Pick<InventoryTransfer, "tick_range">[],
    entity_id: EntityId,
    entity_registry: ReadableEntityRegistry,
    cycle: OutputCyclePlan,
    cycles_in_window_cycle: number,
    window_cycle: WindowCycleText,
    position: Position,
    mapRanges: (ranges: OpenRange[]) => OpenRange[],
    modulo?: { split: ModuloRanges; signal: SignalId },
    inserter_clock?: InserterClock,
    /** The entities with the same windows, which are wired to this combinator too */
    merged_entity_ids: EntityId[] = [],
    /** The line that says which group's turn the combinator stands first in, for the first combinator of a group */
    turn_line?: string,
    /** The letter of every combinator of the clock, which ends the first line of the description of this one */
    letters: ReadonlyMap<string, CombinatorLetter> = new Map(),
): { combinator: DeciderCombinatorEntity; inserter_ids: number[] } {
    const entity = entity_registry.getEntityByIdOrThrow(entity_id)
    let description_lines: string[] = []

    const swing_counts = cycle.entity_transfer_map.get(entity_id);

    const items = new ItemSet();

    if (Entity.isInserter(entity)) {
        entity.filtered_items.forEach(item_name => items.add(item_name));
    } else if (Entity.isDrill(entity)) {
        items.add(entity.item.name);
    } else {
        throw new Error(`Entity ${entity_id} is not an inserter or drill`);
    }

    const entity_ids = [entity_id, ...merged_entity_ids];
    // the entities that share a decider carry the items of all of them
    for (const merged_id of merged_entity_ids) {
        const merged = entity_registry.getEntityById(merged_id);
        if (merged !== null && Entity.isInserter(merged)) merged.filtered_items.forEach(item_name => items.add(item_name));
        else if (merged !== null && Entity.isDrill(merged)) items.add(merged.item.name);
    }
    const ranges = mapRanges(inventory_transfers.map(transfer => transfer.tick_range));
    const letter = letters.get(combinatorKey(Entity.isInserter(entity) ? "inserter" : "drill", entity_ids.map(it => it.number)))?.letter;

    const repeat = modulo ? { modulus: modulo.split.modulus, signal: modulo.signal } : undefined;
    const windows = deciderWindows(ranges, clockValueRanges, repeat, window_cycle.subtick_scale);
    const off = inserter_clock?.kind === "off";
    if (inserter_clock?.kind === "own-windows" || off) {
        description_lines = ownWindowsDescriptionLines(entity_ids, entity_registry, items, windows, window_cycle.ticks, turn_line, letter);
    } else if (swing_counts) {
        description_lines = plannedDescriptionLines(
            entity_ids,
            entity_registry,
            items,
            entity_ids.flatMap(id => {
                const counts = cycle.entity_transfer_map.get(id);
                return counts === undefined ? [] : [{ entity_id: id, swings: counts.total_transfer_count.multiply(cycles_in_window_cycle) }];
            }),
            windows,
            window_cycle.ticks,
            turn_line,
            letter,
        );
    }

    if (!swing_counts && inserter_clock && inserter_clock.kind !== "own-windows" && !off && Entity.isInserter(entity)) {
        // the window repeats every modulus ticks on the clock, or on the modulo the decider reads when that is its length
        const signal = modulo && modulo.split.modulus === inserter_clock.modulus ? modulo.signal : SignalId.clock;
        // several windows show the values the decider reads, with their unit and the window cycle as the other lines show it
        const several = inserter_clock.windows !== undefined;
        const shown = clockValueRanges(several ? ranges : wholeRanges([inserter_clock.window]));
        description_lines = unplannedDescriptionLines(entity_ids, entity_registry, items, inserter_clock, shown, signal, turn_line, letter,
            several ? window_cycle : undefined);
    }

    if (!swing_counts && inserter_clock?.kind !== "own-windows" && Entity.isDrill(entity)) {
        // a drill into a chest: its windows are made from the takes out of the chest, outside the swing counts
        description_lines = chestDrillDescriptionLines(entity_ids, entity_registry, items, windows, window_cycle.ticks, turn_line, letter);
    }

    const outputs = Array.from(items).map(item_name => SignalId.item(item_name));

    const decider = (off ? DeciderCombinatorEntity.never(outputs) : modulo
        ? DeciderCombinatorEntity.fromSignalRanges([
            { signal: modulo.signal, ranges: clockValueRanges(modulo.split.repeating) },
            { signal: SignalId.clock, ranges: clockValueRanges(modulo.split.remaining) },
        ], outputs)
        : DeciderCombinatorEntity.fromRanges(SignalId.clock, clockValueRanges(ranges), outputs))
        .setPosition(position)
        .setMultiLinePlayerDescription(description_lines);

    // the inserters or drills its description names, which are wired to it
    const named = description_lines.length > 0 ? entity_ids.map(it => it.number) : [];
    const inserter_ids = Entity.isInserter(entity) ? named : [];
    if (named.length > 0) {
        const ascending = named.slice().sort((a, b) => a - b);
        decider.setTags(Entity.isInserter(entity) ? { inserters: ascending } : { drills: ascending });
    }
    return { combinator: decider.build(), inserter_ids }
}

/**
 * The rate the clock was made for, so a blueprint says what it is meant to deliver:
 * "Setpoint: 265 [item=agricultural-science-pack] per second over 5 copies (53 each)"
 */
function targetRateDescription(cycle: OutputCyclePlan): string {
    const target = cycle.production_rate;
    const fluid = cycle.fluid_per_cycle !== undefined;
    const item = target.total_production_rate.item;
    const item_icon = fluid ? `[fluid=${item.name}]` : SignalId.toDescriptionString(SignalId.item(item));
    const total = target.exact_setpoint ? rateText(target.exact_setpoint) : formatRate(target.total_production_rate.amount_per_second.toDecimal());
    if (target.copies === 1) {
        return `Setpoint: ${total} ${item_icon} per second`;
    }
    const each = target.exact_setpoint ? target.machine_production_rate.amount_per_second.toString() : formatRate(target.machine_production_rate.amount_per_second.toDecimal());
    return `Setpoint: ${total} ${item_icon} per second over ${target.copies} copies (${each} each)`;
}

/**
 * A clock for a fractional window cycle p/q ticks: a normal clock counts p ticks, and two arithmetic
 * combinators turn that into (clock * q) % p, the position in the window cycle in 1/q-tick units.
 * The pattern wraps seamlessly because the window cycle p times q is a multiple of p.
 */
export interface SubtickClock {
    /** p: window cycle in ticks, and the modulo applied to the subtick clock */
    window_cycle_ticks: number;
    /** q: how many scaled units make one tick */
    scale: number;
}

/** Ticks added between the clock and the deciders by the multiply and modulo combinators */
const SUBTICK_CLOCK_EXTRA_LATENCY_TICKS = 2;

/**
 * Every clock counts from 1, not 0: a decider reads an absent signal as 0, so a window from 0 would still enable
 * its inserter with the clock switched off. The decider that counts a clock outputs 1 where the count starts over
 * and adds 1 to each modulo of the count (see DeciderCombinatorEntity.clock), and the filter after the subtick clock
 * adds 1 to it. Each modulo and the subtick clock is a tick behind the count: that tick makes up for the one the
 * decider adds, so each is its position in its modulus plus 1 and nothing has to be shifted.
 * The windows stay 0-based positions in the window cycle; only the constants of the deciders are this much more.
 */
const CLOCK_FIRST_VALUE = 1;

/** Windows of 0-based positions as the values of the clock, or of a modulo of it, they are open for */
function clockValueRanges(ranges: OpenRange[]): OpenRange[] {
    return ranges.map(range => OpenRange.from(range.start_inclusive + CLOCK_FIRST_VALUE, range.end_inclusive + CLOCK_FIRST_VALUE));
}

/** How far a wire reaches between two combinators, in tiles, with some margin under the 9 of a copper wire */
export const WIRE_REACH_TILES = 8;

/**
 * Red wires from the lock to each of the receivers, in order along the row of combinators. A wire does not reach
 * further than WIRE_REACH_TILES, so the lock passes by the combinators between two receivers that are further apart:
 * the lock signal reaches their inputs too, where nothing reads it.
 */
export function lockWires(lock: ConstantCombinatorEntity, receivers: CircuitEntity[], row: CircuitEntity[]): WireConnection[] {
    const distance = (a: CircuitEntity, b: CircuitEntity) => Math.hypot(a.position.x - b.position.x, a.position.y - b.position.y);
    const wires: WireConnection[] = [];
    let last: CircuitEntity = lock;
    const connect = (to: CircuitEntity) => {
        wires.push(wire.red(last === lock ? wire.circuit(lock) : wire.input(last), wire.input(to)));
        last = to;
    };
    for (const receiver of receivers.slice().sort((a, b) => a.position.x - b.position.x)) {
        while (distance(last, receiver) > WIRE_REACH_TILES) {
            // the furthest combinator on the way that this wire reaches
            const hop = row
                .filter(entity => entity.position.x > last.position.x && distance(last, entity) <= WIRE_REACH_TILES)
                .sort((a, b) => b.position.x - a.position.x)[0];
            if (hop === undefined || hop === last) {
                throw new Error(`The lock does not reach the combinator at (${receiver.position.x}, ${receiver.position.y})`);
            }
            connect(hop);
        }
        connect(receiver);
    }
    return wires;
}

/** Decider constants are whole numbers; fractional bounds (from a fractional window cycle's wrap) are rounded inward */
function wholeRanges(ranges: OpenRange[]): OpenRange[] {
    return ranges.flatMap(range => {
        const bounds = wholeBounds(range.start_inclusive, range.end_inclusive);
        return bounds === null ? [] : [OpenRange.from(bounds[0], bounds[1])];
    });
}

/** A decider's clock windows as the part repeating every `modulus` ticks plus the remaining windows */
interface ModuloRanges {
    modulus: number;
    /** Positions in [0, modulus) enabled in every repeat */
    repeating: OpenRange[];
    /** Clock windows not covered by the repeating part */
    remaining: OpenRange[];
}

function maskRuns(mask: Uint8Array, length: number): OpenRange[] {
    const runs: OpenRange[] = [];
    let start = -1;
    for (let i = 0; i <= length; i++) {
        if (i < length && mask[i]) {
            if (start < 0) {
                start = i;
            }
        } else if (start >= 0) {
            runs.push(OpenRange.from(start, i - 1));
            start = -1;
        }
    }
    return runs;
}

/**
 * The split of whole-tick windows in a whole-tick window cycle that needs the fewest decider conditions, or null when
 * no divisor of the window cycle beats listing every window. Long window cycles (a high LCM) mostly repeat every crafting cycle.
 */
export function splitRepeatingRanges(ranges: OpenRange[], window_cycle_ticks: number): ModuloRanges | null {
    if (!Number.isInteger(window_cycle_ticks) || ranges.length < 2) {
        return null;
    }
    const mask = new Uint8Array(window_cycle_ticks);
    for (const range of ranges) {
        for (let tick = Math.max(0, range.start_inclusive); tick <= Math.min(window_cycle_ticks - 1, range.end_inclusive); tick++) {
            mask[tick] = 1;
        }
    }
    let best: ModuloRanges | null = null;
    let best_count = maskRuns(mask, window_cycle_ticks).length;
    for (let modulus = 1; modulus < window_cycle_ticks; modulus++) {
        if (window_cycle_ticks % modulus !== 0) {
            continue;
        }
        const repeating_mask = new Uint8Array(modulus);
        for (let position = 0; position < modulus; position++) {
            let every = 1;
            for (let tick = position; tick < window_cycle_ticks && every; tick += modulus) {
                every = mask[tick];
            }
            repeating_mask[position] = every;
        }
        const repeating = maskRuns(repeating_mask, modulus);
        if (repeating.length === 0 || repeating.length >= best_count) {
            continue;
        }
        const remaining_mask = mask.map((enabled, tick) => enabled && !repeating_mask[tick % modulus] ? 1 : 0);
        const remaining = maskRuns(remaining_mask, window_cycle_ticks);
        if (repeating.length + remaining.length < best_count) {
            best = { modulus, repeating, remaining };
            best_count = repeating.length + remaining.length;
        }
    }
    return best;
}

/** The signal one clock for the window cycle and the fuel clocks counts on, which leaves the clock signal for the clock of the window cycle */
const MERGED_CLOCK_SIGNAL = SignalId.virtual("signal-T");

/** The largest count a signal holds */
const MAX_SIGNAL_VALUE = 2 ** 31 - 1;

/**
 * Ticks one clock has to count to hold a whole number of window cycles and of every fuel clock: their least common
 * multiple. Null when the window cycle is not a whole number of ticks or the count does not fit a signal.
 */
export function mergedClockTicks(window_cycle_ticks: number, fuel_clock_ticks: number[]): number | null {
    if (!Number.isInteger(window_cycle_ticks) || fuel_clock_ticks.some(ticks => !Number.isInteger(ticks) || ticks < 1)) {
        return null;
    }
    let merged = window_cycle_ticks;
    for (const ticks of fuel_clock_ticks) {
        merged = lcm(merged, ticks);
        if (merged > MAX_SIGNAL_VALUE) {
            return null;
        }
    }
    return merged;
}

/** Whole-tick windows that run past the end of the window cycle, carried over to its start */
function wrapRangesIntoWindowCycle(ranges: OpenRange[], window_cycle_ticks: number): OpenRange[] {
    if (!Number.isInteger(window_cycle_ticks)) {
        return OpenRange.reduceRanges(ranges);
    }
    return OpenRange.reduceRanges(ranges.flatMap(range => range.end_inclusive < window_cycle_ticks || range.start_inclusive >= window_cycle_ticks
        ? [range]
        : [OpenRange.from(range.start_inclusive, window_cycle_ticks - 1), OpenRange.from(0, range.end_inclusive - window_cycle_ticks)]));
}

/** Several windows of a by-product inserter are never split: they stay on the clock of the window cycle, with no modulo of it for them */
export function splitClockWindows(ranges: OpenRange[], period: number, inserter_clock?: InserterClock): ModuloRanges | null {
    if (inserter_clock?.kind === "by-product" && inserter_clock.windows !== undefined) return null;
    return splitRepeatingRanges(wrapRangesIntoWindowCycle(wholeRanges(ranges), period), period);
}

/**
 * Windows in ticks of the p/q window cycle, as 0-based positions of the subtick clock shifted back by the extra combinator
 * latency. The count is its position plus the first value, a tick ahead, which makes up for one tick of the latency.
 */
function subtickRanges(ranges: OpenRange[], clock: SubtickClock): OpenRange[] {
    const { window_cycle_ticks: p, scale: q } = clock;
    const latency_positions = (SUBTICK_CLOCK_EXTRA_LATENCY_TICKS - CLOCK_FIRST_VALUE) * q;
    const scaled: OpenRange[] = [];
    for (const range of ranges) {
        const bounds = wholeBounds(range.start_inclusive * q, range.end_inclusive * q);
        if (bounds === null) {
            continue;
        }
        const [start, end] = bounds;
        const length = end - start + 1;
        if (length >= p) {
            return [OpenRange.from(0, p - 1)];
        }
        scaled.push(...OpenRange.wrappedFromStartAndDuration(start - latency_positions, length, p));
    }
    return OpenRange.reduceRanges(scaled);
}

/** What the combinators of a clock blueprint do, as data, for what builds it to read instead of their descriptions */
export interface ClockSchedule {
    /**
     * Ticks the clock counts before it starts over: the window cycle, the whole ticks of a subtick clock, or the count of a
     * clock merged with fuel clocks. The game counts only its whole part.
     */
    counted_ticks: number;
    /** Each combinator that enables inserters, by its entity number in the blueprint, with the config ids of those inserters */
    inserter_combinators: { entity_number: number; inserter_ids: number[] }[];
}

/** A window decider has a connection to its group when it names their arms. */
export function namesWindowInserters(
    id: EntityId,
    cycle: OutputCyclePlan,
    inserter_clocks: ReadonlyMap<string, InserterClock>,
    registry: ReadableEntityRegistry,
): boolean {
    return Entity.isInserter(registry.getEntityByIdOrThrow(id))
        && (cycle.entity_transfer_map.has(id) || inserter_clocks.has(id.id));
}

/**
 * The decider that counts a clock, first in its row at x 0.5, described by the clock's lines and tagged as the
 * generator's, for a clock blueprint and a witness's residue circuit alike
 */
export function clockCounter(ticks: number, description: string[], signal: SignalId = SignalId.clock, derived: SignalId[] = []): DeciderCombinatorEntity {
    return DeciderCombinatorEntity
        .clock(ticks, signal, derived)
        .setPosition(Position.fromXY(0.5, 0))
        .setDirection(Direction.SOUTH)
        .setMultiLinePlayerDescription(description)
        .setTags({ generator: { ...GENERATOR } })
        .build();
}

/** A clock blueprint, whether some of its windows are checked against a modulo of the clock, and its schedule */
export interface SignalPerInserterBlueprint {
    blueprint: FactorioBlueprint;
    /** Some window repeats within the window cycle and is checked against the clock modulo its length: a modulo clock */
    modulo: boolean;
    schedule: ClockSchedule;
}

export function createSignalPerInserterBlueprint(
    final_output_item_name: ItemRef,
    cycle: OutputCyclePlan,
    total_duration: Duration,
    /** The whole number of crafting cycles the window cycle is made of (the recipe LCM), which the swings of a cycle are multiplied by */
    cycles_in_window_cycle: number,
    history: WindowTransferHistory,
    entity_registry: ReadableEntityRegistry,
    subtick_clock?: SubtickClock,
    use_modulo: boolean = false,
    inserter_clocks: ReadonlyMap<string, InserterClock> = new Map(),
    /**
     * The groups that take turns in the windows (the grouped hands rule's): the combinators stand in a block for each group,
     * in the order of its turn, with a gap between the blocks, and the first of each says when its turn is. Where there are
     * none, or the clock is a subtick clock, the combinators stand in one row in the order of their entity ids.
     */
    turns: readonly TurnGroup[] = [],
    /** Short reason lines for unclocked machine drills, placed on the clock decider when they fit */
    drill_reasons: readonly string[] = [],
): SignalPerInserterBlueprint {

    const inventory_transfers = history.getAllTransfers()

    const fluid = cycle.fluid_per_cycle !== undefined;
    let x = 0.5;


    // Fuel inserters are on clocks of their own, one per interval, as is one in windows of the user's that the window cycle
    // holds no whole number of. One clock counts as many window cycles as it takes for every fuel clock to fit a whole number of times, on a signal of its own, and a modulo of it gives the clock of
    // the window cycle (on the clock signal, so everything that reads the clock is as without fuel) and each fuel clock.
    // A subtick clock, or a count too long for a signal, keeps separate fuel clocks instead.
    const own_groups = ownClockGroups(inserter_clocks);
    const fuel_inserter_clocks = own_groups.flatMap(group => group.groups.flatMap(it => it.clocks));
    const has_fuel_clock = fuel_inserter_clocks.some(clock => clock.kind === "fuel");
    const fuel_moduli = own_groups.map(group => group.modulus);
    const merged_clock_ticks = subtick_clock || (total_duration.exact_ticks && total_duration.exact_ticks.denominator !== 1) || fuel_moduli.length === 0 ? null : mergedClockTicks(total_duration.ticks, fuel_moduli);
    // the clock of the window cycle is a modulo of the one clock, unless every fuel clock already fits the window cycle
    const window_cycle_modulus = merged_clock_ticks !== null && merged_clock_ticks !== total_duration.ticks ? total_duration.ticks : null;
    const counted_signal = window_cycle_modulus === null ? SignalId.clock : MERGED_CLOCK_SIGNAL;
    const period = total_duration.exact_ticks;
    const whole_ticks = period ? Number(BigInt(period.numerator) / BigInt(period.denominator)) : total_duration.ticks;
    const counted_ticks = merged_clock_ticks ?? (subtick_clock ? subtick_clock.window_cycle_ticks : whole_ticks);

    const window_cycle: WindowCycleText = {
        ticks: shownWindowCycleTicks(subtick_clock ? total_duration.ticks : whole_ticks, subtick_clock !== undefined),
        ...(subtick_clock ? { subtick_scale: subtick_clock.scale } : {}),
    };

    const subtick_combinators = subtick_clock ? [
        ArithmeticCombinatorEntity.withConstant({
            input: SignalId.clock,
            operation: "*",
            constant: subtick_clock.scale,
            output: SignalId.clock,
            position: Position.fromXY(x += 1, 0),
            description: [`${PART_OF_THE_CLOCK} Subtick clock: ${SignalId.toDescriptionString(SignalId.clock)} × ${subtick_clock.scale}`],
        }),
        ArithmeticCombinatorEntity.withConstant({
            input: SignalId.clock,
            operation: "%",
            constant: subtick_clock.window_cycle_ticks,
            output: SignalId.clock,
            position: Position.fromXY(x += 1, 0),
            description: [`${PART_OF_THE_CLOCK} Subtick clock: ${SignalId.toDescriptionString(SignalId.clock)} mod ${subtick_clock.window_cycle_ticks}, the position in 1/${subtick_clock.scale} ticks`],
        }),
    ] : [];

    const decider_combinator_entities: DeciderCombinatorEntity[] = []
    // the config ids of the inserters each schedule combinator enables
    const inserters_of = new Map<DeciderCombinatorEntity, number[]>();

    const sorted_entity_ids = Array.from(inventory_transfers.keys()).sort((a, b) => a.id.localeCompare(b.id));

    // a window that runs past the end of the window cycle carries on at its start
    const wholeRangesInWindowCycle = (ranges: OpenRange[]) => wrapRangesIntoWindowCycle(wholeRanges(ranges), total_duration.ticks);
    const splits = new Map(sorted_entity_ids.map(entity_id => [entity_id, subtick_clock || !use_modulo ? null : splitClockWindows(
        inventory_transfers.get(entity_id)!.map(transfer => transfer.tick_range), total_duration.ticks, inserter_clocks.get(entity_id.id),
    )] as const));
    const split_moduli = Array.from(splits.values()).flatMap(split => split ? [split.modulus] : []);
    const merged_moduli = merged_clock_ticks === null ? [] : fuel_moduli.concat(window_cycle_modulus ?? []);
    const moduli = Array.from(new Set(split_moduli.concat(merged_moduli))).sort((a, b) => a - b);
    const modulo_letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").filter(letter => `signal-${letter}` !== MERGED_CLOCK_SIGNAL.name);
    const modulo_signals = new Map(moduli.map((modulus, index) => [
        modulus,
        // the clock of the window cycle is on the clock signal, where everything that reads the clock expects it
        modulus === window_cycle_modulus ? SignalId.clock : SignalId.virtual(`signal-${modulo_letters[index % modulo_letters.length]}`),
    ] as const));
    // The letter of each combinator that switches inserters or drills on, from every one of them before any is built: the order of
    // the letters is that of the first config id of each group, not the order the combinators are made in. A combinator described
    // by no line has no ids named and is not in the schedule, so it has none (see createDeciderCombinatorForTransfers).
    const letters = combinatorLetters(((): { inserters: number[][]; drills: number[][] } => {
        const groups = { inserters: [] as number[][], drills: [] as number[][] };
        for (const entity_id of sorted_entity_ids) {
            const entity = entity_registry.getEntityByIdOrThrow(entity_id);
            const described = Entity.isDrill(entity) || namesWindowInserters(entity_id, cycle, inserter_clocks, entity_registry);
            if (!described) {
                continue;
            }
            const numbers = [entity_id, ...(history.merged_entities.get(entity_id.id) ?? [])].map(it => it.number);
            (Entity.isInserter(entity) ? groups.inserters : groups.drills).push(numbers);
        }
        for (const { groups: window_groups } of own_groups) {
            for (const { kind, entities } of ownWindowGroups(window_groups, entity_registry)) {
                (kind === "drill" ? groups.drills : groups.inserters).push(entities.map(it => it.id.number));
            }
        }
        return groups;
    })());
    const moduloDescription = (modulus: number): string[] =>
        [`${PART_OF_THE_CLOCK} ${SignalId.toDescriptionString(modulo_signals.get(modulus)!)} = ${SignalId.toDescriptionString(counted_signal)} mod ${modulus}`];
    const modulo_combinators = moduli.map(modulus => ArithmeticCombinatorEntity.withConstant({
        input: counted_signal,
        operation: "%",
        constant: modulus,
        output: modulo_signals.get(modulus)!,
        position: Position.fromXY(x += 1, 0),
        description: moduloDescription(modulus),
    }));

    const window_cycle_desc = subtick_clock
        ? `Period ${window_cycle.ticks} ticks; counts ${CLOCK_FIRST_VALUE}–${subtick_clock.window_cycle_ticks} (${subtick_clock.scale} periods), read in 1/${subtick_clock.scale} ticks`
        : !Number.isInteger(total_duration.ticks)
            ? `Period ${window_cycle.ticks} ticks (${formatRate(total_duration.ticks)} rounded down: runs a little fast); counts ${CLOCK_FIRST_VALUE}–${window_cycle.ticks}`
            : window_cycle_modulus !== null
                ? `Period ${window_cycle.ticks} ticks; counts ${CLOCK_FIRST_VALUE}–${merged_clock_ticks} on ${SignalId.toDescriptionString(counted_signal)} (${merged_clock_ticks! / total_duration.ticks} periods${has_fuel_clock ? ", for the fuel clocks" : ""}); ${SignalId.toDescriptionString(SignalId.clock)} = that mod ${total_duration.ticks}`
                : `Period ${window_cycle.ticks} ticks; counts ${CLOCK_FIRST_VALUE}–${counted_ticks}`;
    const modulo = split_moduli.length > 0;
    const window_cycle_line = `Period: ${window_cycle.ticks} ticks${subtick_clock || Number.isInteger(total_duration.ticks) ? "" : ` (${formatRate(total_duration.ticks)} rounded down)`}`;
    const metadata = blueprintMetadata(final_output_item_name, cycle, entity_registry, window_cycle_line, [
        ...sorted_entity_ids.flatMap(entity_id => [entity_id, ...(history.merged_entities.get(entity_id.id) ?? [])]),
        ...fuel_inserter_clocks.map(inserter_clock => inserter_clock.inserter_id),
    ], window_cycle_desc, { fluid, drills: sorted_entity_ids.concat(fuel_inserter_clocks.map(it => it.inserter_id)).some(entity_id => EntityId.isDrill(entity_id)), modulo, drill_reasons: [...drill_reasons] });

    // The clock's network carries the count and every modulo of it, which count from 1 as well; the subtick clock is
    // on a network of its own
    const clock = clockCounter(counted_ticks, metadata.counter, counted_signal, Array.from(modulo_signals.values()));

    // One lock for every clock, under the clock: switched on, it stops them and the filters pass nothing
    const lock = ConstantCombinatorEntity.lock({
        position: Position.fromXY(clock.position.x, 1.5),
        description: [
            "Clock lock: switch on to stop every clock; no inserter or drill is enabled while it is on. Off by default. Switching off starts the clocks again from the beginning, and the first period after may be a tick off",
        ],
    });

    // Every combinator that reads the clock does so through a filter after its network, so the lock reaches them all
    const main_filter = DeciderCombinatorEntity
        .lockFilter(subtick_clock ? [SignalId.clock] : [])
        .setPosition(Position.fromXY(x += 1, 0))
        .setMultiLinePlayerDescription(lockFilterDescription("clock"))
        .build();

    // Where each decider stands. Only where the windows are in groups that take turns does the order change: the deciders of a group
    // stand together, the groups in the order of their turns, a gap between them. The entities, and so the order they are built in
    // (which decides which of two inserters enabled in one tick is updated first), stay in the order of the ids.
    const placed_groups = subtick_clock ? null : placeByTurns(
        sorted_entity_ids.map(entity_id => [entity_id.id, ...(history.merged_entities.get(entity_id.id) ?? []).map(it => it.id)]), turns);
    const x_of = new Map<EntityId, number>();
    const turn_lines = new Map<EntityId, string>();
    if (placed_groups === null) {
        sorted_entity_ids.forEach(entity_id => x_of.set(entity_id, x += 1));
    } else {
        const labelled = placed_groups.filter(group => group.turn !== null).length;
        placed_groups.forEach((group, index) => {
            if (index > 0) {
                x += GROUP_GAP_TILES;
            }
            group.deciders.forEach(decider => x_of.set(sorted_entity_ids[decider], x += 1));
            if (group.turn !== null) {
                const windows = group.deciders.flatMap(decider => wholeRangesInWindowCycle(inventory_transfers.get(sorted_entity_ids[decider])!.map(transfer => transfer.tick_range)));
                const { start, end } = turnTicks(turns[group.turn].start, windows, total_duration.ticks);
                const ticks = end < total_duration.ticks
                    ? [OpenRange.from(start, end)]
                    : [OpenRange.from(start, total_duration.ticks - 1), OpenRange.from(0, end - total_duration.ticks)];
                turn_lines.set(sorted_entity_ids[group.deciders[0]], turnLine(index + 1, labelled, clockValueRanges(ticks), window_cycle.ticks));
            }
        });
    }

    sorted_entity_ids.forEach(entity_id => {
        const transfers = inventory_transfers.get(entity_id)!;
        const split = splits.get(entity_id);
        const { combinator, inserter_ids } = createDeciderCombinatorForTransfers(
            transfers,
            entity_id,
            entity_registry,
            cycle,
            cycles_in_window_cycle,
            window_cycle,
            Position.fromXY(x_of.get(entity_id)!, 0),
            subtick_clock ? ranges => subtickRanges(ranges, subtick_clock) : wholeRangesInWindowCycle,
            split ? { split, signal: modulo_signals.get(split.modulus)! } : undefined,
            inserter_clocks.get(entity_id.id),
            history.merged_entities.get(entity_id.id),
            turn_lines.get(entity_id),
            letters,
        );
        decider_combinator_entities.push(combinator);
        inserters_of.set(combinator, inserter_ids);
    })

    // A decider per fuel clock and window, which the fuel inserters with that window share. It reads the modulo of
    // the one clock when there is one, else a fuel clock of its own on a network of its own.
    const fuel_combinators: DeciderCombinatorEntity[] = [];
    // the combinators the lock reaches: every clock and the filter after it
    const lock_receivers: CircuitEntity[] = [clock, main_filter];
    const fuel_wires: ReturnType<typeof wire.green>[] = [];
    own_groups.forEach(({ modulus, groups }) => {
        const fuel_clock_signal = merged_clock_ticks === null ? undefined : modulo_signals.get(modulus)!;
        const window_deciders: DeciderCombinatorEntity[] = [];
        for (const { inserter_clock, kind, entities } of ownWindowGroups(groups, entity_registry)) {
            const own_windows = inserter_clock.kind === "own-windows";
            const items = new ItemSet(entities.flatMap(it => it.items));
            const window = wholeRanges([...windowsOfClock(inserter_clock)]);
            const ids = entities.map(it => it.id), numbers = ids.map(it => it.number), letter = letters.get(combinatorKey(kind, numbers))?.letter;
            const window_decider = DeciderCombinatorEntity
                .fromRanges(
                    fuel_clock_signal ?? SignalId.clock,
                    clockValueRanges(window),
                    Array.from(items).map(item_name => SignalId.item(item_name)),
                )
                .setPosition(Position.fromXY(x += 1, 0))
                .setMultiLinePlayerDescription(own_windows
                    ? ownWindowsDescriptionLines(ids, entity_registry, items, { ...deciderWindows(window, clockValueRanges),
                        ...(fuel_clock_signal && { repeat: { modulus, signal: fuel_clock_signal } }) }, String(modulus), undefined, letter)
                    : unplannedDescriptionLines(ids, entity_registry, items, inserter_clock, clockValueRanges(window)[0], fuel_clock_signal ?? null, undefined, letter))
                .setTags({ [kind === "drill" ? "drills" : "inserters"]: numbers.slice().sort((a, b) => a - b) })
                .build();
            window_deciders.push(window_decider);
            if (kind === "inserter") inserters_of.set(window_decider, numbers);
        }
        if (fuel_clock_signal) {
            // wired with the other deciders, to the network that carries every modulo of the clock
            // not push(...window_deciders): a big clock has more deciders than a worker's stack takes arguments
            for (const decider of window_deciders) {
                decider_combinator_entities.push(decider);
            }
            return;
        }
        const fuel = groups.some(group => group.inserter_clock.kind === "fuel");
        const fuel_clock = DeciderCombinatorEntity
            .clock(modulus)
            .setPosition(Position.fromXY(x += 1, 0))
            .setDirection(Direction.SOUTH)
            .setMultiLinePlayerDescription([`${PART_OF_THE_CLOCK} ${fuel ? "Fuel clock" : "Clock"}: counts ${CLOCK_FIRST_VALUE}–${modulus}`])
            .build();
        const fuel_filter = DeciderCombinatorEntity
            .lockFilter()
            .setPosition(Position.fromXY(x += 1, 0))
            .setMultiLinePlayerDescription(lockFilterDescription(fuel ? "fuel clock" : "clock"))
            .build();
        fuel_combinators.push(fuel_clock, fuel_filter, ...window_deciders);
        fuel_wires.push(
            wire.green(wire.input(fuel_clock), wire.output(fuel_clock)),
            wire.green(wire.output(fuel_clock), wire.input(fuel_filter)),
            // the window deciders sit before the fuel clock, so the nearest one comes first
            ...wire.greenChain([wire.output(fuel_filter), ...window_deciders.slice().reverse().map(wire.input)]),
        );
        lock_receivers.push(fuel_clock, fuel_filter);
    });

    // all green: clock self loop; with a subtick clock: clock -> multiply, multiply -> modulo;
    // with modulo combinators: clock and every modulo input and output on one network;
    // then the output of the last of them -> the filter, and the filter output chained through every decider input,
    // since deciders must not read the clock itself.
    // all red: the lock into the clock and every filter
    const { input, output } = wire;
    const wires = [wire.green(input(clock), output(clock))];
    let clock_network_output = output(clock);
    if (subtick_clock) {
        const [multiply, modulo] = subtick_combinators;
        wires.push(
            wire.green(output(clock), input(multiply)),
            wire.green(output(multiply), input(modulo)),
        );
        clock_network_output = output(modulo);
    } else if (modulo_combinators.length > 0) {
        wires.push(
            wire.green(input(clock), output(modulo_combinators[0])),
            wire.green(output(clock), input(modulo_combinators[0])),
            ...wire.greenChain(modulo_combinators.map(input)),
            ...wire.greenChain(modulo_combinators.map(output)),
        );
        clock_network_output = output(modulo_combinators[modulo_combinators.length - 1]);
    }
    wires.push(
        wire.green(clock_network_output, input(main_filter)),
        // along the row, so that each wire is as short as the next combinator stands (the groups' blocks are not in the order of the ids)
        ...wire.greenChain([output(main_filter), ...decider_combinator_entities.slice().sort((a, b) => a.position.x - b.position.x).map(input)]),
        ...lockWires(lock, lock_receivers, [clock, ...subtick_combinators, ...modulo_combinators, main_filter, ...decider_combinator_entities, ...fuel_combinators]),
    );

    const entities = [
        clock,
        lock,
        ...subtick_combinators,
        ...modulo_combinators,
        main_filter,
        ...decider_combinator_entities,
        ...fuel_combinators,
    ];
    const blueprint = new BlueprintBuilder()
        .setLabel(metadata.label)
        .setDescription(metadata.description)
        .setEntities(entities)
        .setWires(wires.concat(fuel_wires))
        .build();
    // entities are numbered from 1 in the order they are set
    const inserter_combinators = entities.flatMap((entity, index) => {
        const inserter_ids = inserters_of.get(entity as DeciderCombinatorEntity) ?? [];
        return inserter_ids.length > 0 ? [{ entity_number: index + 1, inserter_ids }] : [];
    });
    return { blueprint, modulo, schedule: { counted_ticks, inserter_combinators } };
}

function blueprintMetadata(item: ItemRef, cycle: OutputCyclePlan, registry: ReadableEntityRegistry,
    window_cycle_line: string, clocked: EntityId[], window_cycle_text: string,
    { fluid = false, drills = false, modulo = false, drill_reasons = [] }: { fluid?: boolean; drills?: boolean; modulo?: boolean; drill_reasons?: string[] } = {}) {
    const icon = fluid ? `[fluid=${item.name}]` : itemIcons([item]);
    const title = FactorioDataService.itemDisplayName(item);
    return {
        label: `${icon} ${title} clock${modulo ? " (modulo clock)" : ""}`,
        description: fitPlayerDescription([targetRateDescription(cycle), window_cycle_line, ...generatorDescriptionLines()]),
        counter: clockDescriptionLines({
            item_name: item,
            fluid,
            items_per_second: cycle.production_rate.exact_setpoint ?? cycle.production_rate.total_production_rate.amount_per_second.toDecimal(),
            copies: cycle.production_rate.copies,
            window_cycle_text,
            drills,
            not_clocked: notClocked(registry, clocked),
            drill_reasons,
        }),
    };
}

/** The display and installation metadata shared by a clock and its stand-alone residue circuit. */
export function witnessBlueprintMetadata(item: ItemRef, cycle: OutputCyclePlan, registry: ReadableEntityRegistry,
    period: number, arm_ids: readonly EntityId[]) {
    return blueprintMetadata(item, cycle, registry, `Period: ${formatRate(period)} ticks`, [...arm_ids], `Period ${period} ticks; counts 1–${period}`);
}
