import { ChestType } from "../../common/entity-types";
import { pushTo } from "../../common/group-by";
import { ItemMap, type ItemRef } from "../../data/item-ref";
import { FactorioBlueprint } from "../../blueprints/blueprint";
import { Config } from "../../config";
import { Chest, Entity, EntityId, handSizeFor, Inserter, type ReadableEntityRegistry } from "../../entities";
import { laneFactsOfConfig } from "../../entities/traits/build-traits";
import { isDeadEnd } from "../../entities/traits/lane-facts";
import { FactorioInserterState } from "../../state/factorio-state-names";
import { StockRecording } from "./machine-stock";
import { beltLinesOf } from "./belt-lines";
import { windowDecidersOf } from "../installation";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { InserterEnds, wakeUpsOfStock } from "./wake-ups";
import { armAwayOf, returnTicksOf, WakeUps, WATCHED_END } from "./wake-ups-types";

/**
 * Per-inserter counters of a clock, reported beside its wake-ups (`as_built.counters`, next to `as_built.wake_ups`).
 *
 * They count, from the same recording and over the same ticks as the wake-ups, what an inserter does and what it costs
 * the game besides being woken: the grabs and swings of its hand, the states it waits in and at which end, the edges of
 * its clock, and the crafts that joined a grab instead of waking it. They decide nothing yet: the ranking of the clocks
 * stays the wake-ups (GOALS.md, goal 2), and no selection, verdict or window reads these figures.
 *
 * Every count is a minute (3600 ticks) over the ticks counted, as `wakeUps` gives its own.
 */

/** What is at one end of an inserter, by the entity it takes from or puts into */
export type EndKind = "belt" | "machine" | "chest";

/** Ticks a minute an enabled inserter waited at one end of it, and what that end is */
export interface WaitAtEnd {
    /** The end it waits at: the source for items, the sink for space */
    end: "source" | "sink";
    /** What is at that end */
    kind: EndKind;
    ticks_per_minute: number;
}

export interface InserterCount {
    inserter_id: string;
    /** What it takes from: the type of its source entity */
    pickup_kind: EndKind;
    /** For a pickup from a belt: whether the lanes of that belt move or have backpressure at the pickup */
    belt_supply?: "moving" | "backed-up";
    /** What it puts into: the type of its sink entity */
    drop_kind: EndKind;

    /** Wake-ups from the list of the machine it puts into, a minute (as `InserterWakeUps.input_wake_ups_per_minute`) */
    input_wake_ups_per_minute: number;
    /** Wake-ups from the list of the machine it takes from, or of the machines placing into its chest, a minute */
    output_wake_ups_per_minute: number;

    /** Ticks a minute the game shows it working (any of its swing) */
    working_ticks_per_minute: number;
    /** Ticks a minute it was enabled and waiting for items ("waiting for source items" or "for more items"), at its source */
    waiting_for_items: WaitAtEnd;
    /** Ticks a minute it was enabled and waiting for space in its destination, at its sink */
    waiting_for_space: WaitAtEnd;

    /**
     * Ticks a minute in which its hand grew. A hand already held at the first counted tick, which the range begins in the
     * middle of, counts as one more where the range ends with an empty hand: a swing the range counts then always has a
     * grab it counts. Where a hand is held at the end too, as over a whole repeat, its own grab stands for that swing's.
     */
    grabs_per_minute: number;
    /**
     * Times a minute its hand fell to empty: one drop that empties the hand is one swing (a part hand dropped, which
     * stays above empty, is not yet the end of one)
     */
    swings_per_minute: number;
    /** Swings a minute that left with fewer items than its hand holds (the largest `handSizeFor` of the items it carries) */
    part_hand_swings_per_minute: number;
    /** Grabs a minute beyond the first of each swing that ended */
    extra_grabs_per_minute: number;

