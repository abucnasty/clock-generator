import type { RecipeRef } from "../data/item-ref";
import { isItemRef, ItemSet, itemRef, sameItem } from "../data/item-ref";
import { type ItemRef } from "../data/item-ref";
import { isBendPickup, pickupLayoutProblem, type PickupLaneLine } from "../common/belt-pickup-layout";
import {
    assertSupportedInserterKind, BELT_PICKUP_BELTS, BELT_PICKUP_NOT_ADMITTED, BELT_PICKUP_PLACES,
    beltPickupCalibrationOf, beltPickupHandsOfKind, beltPickupKeyAdmitted, beltPickupKeyRecorded, beltPickupPlaceOf, beltPickupRecordedHands, beltPickupRecordedKeys, configuredHandSize, runsWithoutBendLimits,
    type BeltPickupKey, type BeltPickupPlace, type BeltPickupSupply,
} from "../entities/inserter/metadata/inserter-spec";
import { DEFAULT_INSERTER_QUALITY, InserterType } from "../entities/inserter/metadata/inserter-type";
import { BeltPickupSinkError, BeltPickupSinkInserter, itemsFixKeepsFilters } from "./errors";
import { FactorioDataService } from "../data/factorio-data-service";
import { chestAcceptsItem, recipeForItemTransfers } from "./output-transfer";
import { filtersExclude } from "./inserter-filters";
import { isUsedUp, targetDependsOn } from "./used-up";
import { beltPickupItemsOf, filterRowsOf, infinityBeltVerdict, isBeltBuffer, isBeltChestOfNoItem, namedRows } from "./belt-buffer";
import type { BeltConfig, ChestConfig, Config } from "./schema";
import type { MachineConfiguration, MiningDrillConfig } from "./schema-entities";
import { itemsPutInto } from "../entities/chest/items-put-into";
import { RocketSiloChest } from "../entities/chest/rocket-silo-chest";
import { machineFuelOf } from "./supplied-fuel";
import { frontEndHandProblem, frontEndPickupProblem, isMirroredPickup, PickupSource, pickupOutOfScopeProblem, pickupProblemOf } from "./pickup-capture";

/** What the scope checks read of an inserter of a config or a capture */
interface ScopedInserter {
    id?: number;
    source: PickupSource;
    sink: { type: string; id: number };
    prototype?: string;
    quality?: string;
    stack_size?: number;
    filters?: readonly ItemRef[];
    filter_mode?: string;
}

/** What the lookup of a belt pickup reads of the build: the belt with its lanes, and the sinks that say which items the inserter carries */
export interface BeltPickupCellConfig {
    belts?: readonly (Pick<BeltConfig, "id" | "lanes"> & { type?: string })[];
    machines?: readonly { id: number; recipe?: RecipeRef; prototype?: string; fuel?: unknown }[];
    chests?: readonly ChestConfig[];
}

/** A belt pickup as the lookup judges it: the inserter, its belt, and the items it carries off it */
export interface BeltPickupFacts {
    prototype: string;
    quality: string;
    /** The hand the config gives the inserter, before an item's stack size cuts it */
    hand: number;
    /** The belt's prototype, null when the build does not say */
    belt: string | null;
    /** The pickup layout; a pickup that states none is beside a straight belt */
    layout: string;
    near_lane: number | undefined;
    pickup_lane_lines?: readonly PickupLaneLine[];
    /** Whether the import recorded the inserter as mirrored */
    mirrored?: boolean;
    /** The lanes of the belt in the config's order, each with the end it states (null for none, or an unknown one) */
    lanes: readonly { item: ItemRef | null; stack: number; end: "dead_end" | "infinite" | "unknown" | null }[];
    /** The items the inserter carries */
    items: readonly ItemRef[];
}

/** Why a belt pickup is refused: the part of the combination that the game recordings do not hold, or do not match */
export type BeltPickupRefusal = "kind" | "layout" | "belt tier" | "unknown" | "mixed lanes" | "hand" | "not matched" | "not recorded";

/**
 * What the simulator does with a belt pickup.
 *  - `legacy`: the legendary stack inserter, in every layout, lane use, filter state and hand it ran before the other
 *    inserters were recorded. Decided first; nothing below applies to it.
 *  - `admitted`: the game recordings hold this pickup and the simulator matches them.
 *  - `hand not recorded`: the hand is none of the recorded ones, and the same pickup is admitted at a recorded hand: it
 *    runs with the "not tested" warning.
 *  - `refused`: any other, with the text.
 */
export type BeltPickupCell =
    | { outcome: "legacy" }
    | { outcome: "admitted"; keys: BeltPickupKey[] }
    | { outcome: "hand not recorded"; item: ItemRef; hand: number; recorded_hands: readonly number[] }
    | { outcome: "refused"; reason: BeltPickupRefusal; problem: string };

/** The hand an inserter takes an item with: its own, cut to what the item stacks to (effectiveHandSize, inserter.ts, with no belt lane) */
function pickupHandOf(hand: number, item: ItemRef): number {
    try {
        return Math.min(hand, FactorioDataService.findItemOrThrow(item).stack_size);
    } catch {
        return hand;
    }
}

/** A name with its article: "an epic", "a turbo-transport-belt" */
const withArticle = (name: string): string => `${/^[aeiou]/.test(name) ? "an" : "a"} ${name}`;

const QUALITY_ORDER = ["normal", "uncommon", "rare", "epic", "legendary"];

/**
 * The admitted pickup nearest to one that is refused: the same kind, layout, lane use and supply, with as few of hand,
 * belt stack, quality and belt changed as can be (in that order of preference), and the nearest value of each.
 */
function nearestAdmitted(wanted: readonly BeltPickupKey[], not_admitted: readonly string[], places: readonly BeltPickupPlace[]): BeltPickupKey | null {
    const first = wanted[0];
    const steps = (key: BeltPickupKey) => [
        Math.abs(key.hand - first.hand), Math.abs(key.stack - first.stack),
        Math.abs(QUALITY_ORDER.indexOf(key.quality) - QUALITY_ORDER.indexOf(first.quality)),
        Math.abs(BELT_PICKUP_BELTS.indexOf(key.belt) - BELT_PICKUP_BELTS.indexOf(first.belt)),
    ];
    let best: { key: BeltPickupKey; cost: number[] } | null = null;
    for (const key of beltPickupRecordedKeys(places)) {
        if (key.kind !== first.kind || key.layout !== first.layout || key.lanes !== first.lanes || key.supply !== first.supply) continue;
        if (!wanted.every(it => beltPickupKeyAdmitted({ ...key, supply: it.supply }, not_admitted, places))) continue;
        const by_field = steps(key);
        // fewest fields changed, then the cheapest fields (the hand before the belt stack, the quality, the belt), then the smallest steps
        const cost = [by_field.filter(step => step > 0).length, ...by_field.map(step => Number(step > 0)).reverse(), ...by_field];
        const differs = best === null ? -1 : cost.findIndex((value, k) => value !== best!.cost[k]);
        if (best === null || (differs >= 0 && cost[differs] < best.cost[differs])) best = { key, cost };
    }
    return best?.key ?? null;
}

