import { endTypeOf, ofKind, type BuildEntity } from './build-entity';
import { ITEM_QUALITIES, ItemSet, compareItems, itemRef, sameItem, type ItemQuality, type ItemRef } from '../data/item-ref';
import type { DrillBelts } from './drill-belts';
import type { BuildGeometry } from './geometry-paths';
import type { ImportInputs, LaneFeedConflict, LaneItemQuestionReason, MixedLaneCause, PasteFilterCause, RequesterBlocker } from './outcome';
import type { LaneDrops } from './shared-lanes';
import { BeltPiece, BuildWorld, PlacedEntity, Point, PrototypeVector, Tile, prototypeVectorOf, tileOf, turnedVector } from './world';

/** The items of a vehicle's or rocket silo's initial `contents` that can come out of it: positive count, and for a rocket silo excluding its fixed recipe's ingredients. */
export function extractableChestContents(
    contents: readonly { item: ItemRef; count: number }[],
    silo_ingredients: readonly ItemRef[] = [],
): ItemRef[] {
    return contents
        .filter(entry => entry.count > 0 && !silo_ingredients.some(ingredient => sameItem(ingredient, entry.item)))
        .map(entry => entry.item);
}

/** A vector as the game data writes it: a pair, or an object with x and y */
export type FlowsVector = PrototypeVector;


/** One ingredient or result of a recipe, or one result of a resource; an entry with no `type` is an item */
export type FlowsEntry<Name = string> = { type?: string; name: Name };


/** What the flows read of the game data, with the game's own names */
export type FlowsData = {
    /** The game's prototype type by entity name */
    entity_types: Readonly<Record<string, string>>;
    /** A mining drill's resource categories and where it places what it mines, facing north */
    mining_drills: Readonly<Record<string, { resource_categories: readonly string[]; vector_to_place_result: FlowsVector }>>;
    /** A resource's category (`basic-solid` where the data leaves it out) and what it gives when mined */
    resources: Readonly<Record<string, { category?: string; minable: { result?: string; results?: readonly FlowsEntry[] } }>>;
    recipes: Readonly<Record<string, { categories: readonly string[]; ingredients: readonly FlowsEntry[]; results: readonly FlowsEntry[] }>>;
    recipeForQuality?: (recipe: string, quality: ItemQuality) => { categories: readonly string[]; ingredients: readonly FlowsEntry<ItemRef>[]; results: readonly FlowsEntry<ItemRef>[] } | undefined;
    /**
     * A crafting machine's type and crafting categories; a recycler also holds where it places its results, and a machine
     * with a burner the items it burns (`burner-fuels.ts`)
     */
    crafting_machines: Readonly<Record<string, { type: string; crafting_categories: readonly string[]; vector_to_place_result?: FlowsVector; burner_fuels?: readonly ItemRef[] }>>;
    /** Fixed recipe name for each rocket silo prototype, for filtering silo input ingredients from initial contents. */
    rocket_silo_recipes?: Readonly<Record<string, string>>;
    /** The item catalog, also used to check outside-fed lane answers */
    items: readonly string[];
};


/** What the user gave: an answer by question key, and the setpoint's item, taken as it is written */
export type FlowsInputs = {
    answers: Readonly<Record<string, ItemRef | string | null>>;
    setpoint?: { item?: ItemRef | null };
    /** Known items on lanes fed from outside the section. */
    supply_items?: ReadonlyMap<string, ItemRef>;
    /** Refusals established from the whole paste, before cutting its incoming routes. */
    requester_blockers?: ReadonlyMap<number, RequesterBlocker>;
    /** Outside-fed lane choices carried into a section from its whole paste. */
    outside_feed_keys?: ReadonlySet<string>;
    /** The whole paste's `settled_lanes`: a section settles no other lane, since it no longer shows every feed. */
    settled_lanes?: ReadonlySet<string>;
    /** The whole paste's `settled_outlets`: a section reads these lines there too, so that a lane keeps its number. */
    settled_outlets?: ReadonlyMap<number, number>;
    /** Known conflicts on lanes retained in a section. */
    feed_conflicts?: ReadonlyMap<string, LaneFeedConflict>;
    /** The drills that drop onto a belt: each with its target or why it is left out. A drill that is not named is left out as `onto-belt`. */
    drill_belts?: DrillBelts;
    /** Find external supply inserters the section cannot use. */
    find_section_supplies?: true;
    /** What a saved build states for a lane, by `<line>:<lane>`. */
    lane_values?: ImportInputs["lane_values"];
    /** What a saved build states as the fuel of a machine, by blueprint entity number. */
    machine_fuels?: ImportInputs["machine_fuels"];
    /** What a saved build states for a vehicle or rocket silo, by blueprint entity number. */
    chest_overrides?: ImportInputs["chest_overrides"];
};


/** Where a lane's items come from. */
export type LaneSource = "drops" | "takers" | "other-lane" | "answered";