    /** Times a minute its clock switched it on (the game shows it as not disabled after a tick it was) */
    switch_ons_per_minute: number;
    /** Times a minute its clock switched it off */
    switch_offs_per_minute: number;
    /** Of the switch-ons, those that found its arm at rest: hand empty and the arm not away (`armAwayOf`), a minute */
    switch_ons_at_rest_per_minute: number;
    /** Of the switch-ons, those that found its arm still moving (a hand, or the turn back from a drop), a minute */
    switch_ons_moving_per_minute: number;
    /**
     * The inserters wired to the window decider that switches this one, times the copies of the build, each of which has
     * a decider-wired copy of it; 0 for an inserter nothing switches. The widest decider of the inserter where it is
     * wired to more than one. Null until the blueprint of the clock is known (`withNetwork`, filled by the alternative).
     */
    network_width: number | null;

    /**
     * For an inserter that takes from a machine: crafts a minute of that machine that finished in the tick after one
     * that woke this inserter, while it was still at its pickup, so that they joined the grab it was making and did not
     * wake it again. Counted at each tick t of a wake-up on its source list when the machine's `products_finished` rose
     * at t + 1, the state shown after t was not a waiting one (it was then on no list at t + 1, so no wake-up was counted
     * there) and its phase after t was still the pickup (`InserterHandSeries.at_pickup`: it has grabbed in t and begins
     * the swing in t + 1; the simulator does not take the craft of t + 1 into that hand, the game's count of alarms
     * counts it). Those crafts are what a count of every alarm has more than the wake-ups here. Absent for any other
     * pickup; 0 where the stock has no `at_pickup` series.
     */
    merged_crafts_per_minute?: number;
}

export interface InserterCounters {
    /** Ticks the counts cover (as `WakeUps.ticks`) */
    ticks: number;
    /** Inserters with a window: disabled in at least one counted tick */
    wired_inserters: number;
    /** Inserters never disabled: no decider switches them */
    unwired_inserters: number;
    /** Copies of the build the clock is made for (`setpoint.copies`) */
    copies: number;
    /** Window deciders of the clock's blueprint (`windowDeciderCount`); null until the blueprint is known (`withNetwork`) */
    deciders: number | null;
    inserters: InserterCount[];
}

/*
 * Left out: `stacks_ahead` of an inserter that takes from a belt (the stacks on the belt before its pickup). The stock
 * of a run records no per-tick series of a belt, and none is recorded for this: the figure would need the lanes of
 * every belt a tick for the length of a long run.
 */

const TICKS_PER_MINUTE = 3600;

/** What the counters tell apart of a state: switched off, working, waiting for space, waiting for items, any other */
const KIND_OFF = 0;
const KIND_WORKING = 1;
const KIND_SPACE = 2;
const KIND_ITEMS = 3;
const KIND_OTHER = 4;

function stateKindOf(state: string): number {
    return state === FactorioInserterState.DISABLED_BY_CONTROL_BEHAVIOR ? KIND_OFF
        : state === FactorioInserterState.WORKING ? KIND_WORKING
        : WATCHED_END[state] === "sink" ? KIND_SPACE
        : WATCHED_END[state] === "source" ? KIND_ITEMS : KIND_OTHER;
}

/** What an entity type is at the end of an inserter */
function endKindOf(entity_id: EntityId): EndKind {
    return EntityId.isBelt(entity_id) ? "belt" : EntityId.isChest(entity_id) ? "chest" : "machine";
}

/** The inserters of a config: the machines at their ends (as the stock of a run names them) and what else the counters need of them */
export interface CountedInserter extends InserterEnds {
    pickup_kind: EndKind;
    drop_kind: EndKind;
    /** Items in a full hand: the largest of the items it carries */
    hand_size: number;
    /** The most its hand holds of an item, as `handSizeOf` gives it: the size of the items named, else the stack size */
    hand_sizes: ItemMap<number>;
    stack_size: number;
    /** For a pickup from a belt: whether every lane of that belt ends in a dead end, so the pickup has backpressure; absent for any other pickup */
    pickup_has_backpressure?: boolean;
}

/**
 * Whether each take and each drop at a container wakes all that wait there, for items and for room: at a car and a tank. At
 * a chest and a cargo wagon a take wakes those that wait for room and a drop those that wait for items
 * (tests/game/mechanics/waiting-inserters/README.md). A rocket silo is taken to do the same
 */
