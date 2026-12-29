import type { Config } from "../../config/schema";
import type Fraction from "../../data-types/fraction";
import type { MachineNode, PlannerFacts } from "../../data-types/planner-facts";
import type { ItemTransfer } from "../sequence/cycle/swing-counts";
import { itemKey, mainResultOf, singleSwingPlanOf, type HandsByItem } from "./build-model";
import { gcd, mod } from "./clock-parts";

/** The counts of hands are products of fractions, so rounding them up allows for this much */
const EPS = 1e-6;
/** What the hands of an item may differ from the balanced ones and still count as equal */
const SAME_HANDS = 1e-9;
/** Chosen: the most crafts of ingredients that count as held in a machine, and the most takes that fill one hand */
const MAX_HELD_CRAFTS = 100;
const MAX_TAKES = 4;
/** The ticks from a take out of a machine until an inserter can start a hand for it: it sees the free machine a tick later, and its window opens a tick after the signal */
const REACTION_TICKS = 2;
/** Chosen: the ticks that a drained machine gets to start on its next hand, and those that stay free before the next take */
const RESTART_TICKS = 4;
const SPARE_TICKS = 2;

/** An ingredient of a machine: what a craft takes, and the amount from which the machine asks for no more */
interface Ingredient {
    readonly per_craft: number;
    readonly limit: number;
}

/** A machine or a container that hands are taken from and brought to */
interface Station {
    readonly key: string;
    readonly is_machine: boolean;
    readonly ticks_per_craft: number;
    /** What a craft gives of the main product on average */
    readonly per_craft: number;
    /** The amount of the main product from which the machine takes no more ingredients */
    readonly blocked_at: number;
    readonly stack: number;
    readonly ingredients: ReadonlyMap<string, Ingredient>;
}

/** The inserters that do the same work between the same two places */
interface HandGroup {
    readonly ids: string[];
    /** The stations, null where a hand comes from or goes to the outside of the build */
    readonly from: string | null;
    readonly to: string | null;
    readonly hand: number;
    readonly rotation_ticks: number;
    readonly swing_ticks: number;
    /** The ticks between the first and the last item that it takes off a belt */
    readonly pickup_ticks: number;
    readonly takes_target: boolean;
    /** The hands of each item in one output cycle */
    readonly hands: Map<string, number>;
}

/** The hands of a build, by the groups that bring them */
export interface HandPlan {
    readonly stations: ReadonlyMap<string, Station>;
    readonly groups: readonly HandGroup[];
    readonly output_cycle: Fraction;
}

/** A hand that a station needs after one of the takes from it */
interface WantedHand {
    readonly take: number;
    readonly item: string;
    readonly ingredient: Ingredient | undefined;
    /** Its place among the hands of its item after the same take, and how many those are */
    readonly rank: number;
    readonly of: number;
    /** The tick after the take on which it starts, and then the tick itself */
    after: number;
    at: number;
}

/** The start of a hand in ticks of the period, which can lie after its end. The item is null for a hand that leaves the build or a loop. */
export interface PlacedHand {
    tick: number;
    readonly item: string | null;
}

/** A tick on which an inserter takes a hand or a part of it, and whether the hand is full then */
export interface HandTake {
    readonly tick: number;
    readonly ends_hand: boolean;
}

/** A take out of a station, with the part of all that is taken before it */
interface Take {
    readonly tick: number;
    readonly share: number;
}

/** A group while its hands are placed */
interface PlacedGroup extends HandGroup {
    /** Its whole hands in the period */
    readonly count: number;
    /** For each hand the ticks of its takes, null while it is not placed */
    picks: number[][] | null;
    /** The start of each hand that it brings to a station, with its item, null where it brings none or a loop was cut at it */
    brought: PlacedHand[] | null;
    /** The starts beside its hands, which drain a machine whose output stopped it */
    drain: number[];
}