const LEGENDARY_STACK_INSERTER_ADVICE = "take from this belt with a legendary stack inserter";

type FactLane = BeltPickupFacts["lanes"][number];

/** The lanes with an item that the inserter takes */
const carriedLanes = (facts: BeltPickupFacts): FactLane[] => facts.lanes.filter(lane => lane.item !== null && facts.items.some(entry => sameItem(entry, lane.item)));

/**
 * On which lanes the item lies, or that each lane has an item of its own, as the recordings name it. At a bend the near
 * lane is physical line 1, and the far lane line 2.
 */
function laneUseOf(facts: BeltPickupFacts, carried: readonly FactLane[]): BeltPickupKey["lanes"] {
    if (carried.length === 2) return sameItem(carried[0].item, carried[1].item) ? "both" : "two-items";
    const lane = facts.lanes.indexOf(carried[0]);
    const near = isBendPickup(facts.layout) ? facts.pickup_lane_lines?.[lane] === 1 : lane === (facts.near_lane ?? 1) - 1;
    return near ? "near" : "far";
}

/**
 * The supplies the lanes may have: a lane that states no end, or an unknown one, may be moving or backed up. In front of
 * an underground belt's exit the belt ends, so a lane that states no end is backed up there.
 */
const suppliesOf = ({ layout }: BeltPickupFacts, carried: readonly FactLane[]): BeltPickupSupply[] =>
    [...new Set(carried.flatMap((lane): BeltPickupSupply[] => lane.end === "dead_end" || (lane.end === null && layout === "front-exit") ? ["backed"]
        : lane.end === "infinite" ? ["moving"] : ["moving", "backed"]))];

/**
 * Whether the two lanes are built with different ends. A lane that states no end is built as a dead end, and an end
 * stated as unknown as an infinite one, which is known to be the same only beside another unknown end.
 */
const laneEndsDiffer = (carried: readonly FactLane[]): boolean => (["infinite", "unknown"] as const)
    .some(end => carried.some(lane => lane.end === end) && carried.some(lane => lane.end !== end));

/** The hands an inserter takes with: its own, and its own cut to what each item it carries stacks to */
const handsOf = (facts: BeltPickupFacts, carried: readonly FactLane[]): number[] =>
    [facts.hand, ...carried.flatMap(lane => lane.item === null ? [] : [pickupHandOf(facts.hand, lane.item)])];

/** The refusal of a bend for a hand that was not recorded there. The core says the same (bend_hand_refusal) */
const bendHandProblem = (hand: number): string => `This bend pickup requires a hand of ${hand}.`;

/**
 * What a bend needs of an inserter: a turbo belt with stacks of 4, the hand of all the research, and lanes that are
 * alike; null when the pickup is within these limits. One pickup needs the turbo belt only (runsWithoutBendLimits). An
 * item that stacks to less than the hand cuts it, but the legendary stack inserter is judged by its own hand, as before
 * the others were recorded. The core decides the same (bend_refusal).
 */
function bendProblem(facts: BeltPickupFacts, carried: readonly FactLane[], places: readonly BeltPickupPlace[]): string | null {
    const hands = beltPickupCalibrationOf(facts) !== null ? [facts.hand] : handsOf(facts, carried);
    const full_hand = beltPickupHandsOfKind(facts.prototype, places).at(-1);
    if (facts.belt !== "turbo-transport-belt") return "This bend pickup requires a turbo belt.";
    if (runsWithoutBendLimits(facts)) return null;
    if (full_hand !== undefined && hands.some(hand => hand !== full_hand)) return bendHandProblem(full_hand);
    if (carried.some(lane => lane.stack !== 4)) return "This bend pickup requires belt stacks of four.";
    if (facts.layout.endsWith("-terminal") && carried.some(lane => lane.end !== "dead_end")) return "A terminal bend needs a dead end on each pickup lane.";
    if (carried.length === 2 && (!sameItem(carried[0].item, carried[1].item) || carried[0].end !== carried[1].end)) {
        return "Both bend lanes must carry the same item with matching lane ends.";
    }
    return null;
}

/**
 * The lookup of a belt pickup: what the simulator does with it (BeltPickupCell). The core's build decides the same
 * from the same table (build/belt_pickup_keys.rs). `not_admitted` is the list of the recorded pickups that differ from
 * the game, and `places` holds what was recorded; a test gives its own.
 *
 * An inserter that carries nothing off the belt never picks up: it is admitted with no key. A lane that states no end
 * (or an unknown one) may be moving or backed up, so the pickup must be admitted with both supplies; in front of an
 * underground belt's exit one that states no end is backed up. A lane with a
 * consumption that states no end has an infinite end. An end stated as unknown runs only beside another unknown end.
 * Two lanes of which
 * one has an infinite end and the other has not (a dead end, or no stated end, which is built as a dead end) were not
 * recorded: refused. Of two items, one on each lane, each must be admitted with its own hand, and both hands must be
 * recorded ones. A bend has limits of its own (bendProblem). At the end of a straight belt every inserter needs the hand
 * of all the research for each item; the belt, its stacks and its lane ends are checked before (frontEndPickupProblem).
 */