function wakesAllThatWait(chest: Chest): boolean {
    return chest.chest_type === ChestType.CAR || chest.chest_type === ChestType.TANK;
}

/** The containers at the ends of an inserter, where they can run empty or full (any but an infinity chest), and whether each take and each drop there wakes all that wait */
export function containersAtEnds(registry: Pick<ReadableEntityRegistry, "getEntityById">, inserter: Inserter):
    Pick<InserterEnds, "source_container_id" | "sink_container_id" | "source_container_wakes_all" | "sink_container_wakes_all"> {
    const containerAt = (entity_id: EntityId): Chest | null => {
        const end = registry.getEntityById(entity_id);
        return end !== null && Entity.isChest(end) && !Chest.isInfinityChest(end) ? end : null;
    };
    const source = containerAt(inserter.source.entity_id), sink = containerAt(inserter.sink.entity_id);
    return {
        ...(source !== null && { source_container_id: source.entity_id.id, ...(wakesAllThatWait(source) && { source_container_wakes_all: true }) }),
        ...(sink !== null && { sink_container_id: sink.entity_id.id, ...(wakesAllThatWait(sink) && { sink_container_wakes_all: true }) }),
    };
}

/** The machines at the ends of every inserter of the config, and what is at each of their ends */
export function countedInserters(config: Config): CountedInserter[] {
    const machineId = (entity_id: EntityId) => EntityId.isMachine(entity_id) ? entity_id.id : null;
    const registry = createEntityRegistryFromConfig(config);
    // a chest that machines place their results into is watched through every one of them
    const placers = new Map<string, string[]>();
    for (const machine of registry.getAll().filter(Entity.isMachine)) {
        if (machine.result_target !== undefined) pushTo(placers, machine.result_target.id, machine.entity_id.id);
    }
    // a hand of the largest size of the items it carries: the stock does not record which item is in the hand
    const belt_lines = beltLinesOf(registry);
    const lane_facts = laneFactsOfConfig(config);
    const handSize = (inserter: Inserter) => inserter.filtered_items.size === 0 ? inserter.metadata.stack_size
        : Math.max(...Array.from(inserter.filtered_items, item_name => handSizeFor(inserter, item_name)));
    return registry.getAll().filter(Entity.isInserter).map(inserter => ({
        inserter_id: inserter.entity_id.id,
        source_machine_id: machineId(inserter.source.entity_id),
        sink_machine_id: machineId(inserter.sink.entity_id),
        ...(placers.has(inserter.source.entity_id.id) && { source_placer_ids: placers.get(inserter.source.entity_id.id)! }),
        ...(EntityId.isChest(inserter.sink.entity_id) && placers.has(inserter.sink.entity_id.id) && { sink_placer_ids: placers.get(inserter.sink.entity_id.id)! }),
        ...containersAtEnds(registry, inserter),
        return_ticks: returnTicksOf(inserter.animation.rotation.ticks),
        handSizeOf: (item_name: ItemRef) => handSizeFor(inserter, item_name),
        ...(belt_lines.has(inserter.entity_id.id) && { belt_lines: belt_lines.get(inserter.entity_id.id)! }),
        pickup_kind: endKindOf(inserter.source.entity_id),
        ...(EntityId.isBelt(inserter.source.entity_id) && { pickup_has_backpressure:
            lane_facts.lanesOf(inserter.source.entity_id.number).every(isDeadEnd) }),
        drop_kind: endKindOf(inserter.sink.entity_id),
        hand_size: handSize(inserter),
        hand_sizes: inserter.hand_sizes ?? new ItemMap(),
        stack_size: inserter.metadata.stack_size,
    }));
}

/** The machines at the ends of every inserter of the config (the wake-ups read these) */
export function inserterEnds(config: Config): InserterEnds[] {
    return countedInserters(config).map(({ pickup_kind, drop_kind, hand_size, hand_sizes, stack_size, pickup_has_backpressure, ...ends }) => ends);
}