interface Period {
    /** The output cycles in it, and its ticks, which can be a fraction */
    readonly output_cycles: number;
    readonly ticks: number;
    readonly stations: readonly Station[];
    readonly groups: readonly PlacedGroup[];
    /** How many takes fill a hand out of each station */
    readonly takes_a_hand: ReadonlyMap<string, number>;
    /** Whether a machine that a part of a hand can stop is drained once in the period */
    readonly with_drain: boolean;
}

function machineStation(node: MachineNode): Station {
    const main = mainResultOf(node), key = itemKey(main.item), blocks = node.output_block.per_result;
    const block = blocks.find(it => itemKey(it.item) === key) ?? blocks[0] ?? { ingredients_blocked_at: Infinity, stack: Infinity };
    const { inputs, ticks_per_craft } = node.production;
    return {
        key: node.key, is_machine: true, ticks_per_craft, per_craft: main.expected_per_craft,
        blocked_at: inputs.length === 0 ? Infinity : block.ingredients_blocked_at, stack: block.stack,
        ingredients: new Map(inputs.map(input => [itemKey(input.item), {
            per_craft: input.per_craft,
            limit: node.input_limits.limits.find(it => it.kind === "ingredient" && itemKey(it.item) === itemKey(input.item))?.limit ?? Infinity,
        }])),
    };
}

function stationsOf(facts: PlannerFacts): Map<string, Station> {
    const stations = new Map<string, Station>();
    for (const node of facts.nodes) {
        if (node.kind === "machine") stations.set(node.key, machineStation(node));
        else if (node.kind === "container" && !node.storage.constant_supply) {
            stations.set(node.key, { key: node.key, is_machine: false, ticks_per_craft: 0, per_craft: 1, blocked_at: Infinity, stack: Infinity, ingredients: new Map() });
        }
    }
    return stations;
}

/** The hands of each transfer of an inserter, scaled so that together they are the balanced hands of their item */
function balancedHands(transfers: readonly ItemTransfer[], balanced: ReadonlyMap<string, number> | undefined): { item: string; hands: number }[] {
    const handsOf = ({ transfer_count }: ItemTransfer) => transfer_count.get_numerator / transfer_count.get_denominator;
    const scaleOf = (key: string) => {
        const wanted = balanced?.get(key);
        if (wanted === undefined) return 1;
        const planned = transfers.filter(it => itemKey(it.item_name) === key).reduce((sum, it) => sum + handsOf(it), 0);
        return Math.abs(wanted - planned) < SAME_HANDS ? 1 : wanted / planned;
    };
    return transfers.map(it => ({ item: itemKey(it.item_name), hands: handsOf(it) * scaleOf(itemKey(it.item_name)) }));
}

/**
 * The hands of a build in groups. Inserters that bring only fuel are left out, and those that pass both sides of the
 * build. `balanced` has the hands that every station gets as much from as is taken out of it (`balance`).
 */
export function handPlanOf(config: Config, facts: PlannerFacts, balanced: HandsByItem): HandPlan {
    const { plan } = singleSwingPlanOf(config);
    const hands_of = new Map<string, { item: string; hands: number }[]>();
    for (const [{ id }, { item_transfers }] of plan.entity_transfer_map) hands_of.set(id, balancedHands(item_transfers, balanced.get(id)));

    const stations = stationsOf(facts);
    const inserters = new Map<string, Omit<HandGroup, "ids" | "hands" | "takes_target"> & { source: string; sink: string; items: string[]; fuel_only: boolean }>();
    for (const edge of facts.edges) {
        if (edge.via !== "inserter") continue;
        const inserter = inserters.get(edge.entity) ?? {
            from: stations.has(edge.from) ? edge.from : null, source: edge.from, to: stations.has(edge.to) ? edge.to : null, sink: edge.to,
            items: [], fuel_only: true, hand: edge.hand.by_item, rotation_ticks: edge.rotation_ticks, swing_ticks: edge.planned.cycle,
            pickup_ticks: edge.from.startsWith("belt") ? Math.max(1, edge.planned.pickup) - 1 : 0,
        };
        inserter.items.push(itemKey(edge.item));
        inserter.fuel_only &&= edge.lands_in === "fuel";
        inserters.set(edge.entity, inserter);
    }

    const target = itemKey(facts.target.item);
    const groups = new Map<string, HandGroup>();
    for (const [id, { source, sink, items, fuel_only, ...inserter }] of inserters) {
        const hands = hands_of.get(id);
        if (hands === undefined || fuel_only || (inserter.from === null && inserter.to === null)) continue;
        const key = JSON.stringify([source, sink, [...items].sort(), inserter.hand, inserter.swing_ticks]);
        const group = groups.get(key) ?? { ...inserter, ids: [], hands: new Map<string, number>(), takes_target: inserter.to === null && items.includes(target) };
        group.ids.push(id);
        for (const it of hands) group.hands.set(it.item, (group.hands.get(it.item) ?? 0) + it.hands);
        groups.set(key, group);
    }
    return { stations, groups: [...groups.values()], output_cycle: plan.total_duration_ticks };
}