export function cellOfFacts(facts: BeltPickupFacts, not_admitted: readonly string[] = BELT_PICKUP_NOT_ADMITTED, places: readonly BeltPickupPlace[] = BELT_PICKUP_PLACES): BeltPickupCell {
    if (isBendPickup(facts.layout)) {
        const problem = bendProblem(facts, carriedLanes(facts), places);
        if (problem !== null) return { outcome: "refused", reason: "not recorded", problem };
        if (beltPickupCalibrationOf(facts) !== null) return { outcome: "admitted", keys: [] };
    }
    if (beltPickupCalibrationOf(facts) !== null) return { outcome: "legacy" };
    if (facts.layout === "front-straight-end") {
        const full_hand = beltPickupHandsOfKind(facts.prototype, places).at(-1);
        if (full_hand !== undefined && handsOf(facts, carriedLanes(facts)).some(hand => hand !== full_hand)) {
            return { outcome: "refused", reason: "hand", problem: frontEndHandProblem(full_hand) };
        }
    }
    const kind = `${facts.quality} ${facts.prototype}`;
    const carried = carriedLanes(facts);
    const items = [...new ItemSet(carried.flatMap(lane => lane.item === null ? [] : [lane.item]))];
    const stacks = [...new Set(carried.map(lane => lane.stack))].sort((a, b) => a - b);
    const hands = items.length === 0 ? [facts.hand] : [...new Set(items.map(item => pickupHandOf(facts.hand, item)))];
    const pickup = (of_hand: number) => `picking up from a belt with ${withArticle(kind)} (hand ${of_hand}, belt stack ${stacks.join(" and ") || "none"}, `
        + `${facts.belt ?? "a belt of no stated prototype"})`;
    const refused = (reason: BeltPickupRefusal, why: string, advice: string = LEGENDARY_STACK_INSERTER_ADVICE, of_hand: number = hands[0]): BeltPickupCell => ({
        outcome: "refused", reason, problem: `${pickup(of_hand)} is not supported yet: ${why}. ${advice}`,
    });
    const notRecorded = (what: string) => `this combination is not in the game recordings (${what})`;
    const hands_of_kind = beltPickupHandsOfKind(facts.prototype, places);
    if (hands_of_kind.length === 0) return refused("kind", notRecorded(`no ${facts.prototype}`));
    const no_layout = notRecorded(`no pickup layout "${facts.layout}" for this inserter`);
    if (!places.some(place => place.layout === facts.layout)) return refused("layout", no_layout);
    if (facts.belt === null) return refused("unknown", notRecorded("the build does not say which belt this is"));
    if (!places.some(place => place.belts.includes(facts.belt!))) return refused("belt tier", notRecorded(`no ${facts.belt}`));
    if (carried.length === 0) return { outcome: "admitted", keys: [] };
    if (stacks.length > 1) return refused("mixed lanes", notRecorded("the two lanes carry different belt stack sizes"));
    const lanes = laneUseOf(facts, carried);
    const supplies = suppliesOf(facts, carried);
    if (laneEndsDiffer(carried)) return refused("not recorded", notRecorded("one lane is backed up and the other moves"));
    const keysAt = (at: number): BeltPickupKey[] => supplies.map(supply => ({ kind: facts.prototype, quality: facts.quality, hand: at, belt: facts.belt!, stack: stacks[0], supply, layout: facts.layout, lanes }));
    const admittedAt = (at: number) => keysAt(at).every(key => beltPickupKeyAdmitted(key, not_admitted, places));
    const place = beltPickupPlaceOf(facts.layout, lanes, places);
    const recorded_hands = beltPickupRecordedHands(facts.prototype, facts.layout, lanes, places);
    const nearestText = (wanted: readonly BeltPickupKey[]) => {
        const nearest = nearestAdmitted(wanted, not_admitted, places);
        return nearest === null ? LEGENDARY_STACK_INSERTER_ADVICE
            : `The nearest supported combination: ${withArticle(`${nearest.quality} ${nearest.kind}`)} with hand ${nearest.hand} on belt stack ${nearest.stack} of ${withArticle(nearest.belt)}`;
    };
    if (hands.every(at => recorded_hands.includes(at) && admittedAt(at))) return { outcome: "admitted", keys: hands.flatMap(keysAt) };
    // of two items with a hand each, the first hand that does not run
    const hand = hands.find(at => !recorded_hands.includes(at)) ?? hands.find(at => !admittedAt(at))!;
    if (recorded_hands.includes(hand)) {
        const keys = keysAt(hand);
        if (keys.every(key => beltPickupKeyRecorded(key, places))) return refused("not matched", "this combination does not match the game recordings", nearestText(keys), hand);
        if (place !== undefined && facts.layout === "front-exit" && supplies.includes("moving")) {
            // no advice: a legendary stack inserter in line with the exit stands on the tile where the belt would go on
            return { outcome: "refused", reason: "not recorded", problem: `${pickup(hand)} is not supported in front of an underground exit when the belt goes on.` };
        }
        if (place === undefined || !supplies.every(supply => place.supplies.includes(supply))) return refused("not recorded", no_layout, nearestText(keys), hand);
        return refused("not recorded", notRecorded(place.limits
            ?? (place.stacks.includes(stacks[0]) ? `no ${facts.quality} quality` : `no belt stack of ${stacks[0]}`)), nearestText(keys), hand);
    }
    // a hand outside the recorded hands of the kind runs with one item where a recorded hand does; one of them runs only as recorded
    const only_as_recorded = lanes === "two-items" || hands_of_kind.includes(hand);
    if (!only_as_recorded && recorded_hands.some(admittedAt)) return { outcome: "hand not recorded", item: items[0], hand, recorded_hands };
    return refused("hand", notRecorded(only_as_recorded ? `no hand of ${hand} here` : `no hand of ${hand}, and this combination is not supported with a recorded hand`),
        recorded_hands.length === 0 ? LEGENDARY_STACK_INSERTER_ADVICE : nearestText(keysAt(recorded_hands[recorded_hands.length - 1])), hand);
}

/** Whether a sink takes an item, as far as the build shows: a machine its ingredients and fuel, a chest what its filter lets in; yes where it does not show */
function sinkMayTake(config: BeltPickupCellConfig, inserter: ScopedInserter, item: ItemRef): boolean {
    try {
        if (inserter.sink.type === "machine") {
            const machine = config.machines?.find(it => it.id === inserter.sink.id);
            if (machine === undefined || machine.recipe === undefined) return true;
            return recipeForItemTransfers(machine.recipe).ingredients.some(it => sameItem(it.name, item))
                || sameItem(machineFuelOf(machine as Parameters<typeof machineFuelOf>[0], config as Parameters<typeof machineFuelOf>[1]), item);
        }
        if (inserter.sink.type === "chest") {
            const chest = config.chests?.find(it => it.id === inserter.sink.id);
            return chest === undefined || chest.type === "infinity-chest" || chestAcceptsItem(chest, item);
        }
    } catch {
        // a build half made: the item stays
    }
    return true;
}