/** The items of one lane of one physical line, read as the Sidecar reads it: at the pieces inserters take from, else over the line */
export type LaneFlow = {
    /** The line's first piece (its smallest entity number) */
    line: number;
    lane: 1 | 2;
    /** Sorted */
    items: ItemRef[];
    source: LaneSource;
    /** True where the lane waits on a drill's question: its items are the takers' candidates and no question is asked for it */
    waiting: boolean;
    /** Where the lane was read: the pieces inserters take from, or the whole line when none does */
    read_at: "pickup-pieces" | "whole-line" | "outlet";
    /** Present, and true, where a drop of an arm at a wired circuit-recipe machine reaches the lane: what it drops is not read */
    unread_drop?: true;
    /** Present when the ore from a drill with an open question reaches this lane. */
    awaits_drill_ore?: true;
    /** Marks a blank lane whose line waits for a drill or whose feed the flows cannot read. */
    unsettled?: true;
    /** Present where no drop or loader feeds the lane and its item is the one item left once the other lane is answered */
    filled?: true;
};


/** The items that the fixed point puts on one lane of one belt piece */
export type PieceLane = { piece: number; lane: 1 | 2; items: ItemRef[] };


/**
 * How a furnace's or recycler's recipe was found. `output`: a furnace (not a recycler) with no recipe from what reaches it,
 * whose output inserters all drop into machines with a recipe or into chests with filters, and one recipe of its
 * categories with one item ingredient makes an item that each of them takes (the machine's ingredients, or the chest's
 * filter items, met with the inserter's whitelist)
 */
export type RecipeHow = "blueprint" | "ore" | "input" | "output";


/**
 * A furnace's or recycler's recipe, and how it was found (`via` is the ore or the item it took the recipe from; for
 * `output`, the item it makes that its output inserters take)
 */
export type MachineRecipe = { entity_number: number; recipe: string | null; how: RecipeHow | null; via?: ItemRef; quality?: ItemQuality };


export type ChestFlow = { entity_number: number; items: ItemRef[]; requester?: true };


export type TargetRef = { kind: "machine" | "chest"; entity_number: number };

/** What a drill drops into; a belt by the piece at the drop */
export type DrillTargetRef = TargetRef | { kind: "belt"; entity_number: number; lane: 1 | 2 };


export type OreStep = "set-recipe" | "next-machine" | "filters" | "setpoint" | "answered";


export type DrillFlow = {
    entity_number: number;
    name: string;
    target: DrillTargetRef;
    /** The rule's step 1 candidates, sorted */
    candidates: ItemRef[];
    /** The ore, and the steps that gave it; null where the drill asks */
    ore: { item: ItemRef; steps: OreStep[] } | null;
};


export type LeftOutReason = "no-target" | "two-targets" | "onto-belt" | "no-ore-item" | "no-data"
    | "belt-several-drills" | "belt-other-supply" | "belt-bonus" | "belt-stack" | "belt-copies" | "belt-ore";

/** `target` is there where the drill is left out for its ore alone: the ore is on that belt */
export type LeftOutDrill = { entity_number: number; name: string; reason: LeftOutReason; target?: DrillTargetRef };


export type RecyclerFlow = {
    entity_number: number;
    mirrored: boolean;
    target: TargetRef | null;
    /** Why there is no target; null where there is one */
    reason: "no-target" | "two-targets" | "no-data" | null;
};


/** What a circuit sets on an entity, and whether a wire reaches it: with no wire, no signal does and the blueprint's value holds */
export type CircuitSet = { entity_number: number; sets: "recipe" | "filters"; wired: boolean };


/** A value with no read of the game behind it; the words are for the dialog */
export type UnreadCode = "mirrored-recycler" | "infinity-loader" | "drop-lane-outside-pin";

export type UnreadFlow = { code: UnreadCode; entity_number: number; lane?: 1 | 2 };


export type FlowQuestion = {
    type: "drill-ore" | "lane-item";
    key: string;
    subject: { entity_number: number; lane?: 1 | 2 };
    /** Sorted; empty where the blueprint has none to offer */
    candidates: ItemRef[];
    reason?: LaneItemQuestionReason;
    suggested_fuel?: ItemRef;
    feed_conflict?: LaneFeedConflict;
};


export type BuildFlows = {
    /** By line, then lane */
    lanes: LaneFlow[];
    /** By piece, then lane */
    pieces: PieceLane[];
    /** Each furnace and recycler, by entity number */
    machines: MachineRecipe[];
    /** Each chest with items, by entity number */
    chests: ChestFlow[];
    /** The known normal items each retained requester pickup can carry. */
    requester_arms?: ReadonlyMap<number, ItemRef[]>;
    /** The drills that have a target, by entity number */
    drills: DrillFlow[];
    left_out_drills: LeftOutDrill[];
    recyclers: RecyclerFlow[];
    /**
     * The entities whose recipe or filters a circuit sets. A machine whose recipe a wired circuit sets has no recipe, and
     * its arms are not read; with no wire, it has the blueprint's recipe. Circuit-set filters use the saved or edited list.
     */
    circuit_set: CircuitSet[];
    /** By entity number, code, lane */
    unread: UnreadFlow[];
    /** By type, entity number, lane */
    questions: FlowQuestion[];
    /**
     * The furnaces (not recyclers) with no recipe whose output says nothing either: no output inserter, an output inserter
     * into what takes any item (a belt, a chest with no filter, a machine with no recipe), or no recipe that fits; by
     * entity number. A furnace that several recipes fit is not one of them: its input lane is asked with their ingredients
     */
    no_product: number[];
    /** Each inserter that drops onto a belt piece, by entity number, with the items its hand can hold there: one item where its source, filters and sink give one */
    drop_hands: DropHand[];
    /** Drop lanes that change numbers between the landing piece and the belt line's outlet. */
    drop_lane_at_outlet?: ReadonlyMap<number, 1 | 2>;
};