const wholeHands = (hands: number, output_cycles: number) => Math.ceil(hands * output_cycles - EPS);

/** For each station the one that stands for all that inserters connect it with */
function connectedStations(stations: readonly Station[], groups: readonly HandGroup[]): (key: string) => string {
    const parent = new Map(stations.map(it => [it.key, it.key]));
    const rootOf = (key: string): string => parent.get(key) === key ? key : rootOf(parent.get(key)!);
    for (const { from, to } of groups) if (from && to) parent.set(rootOf(from), rootOf(to));
    return rootOf;
}

/**
 * In how many takes a hand has to leave a machine. One take is enough where the hand is there before the output stops the
 * ingredients, or where the ingredients of the next hand still come in time after that.
 */
function takesAHand(machine: Station, takers: readonly PlacedGroup[], feeders: readonly PlacedGroup[]): number {
    if (!machine.is_machine || takers.length === 0) return 1;
    const { per_craft, blocked_at, stack, ticks_per_craft, ingredients } = machine;
    const hand = Math.max(...takers.map(it => it.hand)), hands = takers.reduce((sum, it) => sum + it.count, 0);
    const held_crafts = Math.min(MAX_HELD_CRAFTS, ...feeders.flatMap(it => [...it.hands.keys()].flatMap(key => ingredients.get(key) ?? [])
        .map(need => Math.floor((need.limit - 1 + it.hand) / need.per_craft))));
    // a machine whose output stopped its ingredients still crafts what it holds
    const most_held = blocked_at === Infinity ? stack : Math.min(stack, blocked_at - 1 + Math.floor(per_craft * (held_crafts + 1)));
    let takes = 1;
    for (; takes < MAX_TAKES; takes++) {
        const part = hand / takes;
        if (most_held < part) continue;
        if (part + per_craft <= blocked_at) break;
        const until_blocked = ticks_per_craft * Math.ceil((blocked_at - (per_craft - 1)) / per_craft);
        const comes_late = feeders.some(it => {
            const swings = Math.ceil(it.count / (hands * takes) / it.ids.length - EPS);
            return REACTION_TICKS + (swings - 1) * it.swing_ticks + it.pickup_ticks > until_blocked + it.rotation_ticks;
        });
        if (!comes_late) break;
    }
    return takes;
}

function periodOf({ stations: by_key, groups: planned, output_cycle }: HandPlan, output_cycles: number, with_drain: boolean): Period {
    const stations = [...by_key.values()];
    const groups = planned.map((group): PlacedGroup => ({
        ...group, count: [...group.hands.values()].reduce((sum, hands) => sum + wholeHands(hands, output_cycles), 0), picks: null, brought: null, drain: [],
    }));
    const takes_a_hand = new Map(stations.map(({ key }, index) =>
        [key, takesAHand(stations[index], groups.filter(it => it.from === key), groups.filter(it => it.to === key))]));
    return { output_cycles, ticks: output_cycle.get_numerator * output_cycles / output_cycle.get_denominator, stations, groups, takes_a_hand, with_drain };
}

/**
 * The takes of the only taker of a machine, each when the machine has made it: the period is cut into equal parts that begin
 * with the ingredients. Null where the crafts of a part do not fit into it.
 */