/** What the lookup reads of an inserter that takes from a belt (BeltPickupFacts) */
function factsOf(config: BeltPickupCellConfig, inserter: ScopedInserter): BeltPickupFacts {
    const prototype = inserter.prototype ?? InserterType.STACK_INSERTER;
    const quality = inserter.quality ?? DEFAULT_INSERTER_QUALITY;
    const belt = config.belts?.find(it => it.id === inserter.source.id);
    const whitelist = inserter.filter_mode !== "blacklist" && (inserter.filters?.length ?? 0) > 0;
    const items = beltPickupItemsOf(config, inserter).filter(item => whitelist || sinkMayTake(config, inserter, item));
    return {
        prototype, quality, hand: configuredHandSize(inserter), belt: belt?.type ?? null,
        layout: inserter.source.pickup_layout ?? "side-straight", near_lane: inserter.source.near_lane, pickup_lane_lines: inserter.source.pickup_lane_lines,
        mirrored: isMirroredPickup(inserter.source),
        lanes: (belt?.lanes ?? []).map(lane => ({ item: lane.ingredient, stack: lane.stack_size,
            // a lane with a consumption that states no end has an infinite end (lane-facts.ts)
            end: lane.lane_end?.kind === "dead_end" || lane.lane_end?.kind === "infinite" || lane.lane_end?.kind === "unknown" ? lane.lane_end.kind
                : lane.lane_end === undefined && "consumption_per_second" in lane && lane.consumption_per_second !== undefined ? "infinite" : null })),
        items,
    };
}

/**
 * The lookup of an inserter of a config (cellOfFacts), null for one that does not take from a belt. The items it
 * carries are the lane items its filters leave in and its sink takes. An explicit whitelist is validated separately.
 */
export function cellOf(config: BeltPickupCellConfig, inserter: ScopedInserter, not_admitted: readonly string[] = BELT_PICKUP_NOT_ADMITTED): BeltPickupCell | null {
    if (inserter.source.type !== "belt") return null;
    const prototype = inserter.prototype ?? InserterType.STACK_INSERTER;
    const quality = inserter.quality ?? DEFAULT_INSERTER_QUALITY;
    if (!isBendPickup(inserter.source.pickup_layout)
        && beltPickupCalibrationOf({ prototype, quality }) !== null) return { outcome: "legacy" };
    assertSupportedInserterKind(prototype, quality);
    const belt = config.belts?.find(it => it.id === inserter.source.id);
    if (isBendPickup(inserter.source.pickup_layout)) {
        const problem = pickupLayoutProblem(inserter.source, belt?.lanes.length);
        if (problem) return { outcome: "refused", reason: "layout", problem };
    }
    return cellOfFacts(factsOf(config, inserter), not_admitted);
}

/**
 * A belt pickup by the keys of its recordings, one for each supply its lanes may have, and of two items for each of their
 * hands. Null where no key names it: it takes nothing, or its lanes differ in belt stack or end.
 */
export function beltPickupKeysOf(config: BeltPickupCellConfig, inserter: ScopedInserter): BeltPickupKey[] | null {
    if (inserter.source.type !== "belt") return null;
    const facts = factsOf(config, inserter);
    const carried = carriedLanes(facts);
    const [first] = carried;
    if (first === undefined || first.item === null || facts.belt === null || laneEndsDiffer(carried)) return null;
    if (carried.some(lane => lane.stack !== first.stack)) return null;
    const { prototype: kind, quality, belt, layout } = facts;
    const lanes = laneUseOf(facts, carried);
    const hands = [...new Set(carried.flatMap(lane => lane.item === null ? [] : [pickupHandOf(facts.hand, lane.item)]))];
    return hands.flatMap(hand => suppliesOf(facts, carried).map(supply => ({ kind, quality, hand, belt, stack: first.stack, supply, layout, lanes })));
}

/**
 * The refusal of a belt pickup that the simulator does not run (cellOf), null for any other inserter. The legendary
 * stack inserter is never refused here. A prototype or quality the model does not run at all is refused for that
 * instead.
 */
function beltPickupKindProblem(config: BeltPickupCellConfig, inserter: ScopedInserter): string | null {
    const cell = cellOf(config, inserter);
    return cell?.outcome === "refused" ? cell.problem : null;
}

/**
 * A nonempty blacklist needs a belt source.
 */
function filterModeProblem(inserter: ScopedInserter): string | null {
    if (inserter.filter_mode !== "blacklist" || !inserter.filters?.length) return null;
    if (inserter.source.type === "belt") return null;
    return `\`filter_mode\` "blacklist" is refused: this inserter does not pick up from a belt. Set its filters to a whitelist of `
        + "the items it moves, in the game and paste the blueprint again, or in the configuration";
}

/**
 * Checks the pickup cell when the build is available and refuses filter modes the source cannot use.
 */
export function assertInserterInScope(id: number, inserter: ScopedInserter, config?: BeltPickupCellConfig): void {
    const problem = (config?.belts === undefined ? null : beltPickupKindProblem(config, inserter)) ?? filterModeProblem(inserter);
    if (problem) throw new Error(`Inserter ${id}: ${problem}`);
}

type ScopedDrill = Pick<MiningDrillConfig, "id" | "mined_item_name" | "target">;

/** The entities the belt-to-non-machine check reads from an import or a config. */
interface BeltPickupSinkConfig extends BeltPickupCellConfig {
    inserters: readonly ScopedInserter[];
    machines?: readonly (NonNullable<BeltPickupCellConfig["machines"]>[number] & Pick<MachineConfiguration, "result_target">)[];
    drills?: readonly ScopedDrill[] | { configs: readonly ScopedDrill[] };
}

/** A machine or a mining drill that drops straight into a rocket silo, and the sentence that refuses it */
export interface SiloDropRefusal {
    entity: { kind: "machine" | "drill"; id: number };
    text: string;
}

/**
 * The refusals of what drops straight into a rocket silo and the simulator does not run: every machine, then the drills
 * beside other fillers than the recorded ones, each by id. Recorded are a drill alone, two drills, and a drill with one
 * inserter that brings cargo (tests/game/mechanics/rocket-silo-fillers). The engine's build refuses the same (build/mod.rs).
 */
export function siloDropRefusals(config: BeltPickupSinkConfig): SiloDropRefusal[] {
    const drills = config.drills === undefined ? [] : "configs" in config.drills ? config.drills.configs : config.drills;
    const intoSilos = <Row extends { id: number; target?: { type: string; id: number } }>(rows: readonly Row[]) => rows.flatMap(({ id, target }) => {
        const silo = target?.type === "chest" ? config.chests?.find(chest => chest.id === target.id) : undefined;
        return silo?.type === "rocket-silo" ? [{ id, silo }] : [];
    }).sort((a, b) => a.id - b.id);
    const at_silos = intoSilos(drills);
    return [
        ...intoSilos((config.machines ?? []).map(({ id, result_target }) => ({ id, target: result_target }))).map(({ id, silo }): SiloDropRefusal => (
            { entity: { kind: "machine", id }, text: `Machine ${id} drops straight into rocket silo ${silo.id}. The clock generator cannot clock that yet.` })),
        ...at_silos.flatMap(({ id, silo }): SiloDropRefusal[] => {
            const beside = drillBesideProblem(config, silo, at_silos.filter(other => other.silo.id === silo.id).length);
            return beside === null ? [] : [{ entity: { kind: "drill", id },
                text: `Drill ${id} drops straight into rocket silo ${silo.id}, which ${beside}. The clock generator cannot clock that yet.` }];
        }),
    ];
}