/**
 * The one item a lane is known to hold, else null: a lane that waits for a drill or is still asked holds none, also where
 * its one candidate is the takers' one item (a lane that a wired circuit-recipe drop reaches from another line), and so does
 * a lane read from its takers while the other lane of its line is asked or waits for a drill, as its item depends on that
 * answer, or while a wired circuit-recipe drop reaches it: the takers' one item is then no settled feed
 */
export function knownLaneItem(flows: BuildFlows, line: number, lane: number): ItemRef | null {
    const flow = flows.lanes.find((l) => l.line === line && l.lane === lane);
    if (flow === undefined || flow.waiting || flow.items.length !== 1) return null;
    if (flow.source === "takers" && flow.unread_drop === true) return null;
    const asked = (l: number) => flows.questions.some((q) => q.key === `lane-item:${line}:${l}`);
    if (asked(lane)) return null;
    // a lane read from its takers holds what the takers can still take once the other lane is answered: while that lane is
    // asked or waits for a drill, this one is not known either
    const other = flows.lanes.find((l) => l.line === line && l.lane === 3 - lane);
    return flow.source === "takers" && (asked(3 - lane) || other?.waiting === true) ? null : flow.items[0];
}


/**
 * Whether a lane is settled empty: answered with nothing, or read as holding nothing beside a drop or an answered lane,
 * with no question for it, no wired circuit-recipe drop or other feed the flows cannot read reaching it, and no drill its
 * line waits for
 */
export function laneSettledEmpty(flows: BuildFlows, line: number, lane: number): boolean {
    const flow = flows.lanes.find((l) => l.line === line && l.lane === lane);
    if (flow?.source === "answered") return flow.items.length === 0;
    if (flow === undefined || flow.waiting || flow.items.length !== 0 || flow.source !== "other-lane" || flow.unread_drop === true || flow.unsettled === true) return false;
    return !flows.questions.some((q) => q.key === `lane-item:${line}:${lane}`);
}

/** The items an inserter that drops onto a belt can carry: its whitelist met with what its source gives; empty where nothing is known */
export type DropHand = { inserter: number; items: ItemRef[] };


// ---------------------------------------------------------------- small helpers

export const SINK_TYPES: readonly string[] = ["assembling-machine", "furnace", "rocket-silo", "container", "logistic-container", "linked-container", "infinity-container", "car", "cargo-wagon"];

/** How far into the tile under a drop an entity's box has to reach for the drop to go into it: 12/256 of a tile */
export const DROP_TILE_REACH = 12 / 256;

/** A list the data should hold: a value that is no list (the data's empty recipe holds an empty object) reads as empty */
export const listOf = <T>(value: readonly T[] | undefined | null): readonly T[] => (Array.isArray(value) ? value : []);

export const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export const sortedOf = (set: ItemSet): ItemRef[] => [...set].sort(compareItems);

export const own = <T>(record: Readonly<Record<string, T>>, key: string): T | undefined => (Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined);

export const intersect = (a: ItemSet, b: ItemSet): ItemSet => new ItemSet([...a].filter((x) => b.has(x)));