function takesAsMade({ output_cycles, ticks, groups, takes_a_hand }: Period, machine: Station, taker: PlacedGroup): number[] | null {
    if (!machine.is_machine) return null;
    const feeders = groups.filter(it => it.to === machine.key), takes_each = takes_a_hand.get(machine.key)!, takes = taker.count * takes_each;
    const parts = feeders.flatMap(it => [...it.hands.values()].map(hands => wholeHands(hands, output_cycles))).reduce((all, count) => gcd(all, count), takes);
    const part_ticks = ticks / parts, takes_a_part = takes / parts;
    const craftTicks = (count: number) => machine.ticks_per_craft * Math.ceil(count * taker.hand / takes_each / machine.per_craft - EPS);
    const lead = REACTION_TICKS + Math.max(0, ...feeders.map(it =>
        (Math.ceil(it.hands.size / it.ids.length) - 1) * it.swing_ticks + it.pickup_ticks + it.rotation_ticks + REACTION_TICKS));
    if (craftTicks(takes_a_part) > part_ticks - 1 - lead) return null;
    return Array.from({ length: takes }, (_, take) => {
        const in_part = take % takes_a_part;
        if (in_part === 0) return take / takes_a_part * part_ticks;
        return Math.floor(take / takes_a_part) * part_ticks + Math.max(in_part * part_ticks / takes_a_part, lead + 1 + craftTicks(in_part));
    });
}

/** Places the hands that leave the build, evenly over the period. Groups that take the target from connected stations take turns. */
function placeOutputs(period: Period): void {
    const { ticks, stations, groups, takes_a_hand } = period;
    const rootOf = connectedStations(stations, groups);
    const outputs = groups.filter(it => it.to === null && it.from !== null);
    for (const group of outputs) {
        const from = group.from!, peers = outputs.filter(it => it.takes_target && rootOf(it.from!) === rootOf(from));
        const takes = takes_a_hand.get(from)!, turn = Math.max(0, peers.indexOf(group));
        const phase = turn * ticks / (group.count * takes * Math.max(1, peers.length));
        const as_made = groups.filter(it => it.from === from).length === 1 ? takesAsMade(period, stations.find(it => it.key === from)!, group) : null;
        group.picks = Array.from({ length: group.count }, (_, hand) => Array.from({ length: takes }, (_, take) =>
            mod(Math.floor(phase + (as_made ? as_made[hand * takes + take] : (hand + take / takes) * ticks / group.count)), ticks)));
    }
}

/** The takes out of a station in the order of their ticks */
function takesOf(takers: readonly PlacedGroup[]): Take[] {
    const takes = takers.flatMap(it => it.picks!.flatMap(ticks => ticks.map(tick => ({ tick, amount: it.hand / ticks.length })))).sort((a, b) => a.tick - b.tick);
    if (takes.length === 0) takes.push({ tick: 0, amount: 1 });
    const total = takes.reduce((sum, it) => sum + it.amount, 0);
    let before = 0;
    return takes.map(({ tick, amount }) => {
        const share = before / total;
        before += amount;
        return { tick, share };
    });
}

/** The hands that a group brings to a station, each after the take that makes room for it */
function wantedHandsOf(group: PlacedGroup, station: Station, takes: readonly Take[], output_cycles: number): WantedHand[] {
    return [...group.hands].flatMap(([item, hands]) => {
        const count = wholeHands(hands, output_cycles);
        const take_of = Array.from({ length: count }, (_, hand) => {
            let take = 0;
            while (take + 1 < takes.length && takes[take + 1].share <= hand / count + EPS) take++;
            return take;
        });
        const seen = new Map<number, number>();
        const ranks = take_of.map(take => {
            const rank = seen.get(take) ?? 0;
            seen.set(take, rank + 1);
            return rank;
        });
        return take_of.map((take, hand) => ({ take, item, ingredient: station.ingredients.get(item), rank: ranks[hand], of: seen.get(take)!, after: 0, at: 0 }));
    });
}

const isLast = ({ rank, of }: WantedHand) => rank === of - 1;