/** The wake-ups and counters of a simulated run over [from_tick, to_tick), with stock before and after for context. */
export function wakeUpsAndCountersOfStock(stock: StockRecording, config: Config, from_tick: number, to_tick = stock.ticks): { wake_ups: WakeUps; counters: InserterCounters } {
    return countersOfStock(stock, countedInserters(config), from_tick, { copies: config.setpoint.copies ?? 1 }, to_tick);
}

/** What the hand and the clock of an inserter do over the ticks counted (`InserterCount` has them a minute) */
export interface InserterTally {
    inserter_id: string;
    working: number;
    waiting_for_items: number;
    waiting_for_space: number;
    part_hand_wait_ticks?: number;
    disabled: number;
    grabs: number;
    swings: number;
    part_hand_swings: number;
    extra_grabs: number;
    switch_ons: number;
    switch_offs: number;
    ons_at_rest: number;
    /** Crafts that joined a grab (`merged_crafts_per_minute`) */
    merged: number;
}

/** `wakeUpsAndCountersOfStock` for inserters already read from the config */
export function countersOfStock(stock: StockRecording, counted: readonly CountedInserter[], from_tick: number,
    build: { copies: number }, through_tick = stock.ticks): { wake_ups: WakeUps; counters: InserterCounters } {
    const recorded = new Map(stock.inserters.map(series => [series.inserter_id, series]));
    const machines = new Map(stock.machines.map(machine => [machine.machine_id, machine]));
    const by_id = new Map(counted.map(inserter => [inserter.inserter_id, inserter]));
    const merged = new Map<string, number>();
    const first = Math.max(1, from_tick);
    const to_tick = Math.min(through_tick, stock.ticks);
    const wake_ups = wakeUpsOfStock({ ...stock, ticks: to_tick }, counted, from_tick, (inserter_id, tick, end) => {
        if (end !== "source") {
            return;
        }
        const source = machines.get(by_id.get(inserter_id)?.source_machine_id ?? "");
        const series = recorded.get(inserter_id);
        if (source === undefined || series === undefined || tick + 1 >= stock.ticks) {
            return;
        }
        // a craft at t + 1 right after the wake-up at t, while the inserter is at its pickup: it was on no list after t
        // (a hand that waits for more items is on one) and its phase after t is still the pickup
        if (source.products_finished[tick + 1] > source.products_finished[tick]
            && WATCHED_END[series.factorio_state[tick]] === undefined
            && series.factorio_state[tick] !== FactorioInserterState.DISABLED_BY_CONTROL_BEHAVIOR
            && series.at_pickup?.[tick] === true) {
            merged.set(inserter_id, (merged.get(inserter_id) ?? 0) + 1);
        }
    });
    const tallies = counted.flatMap((inserter): InserterTally[] => {
        const series = recorded.get(inserter.inserter_id);
        if (series === undefined) {
            return [];
        }
        const { factorio_state: states, held } = series;
        const armAway = armAwayOf(held, inserter.return_ticks);
        let working = 0;
        let waiting_for_items = 0;
        let waiting_for_space = 0;
        let part_hand_wait_ticks = 0;
        let disabled = 0;
        let switch_ons = 0;
        let switch_offs = 0;
        let ons_at_rest = 0;
        // a hand held at the first counted tick was grabbed before the range: it is counted as a grab, the swing it ends being
        // counted, unless the range ends with a hand whose swing is not counted (over a repeat that is the same hand)
        let grabs = (held[first - 1] ?? 0) > 0 && !((held[to_tick - 1] ?? 0) > 0) ? 1 : 0;
        let swings = 0;
        let part_hand_swings = 0;
        let extra_grabs = 0;
        // the hand of the swing under way: the most it held, and the grabs that filled it
        let peak = held[first - 1] ?? 0;
        let swing_grabs = peak > 0 ? 1 : 0;
        // a state is looked up once a run of the same text (a stock holds runs of one text: a dozen ticks on the average)
        let run_state = states[first - 1];
        let run_kind = stateKindOf(run_state);
        for (let tick = first; tick < to_tick; tick++) {
            const before_kind = run_kind;
            const state = states[tick];
            if (state !== run_state) {
                run_state = state;
                run_kind = stateKindOf(state);
            }
            const kind = run_kind;
            if (kind === KIND_OFF) {
                disabled++;
                if (before_kind !== KIND_OFF) {
                    switch_offs++;
                }
            } else {
                if (before_kind === KIND_OFF) {
                    switch_ons++;
                    // it finds the arm as the tick before left it
                    if (held[tick - 1] === 0 && !armAway(tick - 1)) {
                        ons_at_rest++;
                    }
                }
                if (kind === KIND_WORKING) {
                    working++;
                } else if (kind === KIND_SPACE) {
                    waiting_for_space++;
                } else if (kind === KIND_ITEMS) {
                    waiting_for_items++;
                    if (held[tick] > 0) {
                        part_hand_wait_ticks++;
                    }
                }
            }
            if (held[tick] > held[tick - 1]) {
                grabs++;
                swing_grabs++;
                peak = Math.max(peak, held[tick]);
            } else if (held[tick] === 0 && held[tick - 1] > 0) {
                swings++;
                if (peak < inserter.hand_size) {
                    part_hand_swings++;
                }
                extra_grabs += Math.max(0, swing_grabs - 1);
                peak = 0;
                swing_grabs = 0;
            }
        }
        return [{ inserter_id: inserter.inserter_id, working, waiting_for_items, waiting_for_space, part_hand_wait_ticks, disabled, grabs, swings, part_hand_swings, extra_grabs,
            switch_ons, switch_offs, ons_at_rest, merged: merged.get(inserter.inserter_id) ?? 0 }];
    });
    return { wake_ups, counters: countersOfTallies(counted, tallies, wake_ups, build.copies) };
}