type SiloConfig = Extract<ChestConfig, { type: "rocket-silo" }>;

/** What fills a silo beside its drills that was not recorded, null where each filler was. A machine is refused for itself */
function drillBesideProblem(config: BeltPickupSinkConfig, silo: SiloConfig, drills: number): string | null {
    const fillers = config.inserters.map((inserter, index) => ({ id: inserter.id ?? index + 1, inserter }))
        .filter(({ inserter: { sink } }) => sink.type === "chest" && sink.id === silo.id).sort((a, b) => a.id - b.id);
    const loader = fillers.find(({ inserter }) => bringsIngredients(config, inserter, silo));
    if (loader !== undefined) return `Inserter ${loader.id} fills with rocket part ingredients`;
    if (drills > 2) return "more than two drills fill";
    if (drills === 2 && fillers.length > 0) return "another drill and an inserter also fill";
    return fillers.length > 1 ? "more than one inserter also fills" : null;
}

/** Whether an item the inserter can bring goes into the silo's input slots */
function bringsIngredients(config: BeltPickupSinkConfig, inserter: ScopedInserter, { type, id, recipe_quality }: SiloConfig): boolean {
    // the silo's contents say nothing here, and an editor's may name an unknown item
    const silo = RocketSiloChest.fromConfig({ type, id, recipe_quality });
    // a blacklist names what an inserter leaves out
    if (inserter.filter_mode !== "blacklist") try {
        // the engine refuses an ingredient that a whitelist or a chest's filter names, also where nothing gives it
        const alone = { ...config, inserters: [inserter], machines: [], drills: undefined } as unknown as Parameters<typeof itemsPutInto>[0];
        if (itemsPutInto(alone, id, { machineOutputs: () => [], beltItems: () => [] }).some(item => silo.toInput(item))) return true;
    } catch {
        // a chest of the editor without an item yet names none
    }
    return [...silo.input_limits.keys()].some(item => givesItem(config, inserter, item));
}

/**
 * Whether a rocket silo that a drill fills gets a cargo without end that the build does not use up (`isUsedUp`), and the
 * target depends on the silo. Such a cargo takes the room of the other by weight, a little at each hand, until the silo is full
 * of it: no clock of the build is stable, and a run long enough to show it would take hours of game time. It is read off
 * the build: that an inserter can take the item to its use does not say that it keeps up.
 */
export function siloFillsWithUntakenCargo(config: Config): boolean {
    const drills = config.drills?.configs ?? [];
    return config.chests?.some(silo => {
        const isSilo = (end: { type: string; id: number }) => end.type === "chest" && end.id === silo.id;
        if (silo.type !== "rocket-silo" || !drills.some(drill => isSilo(drill.target))) return false;
        // every item a source of the build gives without end
        const supplied = new ItemSet([...drills.map(drill => itemRef(FactorioDataService.getResourceOrThrow(drill.mined_item_name.name).minable.result, drill.mined_item_name.quality)),
            ...config.belts.flatMap(belt => belt.lanes.flatMap(lane => lane.ingredient ?? [])),
            ...config.machines.flatMap(machine => recipeForItemTransfers(machine.recipe).results.map(result => result.name)),
            ...(config.chests ?? []).flatMap(chest => chest.type === "infinity-chest" ? filterRowsOf(chest).map(row => row.item_name) : [])]);
        // an item that is too heavy for the rocket stays in the hand
        const cargo = [...supplied].filter(item => feedsOf(config, item, true).chestIsFed(silo.id) && RocketSiloChest.fromConfig(silo).getCapacity(item) > 0);
        // a single cargo takes no room from another
        return cargo.length > 1 && cargo.some(item => !isUsedUp(config, item, silo.id)) && targetDependsOn(config, silo.id);
    }) === true;
}

/**
 * Whether an inserter that takes from a belt and drops into a chest carries anything: an item on the belt that its
 * filters leave in and the chest takes. One that carries nothing never picks up, and has always been planned (as an
 * inserter without an edge of the graph), so it is not refused.
 */
function carriesFromBeltIntoChest(config: BeltPickupSinkConfig, inserter: ScopedInserter): boolean {
    const chest = config.chests?.find(it => it.id === inserter.sink.id);
    if (chest === undefined) return false;
    try {
        return beltPickupItemsOf(config, inserter).some(item => chestAcceptsItem(chest, item));
    } catch {
        return false;
    }
}

/**
 * Whether a belt pickup may drop into the chest: a chest of N slots, judged by its slots alone. A chest of one item that
 * names no prototype, or a plain, logistic or infinity chest of the game data whose slots hold whole stacks; or an
 * infinity chest that keeps the one item the belt pickups give it, read as a chest of that item (belt-buffer.ts). The
 * prototype sets no upper bound on the slots: a chest of better quality has more (a legendary steel chest has 120), and
 * the quality is not known here. Its belt pickup and its drop were compared with the game on a steel chest of 48 slots.
 */
function beltPickupDropsInto(config: BeltPickupSinkConfig, chest: ChestConfig | undefined): boolean {
    if (chest === undefined) return false;
    if (chest.type === "infinity-chest") return isBeltBuffer(config, chest);
    if (chest.type !== "buffer-chest" || chest.storage_size < 1) return false;
    if (chest.prototype === undefined) return true;
    const prototype = FactorioDataService.findChest(chest.prototype);
    return prototype !== null && (prototype.type === "container" || prototype.type === "logistic-container" || prototype.type === "infinity-container")
        && prototype.inventory_type !== "with_custom_stack_size";
}

/** What a chest that a belt pickup may drop into holds, for the rule that a belt pickup into a chest moves one item */
type OneItemChest = Pick<BeltPickupSinkInserter, "chest_kind" | "chest_item" | "chest_items">;