/**
 * The take of a machine after which its taker gets a second start, and by how many ticks later: where a part of a hand can
 * stop the ingredients, that start takes it out before the last ingredients come. Null where none is needed or none fits.
 */
function drainOf(period: Period, machine: Station, takers: readonly PlacedGroup[], takes: readonly Take[], wanted: ReadonlyMap<PlacedGroup, WantedHand[]>,
    closeOf: (take: number, group: PlacedGroup) => number): { take: number; after: number } | null {
    if (!period.with_drain || !machine.is_machine || takers.length === 0 || wanted.size === 0) return null;
    const part = Math.max(...takers.map(it => it.hand)) / period.takes_a_hand.get(machine.key)!, [first] = takers;
    const refill_ticks = REACTION_TICKS + first.rotation_ticks + 1 + RESTART_TICKS + Math.ceil(part / machine.per_craft) * machine.ticks_per_craft;
    if (part - 1 + machine.per_craft < machine.blocked_at || refill_ticks <= period.ticks / takes.length - SPARE_TICKS) return null;

    // after the take that asks for the most kinds of ingredients
    const all = [...wanted.values()].flat();
    const kinds = takes.map((_, take) => new Set(all.filter(it => it.take === take).map(it => it.item)).size);
    const take = kinds.indexOf(Math.max(...kinds));
    if (kinds[take] === 0) return null;
    const before = Math.max(0, ...[...wanted].map(([group, hands]) =>
        Math.ceil(hands.filter(it => it.take === take && !isLast(it)).length / group.ids.length) * group.swing_ticks));
    const after = Math.max(first.swing_ticks, before + REACTION_TICKS);
    return after > closeOf(take, first) ? null : { take, after };
}

/** Places the hands that a group brings to a station. Its inserters take turns, and each needs the ticks of its swing. */
function placeFeeder(period: Period, group: PlacedGroup, takes: readonly Take[], wanted: WantedHand[], station: Station,
    drain: { take: number; after: number } | null, closeOf: (take: number, group: PlacedGroup) => number): void {
    const { ticks, takes_a_hand } = period, { hand, swing_ticks, count } = group, inserters = group.ids.length;
    for (const it of wanted) {
        const { ingredient } = it;
        const pace = ingredient ? hand / ingredient.per_craft * station.ticks_per_craft : ticks / count;
        const over_limit = ingredient ? it.rank * hand - (ingredient.limit - 1) : 0;
        const earliest = over_limit > 0 ? station.ticks_per_craft * Math.ceil(over_limit / ingredient!.per_craft) + REACTION_TICKS : 0;
        if (drain?.take !== it.take) it.after = Math.max(earliest, it.rank * Math.min(pace, Math.max(0, closeOf(it.take, group) - SPARE_TICKS) / it.of));
        else it.after = Math.max(earliest, isLast(it) ? drain.after : it.rank * swing_ticks / inserters);
    }
    for (const [index, { tick }] of takes.entries()) {
        const free = group.ids.map(() => 0);
        wanted.filter(it => it.take === index).sort((a, b) => a.after - b.after).forEach((it, turn) => {
            it.after = Math.max(it.after, free[turn % inserters]);
            free[turn % inserters] = it.after + swing_ticks;
            it.at = tick + REACTION_TICKS + it.after;
        });
    }
    wanted.sort((a, b) => a.at - b.at);
    const free = group.ids.map(() => -Infinity), parts = group.from ? takes_a_hand.get(group.from)! : 1;
    group.brought = wanted.map(({ at, item }, turn) => {
        const tick = Math.floor(Math.max(at, free[turn % inserters]));
        free[turn % inserters] = tick + swing_ticks;
        return { tick, item };
    });
    group.picks = group.brought.map(({ tick }) =>
        Array.from({ length: parts }, (_, part) => mod(tick - Math.round((parts - 1 - part) * ticks / count / parts), ticks)));
}