// Keep Prism-only part-hand wait counts off plain InserterCount objects so verification signatures and worker views stay unchanged.
const part_hand_wait_ticks_by_counters = new WeakMap<InserterCounters, ReadonlyMap<string, number>>();

export function rememberPartHandWaitTicks(counters: InserterCounters, by_inserter: ReadonlyMap<string, number>): void {
    part_hand_wait_ticks_by_counters.set(counters, by_inserter);
}

export function partHandWaitTicksOf(counters: InserterCounters): ReadonlyMap<string, number> | undefined {
    return part_hand_wait_ticks_by_counters.get(counters);
}

/** The counters a minute of inserters counted with their wake-ups */
export function countersOfTallies(counted: readonly CountedInserter[], tallies: readonly InserterTally[], wake_ups: WakeUps, copies: number): InserterCounters {
    const woken = new Map(wake_ups.inserters.map(it => [it.inserter_id, it]));
    const tallied = new Map(tallies.map(it => [it.inserter_id, it]));
    const ticks = wake_ups.ticks;
    const perMinute = (count: number) => ticks === 0 ? 0 : count * TICKS_PER_MINUTE / ticks;
    const part_hand_waits = new Map<string, number>();
    const inserters: InserterCount[] = counted.flatMap(inserter => {
        const tally = tallied.get(inserter.inserter_id);
        const wakes = woken.get(inserter.inserter_id);
        if (tally === undefined || wakes === undefined) {
            return [];
        }
        part_hand_waits.set(
            inserter.inserter_id,
            tally.part_hand_wait_ticks === undefined ? Number.NaN : perMinute(tally.part_hand_wait_ticks),
        );
        return [{
            inserter_id: inserter.inserter_id,
            pickup_kind: inserter.pickup_kind,
            ...(inserter.pickup_kind === "belt" && { belt_supply: inserter.pickup_has_backpressure === true ? "backed-up" as const : "moving" as const }),
            drop_kind: inserter.drop_kind,
            input_wake_ups_per_minute: wakes.input_wake_ups_per_minute,
            output_wake_ups_per_minute: wakes.output_wake_ups_per_minute,
            working_ticks_per_minute: perMinute(tally.working),
            waiting_for_items: { end: "source" as const, kind: inserter.pickup_kind, ticks_per_minute: perMinute(tally.waiting_for_items) },
            waiting_for_space: { end: "sink" as const, kind: inserter.drop_kind, ticks_per_minute: perMinute(tally.waiting_for_space) },
            grabs_per_minute: perMinute(tally.grabs),
            swings_per_minute: perMinute(tally.swings),
            part_hand_swings_per_minute: perMinute(tally.part_hand_swings),
            extra_grabs_per_minute: perMinute(tally.extra_grabs),
            switch_ons_per_minute: perMinute(tally.switch_ons),
            switch_offs_per_minute: perMinute(tally.switch_offs),
            switch_ons_at_rest_per_minute: perMinute(tally.ons_at_rest),
            switch_ons_moving_per_minute: perMinute(tally.switch_ons - tally.ons_at_rest),
            network_width: tally.disabled > 0 ? null : 0,
            ...(inserter.pickup_kind === "machine" && { merged_crafts_per_minute: perMinute(tally.merged) }),
        }];
    });
    const wired = inserters.filter(it => it.network_width === null).length;
    const result: InserterCounters = { ticks, wired_inserters: wired, unwired_inserters: inserters.length - wired, copies, deciders: null, inserters };
    rememberPartHandWaitTicks(result, part_hand_waits);
    return result;
}