/**
 * What a chest that a belt pickup may drop into holds: the item of a chest of one item, or of an infinity chest that a belt
 * pickup gives one item; the items of an infinity chest that two or more items reach; no item for a chest of one item with
 * none set, or for an empty infinity chest whose belt pickups' filters admit none of the belt items. Null
 * for a chest the rule does not judge.
 */
function oneItemChestOf(config: BeltPickupSinkConfig, chest: ChestConfig): OneItemChest | null {
    if (chest.type === "infinity-chest") {
        const verdict = infinityBeltVerdict(config, chest);
        if (verdict?.kind === "buffer") return { chest_kind: "holds", chest_item: verdict.item, chest_items: [verdict.item] };
        if (verdict?.kind === "several") return { chest_kind: "several", chest_item: null, chest_items: verdict.items };
        if (verdict === null && isBeltChestOfNoItem(config, chest)) return { chest_kind: "no-item", chest_item: null, chest_items: [] };
        return null;
    }
    if (chest.type === "buffer-chest" && beltPickupDropsInto(config, chest)) {
        // the editor's new chest has an empty item; rows as written may leave it out
        return !isItemRef(chest.item_filter) ? { chest_kind: "unset", chest_item: null, chest_items: [] }
            : { chest_kind: "holds", chest_item: chest.item_filter, chest_items: [chest.item_filter] };
    }
    return null;
}

/** What the refusal of an inserter for the items it would move into a chest says of it */
type OneItemProblem = Omit<BeltPickupSinkInserter, "inserter_id" | "belt_id" | "sink" | "reason" | "then" | "also_filters"> & { reason: "items" };

/**
 * The refusal of an inserter that takes from a belt into a chest a belt pickup may drop into, when it would move an item
 * other than the chest's one item, or any item into a chest with none: null for an inserter that moves only the chest's
 * item, and for an idle one. What it moves is its whitelist where it has one, else the items of its belt that its filters
 * leave in.
 */
function oneItemProblem(config: BeltPickupSinkConfig, inserter: ScopedInserter, chest: OneItemChest): OneItemProblem | null {
    const blacklisting = inserter.filter_mode === "blacklist";
    const active_blacklist = blacklisting && (inserter.filters?.length ?? 0) > 0;
    const whitelist = !blacklisting && (inserter.filters?.length ?? 0) > 0 ? [...inserter.filters!] : null;
    const moves = whitelist ?? beltPickupItemsOf(config, inserter);
    const belt = config.belts?.find(it => it.id === inserter.source.id);
    const belt_items = [...new ItemSet((belt?.lanes ?? []).flatMap(lane => lane.ingredient === null ? [] : [lane.ingredient]))];
    const refused = chest.chest_kind === "holds"
        ? moves.some(item => !sameItem(item, chest.chest_item))
        : moves.length > 0 || (chest.chest_kind === "no-item" && active_blacklist);
    if (!refused) return null;
    // a chest of no item that other inserters drop into keeps nothing once this one is removed: the core takes no belt pickup
    // into it, and the parse asks removal on for what else drops into it
    const others = chest.chest_kind !== "no-item" ? [] : [...config.inserters.entries()]
        .filter(([, other]) => other !== inserter && other.sink.type === "chest" && other.sink.id === inserter.sink.id);
    const idle_arms = others.filter(([, other]) => other.source.type === "belt").map(([index, other]) => other.id ?? index + 1);
    const fed = others.some(([, other]) => other.source.type !== "belt");
    return { reason: "items", ...chest, belt_items, whitelist, ...(blacklisting && { blacklist: true }),
        ...(idle_arms.length > 0 && { idle_arms }), ...(fed && { chest_fed: true }) };
}

/** Whether another configured transfer can put this item into the chest. Filters only restrict what the source gives. */
const hasChestFeed = (config: BeltPickupSinkConfig, chest: number, item: ItemRef): boolean => feedsOf(config, item).chestIsFed(chest);

/** Whether the inserter's source can give it the item through its filters: a chest also what others put into it */
const givesItem = (config: BeltPickupSinkConfig, inserter: ScopedInserter, item: ItemRef): boolean => feedsOf(config, item).armGives(inserter);

/** The trace of one item back through the inserters and the chests they take from. With `goes_on`, what a chest holds at the start is no supply */
function feedsOf(config: BeltPickupSinkConfig, item: ItemRef, goes_on = false) {
    const drills = config.drills && ("configs" in config.drills ? config.drills.configs : config.drills);
    const machineGives = (machine: NonNullable<BeltPickupSinkConfig["machines"]>[number] | undefined) => {
        try {
            return machine?.recipe !== undefined && recipeForItemTransfers(machine.recipe)
                .results.some(result => result.type !== "fluid" && sameItem(result.name, item));
        } catch {
            // An unfinished recipe has no known outputs.
            return false;
        }
    };
    // one set for a whole trace: a chest that was asked once gives the same answer on every other way to it
    const armGives = (arm: ScopedInserter, visited = new Set<number>()): boolean => {
        if (arm.source.type === "belt") return beltPickupItemsOf(config, arm).some(entry => sameItem(entry, item));
        if (arm.filters?.length && (arm.filter_mode === "blacklist" || !arm.filters.some(filter => sameItem(filter, item)))) return false;
        if (arm.source.type === "machine") return machineGives(config.machines?.find(machine => machine.id === arm.source.id));
        const source = config.chests?.find(chest => chest.id === arm.source.id);
        if (arm.source.type !== "chest" || source === undefined) return false;
        if (source.type === "infinity-chest") {
            const verdict = infinityBeltVerdict(config, source);
            return (verdict?.kind === "buffer" && sameItem(verdict.item, item))
                || filterRowsOf(source).some(row => sameItem(row.item_name, item) && row.request_count > 0);
        }
        if (!chestAcceptsItem(source, item)) return false;
        if (!goes_on && source.type !== "buffer-chest" && source.type !== "rocket-silo"
            && source.contents?.some(content => sameItem(content.item, item) && content.count > 0)) return true;
        return feeds(source.id, visited);
    };
    const feeds = (id: number, visited: Set<number>): boolean => {
        if (visited.has(id)) return false;
        visited.add(id);
        return drills?.some(drill => {
            if (drill.target.type !== "chest" || drill.target.id !== id) return false;
            try { return sameItem(itemRef(FactorioDataService.getResourceOrThrow(drill.mined_item_name.name).minable.result, drill.mined_item_name.quality), item); }
            catch { return false; }
        }) === true || config.machines?.some(machine => machine.result_target?.type === "chest"
            && machine.result_target.id === id && machineGives(machine)) === true
            || config.inserters.some(arm => arm.sink.type === "chest" && arm.sink.id === id && armGives(arm, visited));
    };
    return { armGives, chestIsFed: (chest: number) => feeds(chest, new Set()) };
}