/** Whether a convex polygon reaches into the tile by `reach` on every side (a box that touches the edge of that area counts) */
export function reaches(polygon: readonly Point[], tile: Tile, reach: number): boolean {
    const x0 = tile.x + reach, y0 = tile.y + reach, x1 = tile.x + 1 - reach, y1 = tile.y + 1 - reach;
    const square: Point[] = [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
    for (const shape of [polygon, square]) {
        for (let i = 0; i < shape.length; i += 1) {
            const p = shape[i], q = shape[(i + 1) % shape.length];
            const nx = q.y - p.y, ny = p.x - q.x;
            const along = (points: readonly Point[]) => points.map((pt) => nx * pt.x + ny * pt.y);
            const pa = along(polygon), pb = along(square);
            if (Math.max(...pa) < Math.min(...pb) || Math.max(...pb) < Math.min(...pa)) return false;
        }
    }
    return true;
}


export type Tag = "infinity-loader" | "drop-lane-outside-pin";

export type Found = { how: RecipeHow; recipe: string; via?: ItemRef; quality?: ItemQuality };


export function decodedItemRef(item: string, quality: string): ItemRef | undefined {
    const known = ITEM_QUALITIES.find(value => value === quality);
    return known === undefined || item === "" || item.includes("/") ? undefined : itemRef(item, known);
}


export const laneKey = (piece: number, lane: number) => `${piece}:${lane}`;


/** The drill (or recycler) rule's result for one drill, before any answer */
export type DrillRule = {
    entity_number: number;
    name: string;
    target: DrillTargetRef | null;
    left_out: LeftOutReason | null;
    /** Step 1: the item results of the resources the drill can mine */
    candidates: ItemSet;
    /** The candidates that the rule's step 2 or 3 leaves */
    final: ItemSet;
    steps: OreStep[];
};


export type SectionSupplies = { unused: number[]; unlinked: number[] };


/**
 * What one run of the fixed point gives, with the answers applied. `fills`: by question key, the lane that no drop or
 * loader feeds and one item is left for, once the other lane of its line is answered
 */
export type Solved = {
    flows: BuildFlows;
    fills: ReadonlyMap<string, ItemRef>;
    conflicts: ReadonlyMap<string, LaneFeedConflict>;
    /** By lane key, what drops and loaders are proven to bring there; an answer given to the run can stand behind an item */
    proven_feeds: ReadonlyMap<string, ItemSet>;
    /** By `<line>:<lane>`, the items proven to drop onto each read lane */
    proven_lane_feeds: ReadonlyMap<string, readonly ItemRef[]>;
    /** By `<line>:<lane>`, the candidates the unstated drop read offers when several drops land on the lane */
    offered_lane_answers: ReadonlyMap<string, readonly ItemRef[]>;
    /** Stated `<line>:<lane>` keys whose item propagated downstream onto a read line */
    used_stated_lanes: ReadonlySet<string>;
    internalItems: () => ItemSet;
    sectionSupplies: () => SectionSupplies;
    laneDrops: () => LaneDrops;
    /** The feeds of the drills and the inserters, without those of an inserter that moves nothing */
    lane_feeds: LaneFeed[];
    /** The question keys of the lanes that are not asked, as belts that load the line from its side bring them nothing or one item */
    settled_lanes: ReadonlySet<string>;
    /** By line, the outlet at which such lanes were read, where neither lane of the line is asked, answered or unsettled */
    settled_outlets: ReadonlyMap<number, number>;
    mixed_lanes: MixedLaneCause[];
    silo_filter_mismatch?: number;
};


export interface InserterFilter {
    items: ItemRef[];
    blacklist: boolean;
    missing_item: boolean;
    causes: PasteFilterCause[];
}


export function resolveInserterFilters(
    entities: readonly BuildEntity[],
    edits?: Readonly<Record<number, readonly ItemRef[]>>,
): ReadonlyMap<number, InserterFilter> {
    const resolved = new Map<number, InserterFilter>();
    for (const e of entities) {
        if (resolved.has(e.entity_number)) continue;
        // only an inserter or a loader has filters
        const read = ofKind(e, "inserter", "loader");
        const by_circuit = e.circuit_set?.filters !== undefined;
        const saved = read?.use_filters ? [...read.filters].sort((a, b) => a.index - b.index) : [];
        const edited = by_circuit ? edits?.[e.entity_number] : undefined;
        const mode = read?.filter_mode === "blacklist" ? "blacklist" : "whitelist";
        const causes: PasteFilterCause[] = [];
        const items = edited === undefined ? saved.flatMap(row => {
            if (!row.item) return [];
            const key = decodedItemRef(row.item, row.quality);
            if (key !== undefined && (row.comparator ?? "=") === "=") return [key];
            causes.push({
                code: key === undefined ? "filter-quality" : "filter-comparator",
                entity_number: e.entity_number, index: row.index, item: row.item, quality: row.quality,
                ...(row.comparator !== undefined && { comparator: row.comparator }),
                mode,
            });
            return [];
        }) : [...edited];
        resolved.set(e.entity_number, {
            items,
            blacklist: items.length > 0 && mode === "blacklist",
            missing_item: !edited?.some(Boolean) && saved.some(f => !f.item),
            causes,
        });
    }
    return resolved;
}


/** An empty list uses automatic filtering. A nonempty list allows or excludes its items. */
export function filterLetsThrough(filter: InserterFilter | undefined, item: ItemRef): boolean {
    return !filter?.items.length || filter.items.some(value => sameItem(value, item)) !== filter.blacklist;
}


/** Prototype-compatible fuels that a taker's effective filter allows. */
export function allowedBurnerFuels(fuels: readonly ItemRef[], filter: InserterFilter | undefined): ItemRef[] {
    return fuels.filter(item => filterLetsThrough(filter, item));
}


export function requestsOf(chest: Extract<BuildEntity, { kind: "chest" }>, item_names: ReadonlySet<string>): ItemSet | RequesterBlocker {
    const entity_number = chest.entity_number;
    if (chest.circuit_set?.requests?.wired) return { entity_number, reason: "circuit" };
    const items = new ItemSet();
    for (const section of chest.request_filters?.sections ?? []) {
        if (section.active === false || (section.multiplier ?? 1) <= 0) continue;
        for (const row of section.filters) {
            if (row.count <= 0) continue;
            if (!row.item || !item_names.has(row.item) || (row.type ?? "item") !== "item"
                || (row.comparator ?? "=") !== "=" || row.quality === "quality-unknown") {
                return { entity_number, reason: "inexact" };
            }
            if (row.quality !== "normal") return { entity_number, reason: "quality", item: row.item, quality: row.quality };
            items.add(itemRef(row.item));
        }
    }
    return items;
}


export const PHYSICAL_LANES = [1, 2] as const;

type PhysicalLane = (typeof PHYSICAL_LANES)[number];

type PieceAndLane = readonly [BeltPiece, PhysicalLane];


export function nextLanes(world: BuildWorld, piece: BeltPiece, lane: number): [BeltPiece, number][] {
    return world.lineAfter(piece).flatMap((next): [BeltPiece, number][] => {
        const side = piece.kind === "underground" && piece.end === "input" ? undefined
            : piece.side_loads.find(load => load.receiver === next.entity_number);
        if (side === undefined) return [[next, lane]];
        return (lane === 1 || lane === 2) && side.passing.includes(lane) ? [[next, side.lane]] : [];
    });
}


/** The splitter routes the planner can link to upstream supply inserters. */
export function allowsSplitterFeed(piece: BeltPiece, read: BuildEntity | undefined): boolean {
    const splitter = piece.splitter;
    return splitter === null || (piece.name === "turbo-splitter" && splitter.input_priority === "none"
        && splitter.output_priority === "none" && ofKind(read, "splitter")?.filter === undefined);
}


const QUALITY_TESTS: Readonly<Record<string, (item: number, filter: number) => boolean>> = {
    "=": (item, filter) => item === filter, "≠": (item, filter) => item !== filter, "!=": (item, filter) => item !== filter,
    ">": (item, filter) => item > filter, "≥": (item, filter) => item >= filter, ">=": (item, filter) => item >= filter,
    "<": (item, filter) => item < filter, "≤": (item, filter) => item <= filter, "<=": (item, filter) => item <= filter,
};


/**
 * Whether an item can go from a piece to the next one, as far as a splitter's filter decides it. With an output priority, what
 * matches the filter leaves only at that output, and all else only at the other one. Without one the game does not read the
 * filter. A filter that a circuit can change, or whose quality test is not known, holds nothing back.
 */
export function splitterLetsThrough(piece: BeltPiece, read: BuildEntity | undefined, next: BeltPiece, item: ItemRef): boolean {
    const { splitter } = piece;
    const filter = ofKind(read, "splitter")?.filter;
    if (splitter === null || filter === undefined || (splitter.output_priority !== "left" && splitter.output_priority !== "right")
        || read?.circuit_set?.filter?.wired) return true;
    const quality = ITEM_QUALITIES.findIndex(value => value === filter.quality);
    const test = own(QUALITY_TESTS, filter.comparator ?? "=");
    if (quality < 0 || test === undefined) return true;
    const matches = (!filter.item || filter.item === item.name) && test(ITEM_QUALITIES.indexOf(item.quality), quality);
    return splitter.outputs[matches === (splitter.output_priority === "left") ? 0 : 1] === next.entity_number;
}


/** At a merge fed from both sides, the outlet's lanes give both branches a common order. */
export function mergedOutlet(world: BuildWorld, line: BuildGeometry["lines"][number]): number | undefined {
    if (line.pickups.length > 0) return undefined;
    const members = new Set(line.pieces);
    let outlet: number | undefined;
    const sides_at = new Map<number, Set<1 | 2>>();
    for (const number of line.pieces) {
        const piece = world.piece(number)!;
        const next = world.lineAfter(piece).filter(other => members.has(other.entity_number));
        if (next.length > 1) return undefined;
        if (next.length === 0) {
            if (outlet !== undefined) return undefined;
            outlet = number;
            continue;
        }
        const side = piece.side_loads.find(load => load.receiver === next[0].entity_number);
        if (side === undefined) continue;
        if (side.passing.length !== PHYSICAL_LANES.length) return undefined;
        const sides = sides_at.get(side.receiver) ?? new Set<1 | 2>();
        sides.add(side.lane);
        sides_at.set(side.receiver, sides);
    }
    return [...sides_at.values()].some(sides => sides.size === 2) ? outlet : undefined;
}


/** The one piece through which a line with no pickup leaves, where it has one. */
export function soleOutlet(world: BuildWorld, line: BuildGeometry["lines"][number]): number | undefined {
    if (line.pickups.length > 0) return undefined;
    const members = new Set(line.pieces);
    const ends = line.pieces.filter(n => !world.lineAfter(world.piece(n)!).some(next => members.has(next.entity_number)));
    return ends.length === 1 ? ends[0] : undefined;
}


/** By inserter, the lane its drop has at its line's outlet, where that is another one than it lands on. */
export function dropLanesAtOutlets(world: BuildWorld, geometry: BuildGeometry, line_of_piece: ReadonlyMap<number, number>,
    outlet_of: ReadonlyMap<number, number | undefined>): Map<number, 1 | 2> {
    const lanes = new Map<number, 1 | 2>();
    for (const drop of geometry.drops) {
        const line = line_of_piece.get(drop.piece);
        const outlet = outlet_of.get(line ?? -1);
        if (outlet === undefined || drop.line.value === null) continue;
        walkBeltLane(world, world.piece(drop.piece)!, drop.line.value, new Set(), (_, piece, lane) => {
            if (line_of_piece.get(piece.entity_number) !== line) return false;
            if (piece.entity_number !== outlet) return;
            if ((lane === 1 || lane === 2) && lane !== drop.line.value) lanes.set(drop.inserter, lane);
            return false;
        });
    }
    return lanes;
}


/** Visits each downstream lane once, in the order of the belt graph. `follows` can hold back the way from a piece to the next one. */
export function walkBeltLane(
    world: BuildWorld, start: BeltPiece, lane: number, seen: Set<string>,
    visit: (key: string, piece: BeltPiece, lane: number) => void | false,
    follows: (piece: BeltPiece, next: BeltPiece) => boolean = () => true,
): void {
    const pending: [BeltPiece, number][] = [[start, lane]];
    while (pending.length > 0) {
        const [piece, l] = pending.pop()!;
        const key = laneKey(piece.entity_number, l);
        if (seen.has(key)) continue;
        seen.add(key);
        if (visit(key, piece, l) === false) continue;
        pending.push(...nextLanes(world, piece, l).filter(([next]) => follows(piece, next)).reverse());
    }
}


export const CARDINAL = [0, 4, 8, 12];

export function stepFrom(tile: Tile, direction: number, distance = 1): Tile {
    const offset = turnedVector({ x: 0, y: -distance }, direction);
    return { x: tile.x + offset.x, y: tile.y + offset.y };
}


/** The drop position of a drill or a recycler: its position plus its vector, x negated when mirrored, turned, on the game's grid */
export function resultDropOf(entity: PlacedEntity, vector: FlowsVector | undefined): Point | null {
    const v = prototypeVectorOf(vector);
    if (!v || !CARDINAL.includes(entity.direction)) return null;
    const turned = turnedVector({ x: entity.mirror ? -v.x : v.x, y: v.y }, entity.direction);
    return { x: entity.position.x + turned.x, y: entity.position.y + turned.y };
}


/** A loader can push into this port under the same direction rules used for belts in world.ts. */
export function loaderDropLanes(piece: BeltPiece, direction: number): readonly PhysicalLane[] {
    const inline = piece.direction === direction;
    const opposite = (piece.direction + 8) % 16 === direction;
    if (piece.kind === "splitter") return inline ? PHYSICAL_LANES : [];
    if (piece.kind === "loader" || opposite) return [];
    if (inline) return piece.kind === "underground" && piece.end === "output" ? [] : PHYSICAL_LANES;
    // A belt's only input from the side would make a curve, which carries both lanes.
    if (piece.kind === "belt" && piece.inputs.length === 0) return PHYSICAL_LANES;
    return [direction === (piece.direction + 4) % 16 ? 1 : 2];
}


/** The tiles at a loader's two ends. A one-tile loader has a footprint and direction, but the belt graph has no piece for it. */
export function loaderEndsOf(world: BuildWorld, entity: PlacedEntity): { front: Tile; back: Tile } | null {
    return world.piece(entity.entity_number)?.loader
        ?? (entity.prototype === "loader-1x1" ? { front: entity.tiles[0], back: entity.tiles[0] } : null);
}


/** Whether a belt goes on upstream past the area that the blueprint's entities stand in. Inside it, a belt with nothing behind it starts there. */
export function comesFromOutsideOf(world: BuildWorld): (piece: BeltPiece) => boolean {
    const tiles = world.entities.flatMap(entity => entity.placed ? entity.tiles : [tileOf(entity.position)]);
    const [left, right, top, bottom] = tiles.reduce(([x0, x1, y0, y1], { x, y }) => [Math.min(x0, x), Math.max(x1, x), Math.min(y0, y), Math.max(y1, y)],
        [Infinity, -Infinity, Infinity, -Infinity]);
    return piece => {
        if (piece.kind === 'underground' && piece.end === 'output') return piece.partner === null;
        if (piece.kind === 'loader' || (piece.kind === 'belt' && piece.shape !== 'straight')) return false;
        return world.entity(piece.entity_number)!.tiles.some(tile => {
            const { x, y } = stepFrom(tile, piece.direction, -1);
            return x < left || x > right || y < top || y > bottom;
        });
    };
}


/** An entity without game data may put items onto a belt this near: from the centre of a five-tile drill to the tile it drops on */
const UNKNOWN_FEEDER_REACH = 3;

/** Whether one of the entities at these tiles, for which there is no game data, may put items onto a piece */
export const nearUnknownFeeder = (world: BuildWorld, piece: BeltPiece, unknown: readonly Tile[]): boolean => {
    const { x, y } = world.entity(piece.entity_number)!.tiles[0];
    return unknown.some(at => Math.max(Math.abs(at.x - x), Math.abs(at.y - y)) <= UNKNOWN_FEEDER_REACH);
};


/** Where something in the build puts items on a belt, a lane at a time: the item, null where the flows do not know it */
export type LaneFeed = { piece: number; lane: PhysicalLane; item: ItemRef | null };

/** `source` is the entity that an inserter or a loader takes the items from, where one is known */
export type DirectFeed = { piece: BeltPiece; lanes: readonly PhysicalLane[]; source?: number };

/** The belt lane onto which a drill or a recycler puts what it makes: both where the lane is not known */
export function resultFeed(world: BuildWorld, drop: Point | null): DirectFeed | null {
    const piece = drop && world.piece(world.entityAt(tileOf(drop))?.entity_number ?? 0);
    if (!drop || !piece) return null;
    // A direct result has no inserter whose mirroring can resolve a drop on the centre line.
    const lane = world.laneOfDrop(drop, piece, false)?.line;
    return { piece, lanes: lane !== undefined && lane === world.laneOfDrop(drop, piece, true)?.line ? [lane] : PHYSICAL_LANES };
}

/** The belt lanes onto which an output loader puts items */
export function loaderFeed(world: BuildWorld, loader: PlacedEntity, type: string | undefined): DirectFeed | null {
    const ends = loader.placed && CARDINAL.includes(loader.direction) ? loaderEndsOf(world, loader) : null;
    if (ends === null || (world.piece(loader.entity_number)?.end ?? type) !== "output") return null;
    const piece = world.piece(world.entityAt(stepFrom(ends.front, loader.direction))?.entity_number ?? 0);
    const source = world.entityAt(stepFrom(ends.back, loader.direction, -1))?.entity_number;
    return piece ? { piece, lanes: loaderDropLanes(piece, loader.direction), source } : null;
}


/**
 * What puts items straight onto the belts other than an inserter whose drop is known: a drill, a recycler, a loader beside
 * a belt, and an inserter whose place of drop is not known. An entity with no game data is left out: most are electric poles
 */
export function directFeedsOf(
    world: BuildWorld, ends: BuildGeometry["ends"], reads: ReadonlyMap<number, BuildEntity>,
    resultDrop: (entity: PlacedEntity) => Point | null,
): DirectFeed[] {
    const feeds: DirectFeed[] = [];
    for (const end of ends) if (end.sink === null) for (const n of end.sink_candidates) {
        const piece = world.piece(n);
        if (piece !== undefined) feeds.push({ piece, lanes: PHYSICAL_LANES, source: end.source?.entity_number });
    }
    for (const entity of world.entities) {
        for (const feed of [resultFeed(world, resultDrop(entity)), loaderFeed(world, entity, endTypeOf(reads.get(entity.entity_number)))]) {
            if (feed !== null) feeds.push(feed);
        }
    }
    return feeds;
}


/**
 * The lanes that something reaches which the flows give no item for: a belt from outside the blueprint, a drill, a
 * recycler or a loader beside the belt, an entity with no game data, an inserter whose place or lane of drop is not known
 */
export function unprovenLanes(
    world: BuildWorld, geometry: BuildGeometry, reads: ReadonlyMap<number, BuildEntity>,
    resultDrop: (entity: PlacedEntity) => Point | null,
): ReadonlySet<string> {
    const unproven = new Set<string>();
    const seed = (piece: BeltPiece | undefined, lanes: readonly PhysicalLane[] = PHYSICAL_LANES) => {
        if (piece !== undefined) for (const lane of lanes) walkBeltLane(world, piece, lane, unproven, () => {});
    };
    const comesFromOutside = comesFromOutsideOf(world);
    const without_data = new Set(geometry.problems.map(problem => problem.entity_number));
    const unknown = world.entities.filter(e => e.prototype === null || without_data.has(e.entity_number)).map(e => tileOf(e.position));
    for (const piece of world.pieces) if (comesFromOutside(piece) || nearUnknownFeeder(world, piece, unknown)) seed(piece);
    for (const drop of geometry.drops) if (drop.line.value === null) seed(world.piece(drop.piece));
    for (const { piece, lanes } of directFeedsOf(world, geometry.ends, reads, resultDrop)) seed(piece, lanes);
    return unproven;
}


/** Finds open upstream paths without treating any possible in-paste feed as a source of a known item. */
export function outsideFeedPaths(
    world: BuildWorld, geometry: BuildGeometry, reads: ReadonlyMap<number, BuildEntity>,
    lines: BuildGeometry["lines"], resultDrop: (entity: PlacedEntity) => Point | null,
): ReadonlySet<string> {
    if (lines.length === 0) return new Set();
    const cars = geometry.vehicles.filter(vehicle => world.entity(vehicle.entity_number)?.prototype === "car");
    const holdsCar = (tile: Tile) => cars.some(car => car.box !== null && reaches(car.box, tile, 0));
    const protectedEntity = (n: number) => {
        const type = world.entity(n)?.prototype;
        return type === "logistic-container" || type === "car";
    };
    const protectedTile = (tile: Tile) => {
        const holder = world.entityAt(tile);
        return (holder !== undefined && protectedEntity(holder.entity_number)) || holdsCar(tile);
    };
    const protected_pieces = new Set<number>();
    const in_paste = new Set<string>();
    const seed = (piece: BeltPiece, lane: PhysicalLane | null) => {
        for (const l of lane === null ? PHYSICAL_LANES : [lane]) walkBeltLane(world, piece, l, in_paste, () => {});
    };

    const drop_by_arm = new Map(geometry.drops.map(drop => [drop.inserter, drop]));
    for (const end of geometry.ends) {
        if (end.source_candidates.some(protectedEntity)) for (const n of end.sink_candidates) protected_pieces.add(n);
        if (end.sink_candidates.some(protectedEntity)) for (const n of end.source_candidates) protected_pieces.add(n);
        for (const n of end.sink_candidates) {
            const piece = world.piece(n);
            if (piece === undefined) continue;
            const drop = drop_by_arm.get(end.inserter);
            const lane = drop?.piece === n ? drop.line.value
                : world.laneOfDrop(end.drop, piece, world.entity(end.inserter)?.mirror ?? false)?.line ?? null;
            seed(piece, lane === 1 || lane === 2 ? lane : null);
        }
    }

    for (const entity of world.entities) {
        const result = resultFeed(world, resultDrop(entity));
        for (const l of result?.lanes ?? []) seed(result!.piece, l);
        if (!entity.placed || !CARDINAL.includes(entity.direction)) continue;
        const loader = world.piece(entity.entity_number);
        const ends = loaderEndsOf(world, entity);
        if (ends === null) continue;
        const direction = entity.direction;
        const output = (loader?.end ?? endTypeOf(reads.get(entity.entity_number))) === "output";
        if (output) {
            const feed = loaderFeed(world, entity, "output");
            if (feed === null || feed.lanes.length === 0) continue;
            for (const l of feed.lanes) seed(feed.piece, l);
            if (protectedTile(stepFrom(ends.back, direction, -1))) protected_pieces.add(feed.piece.entity_number);
        } else if (protectedTile(stepFrom(ends.front, direction))) {
            const holder = world.entityAt(stepFrom(ends.back, direction, -1));
            const sender = holder && world.piece(holder.entity_number);
            if (sender?.direction === direction && (sender.kind === "belt" || sender.kind === "splitter"
                || (sender.kind === "underground" && sender.end === "output"))) protected_pieces.add(sender.entity_number);
        }
    }

    const incoming = new Map<string, PieceAndLane[]>();
    const mouths = new Set<number>();
    for (const piece of world.pieces) {
        const n = piece.entity_number;
        const tiles = world.entity(n)!.tiles;
        if (tiles.some(tile => CARDINAL.some(direction => protectedTile(stepFrom(tile, direction))))) protected_pieces.add(n);
        if ((piece.kind === "belt" && piece.shape === "straight")
            || (piece.kind === "underground" && piece.end === "input" && piece.partner !== null)) {
            const behind = stepFrom(tiles[0], piece.direction, -1);
            if (world.entityAt(behind) === undefined && !holdsCar(behind)) mouths.add(n);
        }
        for (const l of PHYSICAL_LANES) {
            for (const [next, next_lane] of nextLanes(world, piece, l)) {
                const key = laneKey(next.entity_number, next_lane);
                const list = incoming.get(key) ?? [];
                list.push([piece, l]);
                incoming.set(key, list);
            }
        }
    }

    const outside = new Set<string>();
    const isExposed = (starts: readonly number[], members: ReadonlySet<number>, lane: PhysicalLane): boolean => {
        const pending: PieceAndLane[] = starts.map(n => [world.piece(n)!, lane]);
        const seen = new Set<string>();
        let open = false;
        while (pending.length > 0) {
            const [piece, l] = pending.pop()!;
            const n = piece.entity_number;
            const key = laneKey(n, l);
            if (seen.has(key)) continue;
            seen.add(key);
            if (in_paste.has(key) || protected_pieces.has(n)) return false;
            const predecessors = incoming.get(key);
            if (predecessors === undefined) open ||= mouths.has(n);
            else pending.push(...predecessors);
        }
        if (!open) return false;
        // A feed after the last pickup still reaches the lane being answered. Stay on the question's line.
        const downstream = new Set<string>();
        let fed = false;
        for (const n of starts) walkBeltLane(world, world.piece(n)!, lane, downstream, (key, piece) => {
            if (!members.has(piece.entity_number)) return false;
            fed ||= in_paste.has(key);
            if (fed) return false;
        });
        return !fed;
    };
    for (const line of lines) {
        if (line.pickups.length === 0) continue;
        const starts = line.pickups.map(pickup => pickup.piece);
        const members = new Set(line.pieces);
        for (const l of PHYSICAL_LANES) if (isExposed(starts, members, l)) outside.add(`lane-item:${line.first}:${l}`);
    }
    return outside;
}