/**
 * Populate `part_hand_wait_ticks` on tallies returned without it (such as core wake-count tallies),
 * reading `held` and `factorio_state` only for inserters that actually waited for items in the span.
 */
export function withPartHandWaitTicks<T extends InserterTally>(
    tallies: readonly T[],
    stock: StockRecording,
    from_tick: number,
    to_tick: number,
): T[] {
    if (!tallies.some(tally => tally.waiting_for_items > 0 && tally.part_hand_wait_ticks === undefined)) {
        return tallies.map(tally => tally.part_hand_wait_ticks === undefined ? { ...tally, part_hand_wait_ticks: 0 } : tally);
    }
    const recorded = new Map(stock.inserters.map(series => [series.inserter_id, series]));
    const first = Math.max(1, from_tick);
    const end = Math.min(to_tick, stock.ticks);
    return tallies.map(tally => {
        if (tally.part_hand_wait_ticks !== undefined) return tally;
        if (tally.waiting_for_items === 0) return { ...tally, part_hand_wait_ticks: 0 };
        const series = recorded.get(tally.inserter_id);
        if (series === undefined) return tally;
        const { held, factorio_state: states } = series;
        let part_hand_wait_ticks = 0;
        for (let tick = first; tick < end; tick++) {
            if (held[tick] > 0 && WATCHED_END[states[tick]] === "source") {
                part_hand_wait_ticks++;
            }
        }
        return { ...tally, part_hand_wait_ticks };
    });
}

/**
 * The counters with the network of the window deciders filled in from the blueprint of the clock: each decider the
 * generator makes names the inserters it switches in its tags (`clock_generator.inserters`, ids of the config), and the
 * width of an inserter is the number of inserters its decider switches, times the copies (every copy of the build is
 * wired to its own decider). `deciders` is the count of the alternative (`windowDeciderCount`). Another counters object, the
 * one given is left as it is.
 */
export function withNetwork(counters: InserterCounters, blueprint: FactorioBlueprint, deciders: number): InserterCounters {
    const widest = new Map<string, number>();
    for (const named of windowDecidersOf(blueprint)) {
        for (const number of named.inserters ?? []) {
            const id = EntityId.forInserter(number).id;
            widest.set(id, Math.max(widest.get(id) ?? 0, named.inserters!.length));
        }
    }
    const filled: InserterCounters = {
        ...counters,
        deciders,
        inserters: counters.inserters.map(it => it.network_width === null ? { ...it, network_width: (widest.get(it.inserter_id) ?? 0) * counters.copies } : it),
    };
    const waits = partHandWaitTicksOf(counters);
    if (waits !== undefined) rememberPartHandWaitTicks(filled, waits);
    return filled;
}