/** A steel chest's item was present before filtering, and removing its exclusion can restore the feed. */
function steelChestBlacklistItem(config: BeltPickupSinkConfig, inserter: ScopedInserter, chest: ChestConfig | undefined): ItemRef | null {
    if (chest?.type !== "buffer-chest" || (chest.prototype !== undefined && chest.prototype !== "steel-chest")
        || inserter.filter_mode !== "blacklist" || !inserter.filters?.length) return null;
    const item = chest.item_filter;
    if (!beltPickupItemsOf(config, { source: inserter.source }).some(entry => sameItem(entry, item))
        || beltPickupItemsOf(config, inserter).length > 0) return null;
    const feeds_machine = config.inserters.some(arm => arm.source.type === "chest" && arm.source.id === chest.id
        && arm.sink.type === "machine" && (!arm.filters?.length || (arm.filter_mode !== "blacklist" && arm.filters.some(filter => sameItem(filter, item))))
        && sinkMayTake(config, arm, item));
    return feeds_machine && !hasChestFeed(config, chest.id, item) ? item : null;
}

/**
 * The one item of `items` that the inserters taking from the chest need, or null where they need none of them or more
 * than one: the whitelist of each such inserter, or else the ingredients of the machine it feeds. An inserter into
 * anything else, or into a machine whose recipe is not known, names no item.
 */
function consumerItemOf(config: BeltPickupSinkConfig, chest: ChestConfig, items: readonly ItemRef[]): ItemRef | null {
    const needs = new ItemSet();
    for (const taker of config.inserters) {
        if (taker.source.type !== "chest" || taker.source.id !== chest.id) continue;
        if (taker.filter_mode !== "blacklist" && (taker.filters?.length ?? 0) > 0) {
            taker.filters!.forEach(item => needs.add(item));
            continue;
        }
        if (taker.sink.type !== "machine") continue;
        const machine = config.machines?.find(machine => machine.id === taker.sink.id);
        try {
            if (machine?.recipe !== undefined) {
                recipeForItemTransfers(machine.recipe).ingredients.forEach(ingredient => needs.add(ingredient.name));
            }
        } catch {
            // no game data: no item is known
        }
    }
    const needed = items.filter(item => needs.has(item));
    return needed.length === 1 ? needed[0] : null;
}

/**
 * The fix of an infinity chest that a belt pickup cannot drop into, as its refusal asks: removal off and no filter rows.
 * The chest is then judged as a chest of what the belt pickups give it, so the refusal of the inserter that would remain
 * is said with the chest's fix (null where none would). Where two or more items would reach the chest and its consumers
 * need one of them, the refusal names that item.
 */
function afterInfinityFix(config: BeltPickupSinkConfig, inserter: ScopedInserter, chest: ChestConfig): OneItemProblem | null {
    const kept = { ...chest, remove_unfiltered_items: false, item_filter: [] } as ChestConfig;
    const fixed = { ...config, chests: config.chests?.map(it => it.id === chest.id ? kept : it) };
    const one_item = oneItemChestOf(fixed, kept);
    const problem = one_item === null ? null : oneItemProblem(fixed, inserter, one_item);
    if (problem?.chest_kind !== "several") return problem;
    const consumer_item = consumerItemOf(config, chest, problem.chest_items ?? []);
    return consumer_item === null ? problem : { ...problem, consumer_item };
}

/**
 * Whether the fix of a named inserter leaves it moving `item` once the item is put on its belt: its fix keeps its filters
 * (a chest's fix alone, the item of a chest with no item set alone, or a new sink for one refused for its sink), and its
 * filters do not leave the item out
 */
function movesPutItem(named: BeltPickupSinkInserter, inserter: ScopedInserter, item: ItemRef): boolean {
    if (named.idle !== undefined) return false; // its repair removes the inserter
    const keeps_filters = named.reason === undefined ? true
        : named.reason === "removes" || named.reason === "filters" ? named.then === undefined
        : itemsFixKeepsFilters(named);
    return keeps_filters && !filtersExclude({ filters: inserter.filters ? [...inserter.filters] : undefined,
        filter_mode: inserter.filter_mode as "whitelist" | "blacklist" | undefined }, item);
}

/**
 * The supply fixes of the named inserters, judged as every fix of the text leaves the build: an inserter whose belt lacks
 * its chest's item is told to put the item on the belt only where no other named inserter on that belt would then move it
 * too. Otherwise it is told to move or be removed.
 */
function withoutBreakingPuts(found: { named: BeltPickupSinkInserter; inserter: ScopedInserter }[]): BeltPickupSinkInserter[] {
    return found.map(({ named }) => {
        if (named.reason !== "items" || named.chest_kind !== "holds" || named.belt_items!.some(entry => sameItem(entry, named.chest_item!))) return named;
        const breaks = found.some(other => other.named !== named && other.named.belt_id === named.belt_id
            && movesPutItem(other.named, other.inserter, named.chest_item!));
        return breaks ? { ...named, no_put: true } : named;
    });
}

/**
 * The refusal of the inserters that take from a belt and drop where a belt pickup cannot (onto a belt, into an infinity
 * chest that removes unfiltered items or has filters, or into a chest that is no chest of N slots), and of those that
 * would move more than one item into a chest, or an item other than the chest's: all of them named by their ids, or null
 * when there are none. The simulator's belt pickup drops into a machine or into a chest of N slots only, and a belt
 * pickup into a chest moves the chest's one item. For an infinity chest with removal or filters, name the idle
 * pickups when no belt pickup carries an item into it. A belt pickup onto a belt is always refused.
 */