/** Places the hands that come to a station whose takes are known */
function placeFeeders(period: Period, station: Station): void {
    const { ticks, groups, output_cycles } = period;
    const takers = groups.filter(it => it.from === station.key), takes = takesOf(takers);
    const crafts_until_blocked = Math.max(1, Math.floor((station.blocked_at - station.per_craft) / station.per_craft));
    const open_ticks = station.is_machine ? station.ticks_per_craft * crafts_until_blocked : Infinity;
    /** The ticks after a take in which a group can still start a hand: until the next take, or until the output stops the ingredients */
    const closeOf = (take: number, group: PlacedGroup) => {
        const next = takes[(take + 1) % takes.length].tick + (take + 1 >= takes.length ? ticks : 0);
        return Math.min(next - takes[take].tick, open_ticks) - 1 - group.pickup_ticks;
    };
    const wanted = new Map(groups.filter(it => it.to === station.key && !it.picks).map(it => [it, wantedHandsOf(it, station, takes, output_cycles)]));
    const drain = drainOf(period, station, takers, takes, wanted, closeOf);
    if (drain) {
        const { tick } = takes[drain.take], taker = takers.find(it => it.picks!.some(ticks_of => ticks_of.includes(tick))) ?? takers[0];
        taker.drain.push(...taker.ids.map(() => mod(tick + drain.after, ticks)));
    }
    for (const [group, hands] of wanted) placeFeeder(period, group, takes, hands, station, drain, closeOf);
}

/** Places the hands of all groups, each station after those that take from it. A loop is cut where the fewest takes are unknown. */
function placeAll(period: Period): void {
    const { ticks, groups } = period;
    const unplacedFrom = ({ key }: Station) => groups.filter(it => it.from === key && !it.picks);
    const open = [...period.stations];
    while (open.length > 0) {
        let next = open.find(it => unplacedFrom(it).length === 0);
        if (next === undefined) {
            next = [...open].sort((a, b) => unplacedFrom(a).length - unplacedFrom(b).length)[0];
            for (const group of unplacedFrom(next)) {
                group.picks = Array.from({ length: group.count }, (_, hand) => [mod(Math.floor((hand + 0.5) * ticks / group.count), ticks)]);
            }
        }
        open.splice(open.indexOf(next), 1);
        placeFeeders(period, next);
    }
}

function placedPeriod(plan: HandPlan, output_cycles: number, with_drain: boolean): Period {
    const period = periodOf(plan, output_cycles, with_drain);
    placeOutputs(period);
    placeAll(period);
    return period;
}

/**
 * The ticks on which each inserter starts its hands in a period of so many output cycles. It begins at the hands that leave
 * the build and goes back to those that come in. A hand can have several takes, and `ends_hand` marks the last one. With
 * `with_drain`, a machine that a part of a hand can stop gets one more start of its taker, which begins the hand after it.
 */
export function placeHands(plan: HandPlan, output_cycles: number, with_drain: boolean): Map<string, HandTake[]> {
    const starts = new Map<string, HandTake[]>();
    for (const { ids, picks, drain } of placedPeriod(plan, output_cycles, with_drain).groups) {
        const each = ids.map((): HandTake[] => []);
        picks!.forEach((ticks, hand) => each[hand % ids.length].push(...ticks.map((tick, take) => ({ tick, ends_hand: take === ticks.length - 1 }))));
        drain.forEach((tick, index) => each[index % ids.length].push({ tick, ends_hand: false }));
        ids.forEach((id, index) => starts.set(id, each[index]));
    }
    return starts;
}

/** The same hands without a start to drain a machine, with the item of each hand that is brought to a station */
export function placeHandsByItem(plan: HandPlan, output_cycles: number): Map<string, PlacedHand[]> {
    const hands = new Map<string, PlacedHand[]>();
    for (const { ids, picks, brought } of placedPeriod(plan, output_cycles, false).groups) {
        const each = ids.map((): PlacedHand[] => []);
        if (brought) brought.forEach((hand, index) => each[index % ids.length].push(hand));
        else picks!.forEach((ticks, index) => each[index % ids.length].push(...ticks.map(tick => ({ tick: Math.floor(tick), item: null }))));
        ids.forEach((id, index) => hands.set(id, each[index]));
    }
    return hands;
}