export function beltPickupSinkRefusal(config: BeltPickupSinkConfig): BeltPickupSinkError | null {
    const found: { named: BeltPickupSinkInserter; inserter: ScopedInserter }[] = [];
    config.inserters.forEach((inserter, index) => {
        if (inserter.source.type !== "belt" || inserter.sink.type === "machine") return;
        const chest = inserter.sink.type === "chest" ? config.chests?.find(it => it.id === inserter.sink.id) : undefined;
        const named = { inserter_id: inserter.id ?? index + 1, belt_id: inserter.source.id,
            sink: { type: inserter.sink.type === "belt" ? "belt" as const : "chest" as const, id: inserter.sink.id } };
        if (chest?.type === "rocket-silo") {
            const reason = siloBeltPickupProblem(config, inserter, chest);
            if (reason !== null) found.push({ named: { ...named, reason }, inserter });
            return;
        }
        const one_item = chest === undefined ? null : oneItemChestOf(config, chest);
        if (one_item !== null) {
            const excluded = steelChestBlacklistItem(config, inserter, chest);
            if (excluded !== null) {
                found.push({ named: { ...named, reason: "blacklist-empty", chest_item: excluded }, inserter });
                return;
            }
            const problem = oneItemProblem(config, inserter, one_item);
            if (problem !== null) found.push({ named: { ...named, ...problem }, inserter });
            return;
        }
        if (inserter.sink.type === "chest" && beltPickupDropsInto(config, chest)) return;
        let reason: BeltPickupSinkInserter["reason"];
        let more: Pick<BeltPickupSinkInserter, "then" | "also_filters"> = {};
        if (chest?.type === "infinity-chest") {
            const verdict = infinityBeltVerdict(config, chest);
            if (beltPickupItemsOf(config, inserter).length === 0) {
                // When another pickup carries something into the chest, its repair comes first.
                if (verdict !== null) return;
                const belt = config.belts?.find(it => it.id === inserter.source.id);
                if (belt === undefined) return;
                const setting = chest.remove_unfiltered_items === true ? "removes" : namedRows(chest).length > 0 ? "filters" : null;
                if (setting !== null) {
                    const belt_empty = belt.lanes.every(lane => lane.ingredient === null);
                    found.push({ named: { ...named, idle: { belt_empty, setting } }, inserter });
                }
                return;
            }
            if (verdict?.kind === "removes" || verdict?.kind === "filters") {
                reason = verdict.kind;
                // one that removes and has filter rows is told to clear them too; the chest so fixed may still refuse the inserter
                const also_filters = verdict.kind === "removes" && infinityBeltVerdict(config, { ...chest, remove_unfiltered_items: false })?.kind === "filters";
                const then = afterInfinityFix(config, inserter, chest);
                more = { ...(also_filters && { also_filters }), ...(then !== null && { then }) };
            }
        } else if (inserter.sink.type !== "belt" && !carriesFromBeltIntoChest(config, inserter)) return;
        found.push({ named: { ...named, ...(reason && { reason }), ...more }, inserter });
    });
    return found.length === 0 ? null : new BeltPickupSinkError(withoutBreakingPuts(found), config.chests);
}

/** Check the belt items that survive the blacklist against the original chest before building either entity. */
export function assertBlacklistedBeltSinks(config: BeltPickupSinkConfig): void {
    const ids: number[] = [];
    config.inserters.forEach((inserter, index) => {
        if (inserter.source.type === "belt" && inserter.sink.type !== "machine"
            && inserter.filter_mode === "blacklist" && inserter.filters?.length) ids.push(inserter.id ?? index + 1);
    });
    if (ids.length === 0) return;
    const refusal = beltPickupSinkRefusal(config);
    if (refusal?.inserter_ids.some(id => ids.includes(id))) throw refusal;
}

function siloBeltPickupProblem(config: BeltPickupCellConfig, inserter: ScopedInserter, chest: Extract<ChestConfig, { type: "rocket-silo" }>):
    "silo-recipe" | "silo-cargo-unproven" | null {
    const items = beltPickupItemsOf(config, inserter);
    if (items.length === 0) return null;
    const silo = RocketSiloChest.fromConfig(chest);
    if (items.some(item => silo.toInput(item))) return "silo-recipe";
    const belt = config.belts?.find(it => it.id === inserter.source.id);
    const recorded = (inserter.prototype ?? InserterType.STACK_INSERTER) === "stack-inserter"
        && (inserter.quality ?? DEFAULT_INSERTER_QUALITY) === "legendary"
        && configuredHandSize(inserter) === 16
        && (inserter.source.pickup_layout ?? "side-straight") === "side-straight"
        && belt?.type === "turbo-transport-belt"
        && belt.lanes.filter(lane => lane.ingredient !== null && !silo.toInput(lane.ingredient)).length === 1
        && belt.lanes.every(lane => !items.some(entry => sameItem(entry, lane.ingredient)) || (lane.stack_size === 4 && lane.lane_end?.kind === "dead_end"))
        && items.every(item => pickupHandOf(16, item) === 16);
    return recorded ? null : "silo-cargo-unproven";
}

/**
 * What of a build is out of scope, or null when nothing is: what `siloDropRefusals` refuses at a rocket silo,
 * then the refusal of the inserters. The live editor shows it in place of the coverage check, as Check does.
 */
export function insertersScopeProblem(config: BeltPickupSinkConfig): string | null {
    const texts = siloDropRefusals(config).map(refusal => refusal.text);
    const problem = firstInserterProblem(config);
    if (problem !== null) texts.push(problem);
    return texts.length === 0 ? null : texts.join(" ");
}

/**
 * The refusal of the first inserter that is out of scope, named by its id, or null when none is. A belt pickup by a
 * prototype or quality the model does not run at all is refused for that.
 */
function firstInserterProblem(config: BeltPickupSinkConfig): string | null {
    // the whole build's refusal first: a pickup kind's advice (take from this belt with a legendary stack inserter) does not fit an inserter that drops where a belt pickup cannot
    const belt_to_non_machine = beltPickupSinkRefusal(config);
    if (belt_to_non_machine) return belt_to_non_machine.message;
    for (const [index, inserter] of config.inserters.entries()) {
        const id = inserter.id ?? index + 1;
        try {
            const source = inserter.source;
            const problem = pickupOutOfScopeProblem(source)
                ?? (source.pickup_layout === "front-straight-end" ? frontEndPickupProblem(inserter, config.belts?.find(belt => belt.id === source.id)) : null)
                ?? beltPickupKindProblem(config, inserter) ?? filterModeProblem(inserter);
            if (problem) return pickupProblemOf(id, source, problem);
        } catch (error) {
            return `Inserter ${id}: ${error instanceof Error ? error.message : String(error)}`;
        }
    }
    return null;
}

/**
 * Refuses what is out of scope before a check that would explain the build in other terms: without the side stream
 * a side-loaded pickup lacks an ingredient, and the coverage check would ask for an inserter to bring it.
 */
export function assertInsertersInScope(config: BeltPickupSinkConfig): void {
    // beside a silo sentence the inserters are named in the text alone: the error's ids would mark them for the whole text
    const belt_to_non_machine = siloDropRefusals(config).length > 0 ? null : beltPickupSinkRefusal(config);
    if (belt_to_non_machine) throw belt_to_non_machine;
    const problem = insertersScopeProblem(config);
    if (problem) throw new Error(problem);
}
