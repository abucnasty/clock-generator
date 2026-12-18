/**
 * The flows of a pasted blueprint: which items stand on each lane of each belt line, which recipe each furnace and
 * recycler has, which item each buffer chest holds, which ore each mining drill mines and where it and each recycler
 * put what they make, and the questions that the blueprint cannot answer.
 *
 * `flowsOf` reads the world (`worldOf`), the geometry (`geometryOf`), the blueprint's own entities (for a recipe, a
 * filter, a mirror) and a narrow slice of the game data. It is pure and total: the same input gives the same flows,
 * every list is sorted by a stated key, and an entity or name it cannot read is a listed case, never a throw.
 *
 * Tiles, directions and lanes are as in `world.ts`.
 */
import type { BlueprintEntityRead } from "./blueprint-entities";
import { ITEM_QUALITIES, ItemMap, ItemSet, compareItems, isItemRef, itemRef, sameItem, type ItemQuality, type ItemRef } from "../data/item-ref";
import { soleFuelOf } from "./burner-fuels";
import type { BuildGeometry, InserterEnds } from "./geometry";
import type { LaneFeedConflict, LaneItemQuestionReason, MixedLaneCause, PasteFilterCause, RequesterBlocker } from "./outcome";
import { BeltPiece, BuildWorld, PlacedEntity, Point, PrototypeVector, Tile, prototypeVectorOf, tileOf, turnedVector } from "./world";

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
    /** Known conflicts on lanes retained in a section. */
    feed_conflicts?: ReadonlyMap<string, LaneFeedConflict>;
    /** Find external supply inserters the section cannot use. */
    find_section_supplies?: true;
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

export type OreStep = "set-recipe" | "next-machine" | "filters" | "setpoint" | "answered";

export type DrillFlow = {
    entity_number: number;
    name: string;
    target: TargetRef;
    /** The rule's step 1 candidates, sorted */
    candidates: ItemRef[];
    /** The ore, and the steps that gave it; null where the drill asks */
    ore: { item: ItemRef; steps: OreStep[] } | null;
};

export type LeftOutReason = "no-target" | "two-targets" | "onto-belt" | "no-ore-item" | "no-data";
export type LeftOutDrill = { entity_number: number; name: string; reason: LeftOutReason };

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
 * Whether a lane is settled empty: read as holding nothing beside a drop or an answered lane, with no question for it, no
 * wired circuit-recipe drop or other feed the flows cannot read reaching it, and no drill its line waits for
 */
export function laneSettledEmpty(flows: BuildFlows, line: number, lane: number): boolean {
    const flow = flows.lanes.find((l) => l.line === line && l.lane === lane);
    if (flow === undefined || flow.waiting || flow.items.length !== 0 || flow.source !== "other-lane" || flow.unread_drop === true || flow.unsettled === true) return false;
    return !flows.questions.some((q) => q.key === `lane-item:${line}:${lane}`);
}
/** The items an inserter that drops onto a belt can carry: its whitelist met with what its source gives; empty where nothing is known */
export type DropHand = { inserter: number; items: ItemRef[] };

// ---------------------------------------------------------------- small helpers

const SINK_TYPES: readonly string[] = ["assembling-machine", "furnace", "rocket-silo", "container", "logistic-container", "linked-container", "infinity-container", "car", "cargo-wagon"];
/** How far into the tile under a drop an entity's box has to reach for the drop to go into it: 12/256 of a tile */
const DROP_TILE_REACH = 12 / 256;
/** A list the data should hold: a value that is no list (the data's empty recipe holds an empty object) reads as empty */
const listOf = <T>(value: readonly T[] | undefined | null): readonly T[] => (Array.isArray(value) ? value : []);
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sortedOf = (set: ItemSet): ItemRef[] => [...set].sort(compareItems);
const own = <T>(record: Readonly<Record<string, T>>, key: string): T | undefined => (Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined);
const intersect = (a: ItemSet, b: ItemSet): ItemSet => new ItemSet([...a].filter((x) => b.has(x)));

/** Whether a convex polygon reaches into the tile by `reach` on every side (a box that touches the edge of that area counts) */
function reaches(polygon: readonly Point[], tile: Tile, reach: number): boolean {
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

type Tag = "infinity-loader" | "drop-lane-outside-pin";
type Found = { how: RecipeHow; recipe: string; via?: ItemRef; quality?: ItemQuality };

export function decodedItemRef(item: string, quality: string): ItemRef | undefined {
    const known = ITEM_QUALITIES.find(value => value === quality);
    return known === undefined || item === "" || item.includes("/") ? undefined : itemRef(item, known);
}

const laneKey = (piece: number, lane: number) => `${piece}:${lane}`;

/** The drill (or recycler) rule's result for one drill, before any answer */
type DrillRule = {
    entity_number: number;
    name: string;
    target: TargetRef | null;
    left_out: LeftOutReason | null;
    /** Step 1: the item results of the resources the drill can mine */
    candidates: ItemSet;
    /** The candidates that the rule's step 2 or 3 leaves */
    final: ItemSet;
    steps: OreStep[];
};

type SectionSupplies = { unused: number[]; unlinked: number[] };

/**
 * What one run of the fixed point gives, with the answers applied. `fills`: by question key, the lane that no drop or
 * loader feeds and one item is left for, once the other lane of its line is answered
 */
type Solved = {
    flows: BuildFlows;
    fills: ReadonlyMap<string, ItemRef>;
    conflicts: ReadonlyMap<string, LaneFeedConflict>;
    internalItems: () => ItemSet;
    sectionSupplies: () => SectionSupplies;
    mixed_lanes: MixedLaneCause[];
    silo_filter_mismatch?: number;
};

interface InserterFilter {
    items: ItemRef[];
    blacklist: boolean;
    missing_item: boolean;
    causes: PasteFilterCause[];
}

export function resolveInserterFilters(
    entities: readonly BlueprintEntityRead[],
    edits?: Readonly<Record<number, readonly ItemRef[]>>,
): ReadonlyMap<number, InserterFilter> {
    const resolved = new Map<number, InserterFilter>();
    for (const e of entities) {
        if (resolved.has(e.entity_number)) continue;
        const saved = e.use_filters ? [...e.filters].sort((a, b) => a.index - b.index) : [];
        const edited = e.control_behavior?.circuit_set_filters === true ? edits?.[e.entity_number] : undefined;
        const mode = e.filter_mode === "blacklist" ? "blacklist" : "whitelist";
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

function requestsOf(chest: BlueprintEntityRead, item_names: ReadonlySet<string>): ItemSet | RequesterBlocker {
    const entity_number = chest.entity_number;
    if (chest.wired && chest.control_behavior?.set_requests === true) return { entity_number, reason: "circuit" };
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

const PHYSICAL_LANES = [1, 2] as const;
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
export function allowsSplitterFeed(piece: BeltPiece, read: BlueprintEntityRead | undefined): boolean {
    const splitter = piece.splitter;
    return splitter === null || (piece.name === "turbo-splitter" && splitter.input_priority === "none"
        && splitter.output_priority === "none" && read?.filter === undefined);
}

/** At a merge fed from both sides, the outlet's lanes give both branches a common order. */
function mergedOutlet(world: BuildWorld, line: BuildGeometry["lines"][number]): number | undefined {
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

/** Visits each downstream lane once, in the order of the belt graph. */
function walkBeltLane(
    world: BuildWorld, start: BeltPiece, lane: number, seen: Set<string>,
    visit: (key: string, piece: BeltPiece, lane: number) => void | false,
): void {
    const pending: [BeltPiece, number][] = [[start, lane]];
    while (pending.length > 0) {
        const [piece, l] = pending.pop()!;
        const key = laneKey(piece.entity_number, l);
        if (seen.has(key)) continue;
        seen.add(key);
        if (visit(key, piece, l) === false) continue;
        pending.push(...nextLanes(world, piece, l).reverse());
    }
}

const CARDINAL = [0, 4, 8, 12];
function stepFrom(tile: Tile, direction: number, distance = 1): Tile {
    const offset = turnedVector({ x: 0, y: -distance }, direction);
    return { x: tile.x + offset.x, y: tile.y + offset.y };
}

/** A loader can push into this port under the same direction rules used for belts in world.ts. */
function loaderDropLanes(piece: BeltPiece, direction: number): readonly PhysicalLane[] {
    const inline = piece.direction === direction;
    const opposite = (piece.direction + 8) % 16 === direction;
    if (piece.kind === "splitter") return inline ? PHYSICAL_LANES : [];
    if (piece.kind === "loader" || opposite) return [];
    if (inline) return piece.kind === "underground" && piece.end === "output" ? [] : PHYSICAL_LANES;
    // A belt's only input from the side would make a curve, which carries both lanes.
    if (piece.kind === "belt" && piece.inputs.length === 0) return PHYSICAL_LANES;
    return [direction === (piece.direction + 4) % 16 ? 1 : 2];
}

/** Finds open upstream paths without treating any possible in-paste feed as a source of a known item. */
function outsideFeedPaths(
    world: BuildWorld, geometry: BuildGeometry, reads: ReadonlyMap<number, BlueprintEntityRead>,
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
        const drop = resultDrop(entity);
        if (drop !== null) {
            const holder = world.entityAt(tileOf(drop));
            const piece = holder && world.piece(holder.entity_number);
            if (piece) {
                // A direct result has no inserter whose mirroring can resolve a drop on the centre line.
                const lane = world.laneOfDrop(drop, piece, false)?.line;
                seed(piece, lane !== undefined && lane === world.laneOfDrop(drop, piece, true)?.line ? lane : null);
            }
        }
        if (!entity.placed || !CARDINAL.includes(entity.direction)) continue;
        const loader = world.piece(entity.entity_number);
        // A one-tile loader has a footprint and direction, but the belt graph has no piece for it.
        const ends = loader?.loader ?? (entity.prototype === "loader-1x1" ? { front: entity.tiles[0], back: entity.tiles[0] } : null);
        if (ends === null) continue;
        const direction = entity.direction;
        const output = (loader?.end ?? reads.get(entity.entity_number)?.type) === "output";
        if (output) {
            const holder = world.entityAt(stepFrom(ends.front, direction));
            const receiver = holder && world.piece(holder.entity_number);
            if (!receiver) continue;
            const incoming = loaderDropLanes(receiver, direction);
            if (incoming.length === 0) continue;
            for (const l of incoming) seed(receiver, l);
            if (protectedTile(stepFrom(ends.back, direction, -1))) protected_pieces.add(receiver.entity_number);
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

export function flowsOf(
    world: BuildWorld,
    geometry: BuildGeometry,
    entities: readonly BlueprintEntityRead[],
    inputs: FlowsInputs,
    data: FlowsData,
    filters = resolveInserterFilters(entities),
): BuildFlows & {
    internal_items: ItemSet;
    requester_blockers: RequesterBlocker[];
    outside_feed_keys: ReadonlySet<string>;
    mixed_lanes: MixedLaneCause[];
    silo_filter_mismatch?: number;
    section_supplies?: SectionSupplies;
} {
    const reads = new Map<number, BlueprintEntityRead>();
    for (const e of entities) if (!reads.has(e.entity_number)) reads.set(e.entity_number, e);
    const answers = inputs.answers;
    const setpoint = inputs.setpoint?.item ?? null;

    const protoOf = (n: number): string | null => {
        const placed = world.entity(n);
        return placed ? (placed.prototype ?? own(data.entity_types, placed.name) ?? null) : null;
    };
    const isItem = (entry: FlowsEntry<unknown>) => entry.type === undefined || entry.type === "item";
    const itemsOf = (recipe: string, field: "ingredients" | "results", quality?: ItemQuality): ItemSet => {
        const row = quality === undefined || quality === "normal" || !data.recipeForQuality
            ? own(data.recipes, recipe) : data.recipeForQuality(recipe, quality);
        const entries: readonly FlowsEntry<string | ItemRef>[] | undefined = row?.[field];
        return new ItemSet(listOf(entries).filter(isItem).map(({ name }) => isItemRef(name) ? name : itemRef(name)));
    };

    // ------------------------------------------------------------ circuits, filters and recipes in the blueprint
    const circuit_set: CircuitSet[] = [];
    for (const e of [...reads.values()].sort((a, b) => a.entity_number - b.entity_number)) {
        const wired = e.wired === true;
        if (e.control_behavior?.set_recipe === true) circuit_set.push({ entity_number: e.entity_number, sets: "recipe", wired });
        if (e.control_behavior?.circuit_set_filters === true) circuit_set.push({ entity_number: e.entity_number, sets: "filters", wired });
    }
    // a machine whose recipe a wired circuit sets: what it makes is the circuit's, which the blueprint cannot show
    const circuit_recipe = new Set(circuit_set.filter((c) => c.sets === "recipe" && c.wired).map((c) => c.entity_number));
    /** An inserter's explicit whitelist, if it has one */
    const whitelist = (n: number): ItemSet | null => {
        const filter = filters.get(n);
        return filter?.items.length && !filter.blacklist ? new ItemSet(filter.items) : null;
    };
    const lets = (ins: { n: number }, item: ItemRef): boolean => filterLetsThrough(filters.get(ins.n), item);
    const infinityFilters = (n: number): ItemSet => new ItemSet((reads.get(n)?.infinity?.filters ?? []).flatMap(f => {
        const key = decodedItemRef(f.item, f.quality);
        return key === undefined ? [] : [key];
    }));
    /** The slot filters of a chest: a wagon's or a car's `inventory.filters` (no `use_filters`) and an infinity chest's */
    const slotFilters = (n: number): ItemSet => {
        const set = infinityFilters(n);
        for (const f of reads.get(n)?.inventory?.filters ?? []) {
            if (f.item === undefined || (f.comparator ?? "=") !== "=") continue;
            const key = decodedItemRef(f.item, f.quality);
            if (key !== undefined) set.add(key);
        }
        return set;
    };
    const blueprint_recipes = new Map<number, Found>();
    for (const e of world.entities) {
        if (e.kind !== "machine" && e.prototype !== "rocket-silo") continue;
        const read = reads.get(e.entity_number);
        const recipe = read?.recipe;
        if (recipe === undefined || recipe === "" || circuit_recipe.has(e.entity_number)) continue;
        const quality = ITEM_QUALITIES.find(value => value === read?.recipe_quality) ?? "normal";
        blueprint_recipes.set(e.entity_number, { recipe, how: "blueprint", ...(quality !== "normal" && { quality }) });
    }

    const categoriesOf = (machine: string): Set<string> => new Set(listOf(own(data.crafting_machines, machine)?.crafting_categories));
    /** The recipes of a machine's crafting categories whose one item ingredient is `item` */
    const furnaceRecipes = (machine: string, item: ItemRef): string[] => {
        const categories = categoriesOf(machine);
        const found: string[] = [];
        for (const [name, recipe] of Object.entries(data.recipes)) {
            if (!listOf(recipe.categories).some((c) => categories.has(c))) continue;
            const ingredients = listOf(recipe.ingredients).filter(isItem).map((x) => x.name);
            if (ingredients.length === 1 && ingredients[0] === item.name
                && itemsOf(name, "ingredients", item.quality).has(item)) found.push(name);
        }
        return found;
    };

    /** A furnace that places its results itself (a recycler) */
    const isRecycler = (name: string) => own(data.crafting_machines, name)?.vector_to_place_result !== undefined;
    const smelters = world.entities.filter((e) => e.kind === "machine" && e.prototype === "furnace" && !isRecycler(e.name));

    // ------------------------------------------------------------ inserters and their ends
    type Inserter = { n: number; pickup: Point; drop: Point; source: InserterEnds["source"]; sink: InserterEnds["sink"]; mirror: boolean };
    // An arm at a machine whose recipe a wired circuit sets is left out. Its drop can still prompt a question on a line the build uses.
    const atCircuitRecipe = (end: InserterEnds["source"]) => end !== null && end.target === "machine" && circuit_recipe.has(end.entity_number);
    const inserters: Inserter[] = geometry.ends.filter((end) => !atCircuitRecipe(end.source) && !atCircuitRecipe(end.sink)).map((end) => ({
        n: end.inserter,
        pickup: end.pickup,
        drop: end.drop,
        source: end.source,
        sink: end.sink,
        mirror: world.entity(end.inserter)?.mirror ?? false,
    }));
    const drop_basis = new Map(geometry.drops.map((d) => [d.inserter, d.line.basis]));
    const wired_arms = new Set(geometry.ends.filter((end) => atCircuitRecipe(end.source)).map((end) => end.inserter));

    // ------------------------------------------------------------ where a drill and a recycler put what they make
    const sinksAt = (point: Point): { sinks: number[]; belt: boolean } => {
        const tile = tileOf(point);
        const found = new Set<number>();
        const holder = world.entityAt(tile);
        if (holder && holder.placed && holder.prototype !== null && SINK_TYPES.includes(holder.prototype)) found.add(holder.entity_number);
        for (const v of geometry.vehicles) {
            const prototype = protoOf(v.entity_number);
            if (v.box && prototype !== null && SINK_TYPES.includes(prototype) && reaches(v.box, tile, DROP_TILE_REACH)) found.add(v.entity_number);
        }
        return { sinks: [...found].sort((a, b) => a - b), belt: holder?.kind === "belt" };
    };
    /** The drop position of a drill or a recycler: its position plus its vector, x negated when mirrored, turned, on the game's grid */
    const dropOf = (e: PlacedEntity, vector: FlowsVector | undefined): Point | null => {
        const v = prototypeVectorOf(vector);
        if (!v || ![0, 4, 8, 12].includes(e.direction)) return null;
        const t = turnedVector({ x: e.mirror ? -v.x : v.x, y: v.y }, e.direction);
        return { x: e.position.x + t.x, y: e.position.y + t.y };
    };
    const targetKindOf = (n: number): "machine" | "chest" => (world.entity(n)?.kind === "machine" ? "machine" : "chest");

    // ------------------------------------------------------------ the drill rule (steps 1 to 4)
    const step1 = (drill: string): ItemSet => {
        const categories = new Set(listOf(own(data.mining_drills, drill)?.resource_categories));
        const out = new ItemSet();
        for (const resource of Object.values(data.resources)) {
            if (!categories.has(resource.category ?? "basic-solid")) continue;
            if (typeof resource.minable?.result === "string") out.add(itemRef(resource.minable.result));
            for (const r of listOf(resource.minable?.results)) if (isItem(r)) out.add(itemRef(r.name));
        }
        return out;
    };
    /** A furnace or recycler: the candidates that are the one item ingredient of a recipe of its categories with an item of `itemset` among its results */
    const furnaceForm = (candidates: ItemSet, machine: string, itemset: ItemSet): ItemSet => {
        const out = new ItemSet();
        if (itemset.size === 0) return out;
        const categories = categoriesOf(machine);
        for (const recipe of Object.values(data.recipes)) {
            if (!listOf(recipe.categories).some((c) => categories.has(c))) continue;
            const ingredients = listOf(recipe.ingredients).filter(isItem).map((x) => x.name);
            if (ingredients.length === 1 && candidates.has(itemRef(ingredients[0])) && listOf(recipe.results).filter(isItem).some((r) => itemset.has(itemRef(r.name)))) out.add(itemRef(ingredients[0]));
        }
        return out;
    };
    const settle = (name: string, target: number): { candidates: ItemSet; final: ItemSet; steps: OreStep[] } => {
        const candidates = step1(name);
        const placed = world.entity(target)!;
        const recipe = blueprint_recipes.get(target);
        if (placed.kind === "machine" && recipe !== undefined) {
            return { candidates, final: intersect(candidates, itemsOf(recipe.recipe, "ingredients", recipe.quality)), steps: ["set-recipe"] };
        }
        const is_furnace = placed.prototype === "furnace";
        if (placed.kind === "machine" && !is_furnace) return { candidates, final: new ItemSet(), steps: [] };
        const next_machine = new ItemSet();
        const filters = new ItemSet();
        for (const ins of inserters) {
            if (ins.source?.entity_number !== target) continue;
            const wl = whitelist(ins.n);
            if (wl) for (const x of wl) filters.add(x);
            const sink = ins.sink;
            const sink_recipe = sink && sink.target === "machine" ? blueprint_recipes.get(sink.entity_number) : undefined;
            if (sink_recipe !== undefined) {
                const ingredients = itemsOf(sink_recipe.recipe, "ingredients", sink_recipe.quality);
                for (const x of wl ? intersect(ingredients, wl) : ingredients) next_machine.add(x);
            }
            if (sink && sink.target === "chest") for (const x of slotFilters(sink.entity_number)) filters.add(x);
        }
        if (placed.kind === "chest") for (const x of slotFilters(target)) filters.add(x);
        const sources: [OreStep, ItemSet][] = [
            ["next-machine", next_machine],
            ["filters", filters],
            ["setpoint", setpoint === null ? new ItemSet() : new ItemSet([setpoint])],
        ];
        const per: [OreStep, ItemSet][] = sources.map(([step, set]) => [step, placed.kind === "machine" ? furnaceForm(candidates, placed.name, set) : intersect(candidates, set)]);
        const given = per.filter(([, set]) => set.size > 0);
        const final = given.length === 0 ? new ItemSet() : given.map(([, set]) => set).reduce((a, b) => intersect(a, b));
        return { candidates, final, steps: given.map(([step]) => step) };
    };

    const drill_rules: DrillRule[] = [];
    for (const e of world.entities) {
        if (e.prototype !== "mining-drill") continue;
        const row = own(data.mining_drills, e.name);
        const base = { entity_number: e.entity_number, name: e.name, target: null as TargetRef | null, candidates: new ItemSet(), final: new ItemSet(), steps: [] as OreStep[] };
        if (!row) {
            drill_rules.push({ ...base, left_out: "no-data" });
            continue;
        }
        const candidates = step1(e.name);
        if (candidates.size === 0) {
            drill_rules.push({ ...base, left_out: "no-ore-item" });
            continue;
        }
        const drop = dropOf(e, row.vector_to_place_result);
        if (!drop) {
            drill_rules.push({ ...base, candidates, left_out: "no-target" });
            continue;
        }
        const { sinks, belt } = sinksAt(drop);
        if (sinks.length !== 1) {
            drill_rules.push({ ...base, candidates, left_out: sinks.length > 1 ? "two-targets" : belt ? "onto-belt" : "no-target" });
            continue;
        }
        const settled = settle(e.name, sinks[0]);
        drill_rules.push({ ...base, candidates, final: settled.final, steps: settled.steps, target: { kind: targetKindOf(sinks[0]), entity_number: sinks[0] }, left_out: null });
    }

    const recyclers: RecyclerFlow[] = [];
    for (const e of world.entities) {
        if (e.prototype !== "furnace") continue;
        const vector = own(data.crafting_machines, e.name)?.vector_to_place_result;
        if (vector === undefined) continue;
        const drop = dropOf(e, vector);
        if (!drop) {
            recyclers.push({ entity_number: e.entity_number, mirrored: e.mirror, target: null, reason: "no-data" });
            continue;
        }
        const { sinks } = sinksAt(drop);
        recyclers.push({
            entity_number: e.entity_number,
            mirrored: e.mirror,
            target: sinks.length === 1 ? { kind: targetKindOf(sinks[0]), entity_number: sinks[0] } : null,
            reason: sinks.length === 1 ? null : sinks.length > 1 ? "two-targets" : "no-target",
        });
    }

    // Read inbound topology before filters can erase an incoming item route.
    const incoming = new Set([
        ...geometry.ends.flatMap(end => end.sink?.target === "chest" ? [end.sink.entity_number] : []),
        ...[...drill_rules, ...recyclers].flatMap(row => row.target?.kind === "chest" ? [row.target.entity_number] : []),
        ...world.pieces.flatMap(piece => piece.kind === "loader" && piece.end === "input" && piece.loader?.chest != null ? [piece.loader.chest] : []),
    ]);
    const requester_pickups = new Set(geometry.ends.flatMap(end => end.source?.target === "chest" ? [end.source.entity_number] : []));
    const routed_requesters = new Set(inserters.flatMap(ins => ins.source?.target === "chest" && ins.sink !== null ? [ins.source.entity_number] : []));
    const item_names = new Set(data.items);
    const requester_stock = new Map<number, ItemSet>();
    const requester_blockers: RequesterBlocker[] = [];
    for (const n of [...requester_pickups].sort((a, b) => a - b)) {
        const chest = reads.get(n);
        if (chest?.name !== "requester-chest" || protoOf(n) !== "logistic-container") continue;
        const requested = inputs.requester_blockers?.get(n) ?? requestsOf(chest, item_names);
        const has_incoming = incoming.has(n);
        // A requester with no active requests can still act as an ordinary chest on an incoming route.
        if (requested instanceof ItemSet && requested.size === 0 && has_incoming) continue;
        const blocker: RequesterBlocker | undefined = requested instanceof ItemSet
            ? (has_incoming ? { entity_number: n, reason: "incoming" } : undefined)
            : requested;
        if (blocker && routed_requesters.has(n)) requester_blockers.push(blocker);
        requester_stock.set(n, !blocker && requested instanceof ItemSet ? requested : new ItemSet());
    }
    const requesterPickup = (ins: Inserter) => ins.source?.target === "chest" && requester_stock.has(ins.source.entity_number);

    // ------------------------------------------------------------ the lines that inserters touch
    const line_of_piece = new Map<number, number>();
    for (const line of geometry.lines) for (const p of line.pieces) line_of_piece.set(p, line.first);
    const touched = new Set<number>();
    for (const ins of inserters) {
        for (const end of [ins.source, ins.sink]) {
            if (end && end.target === "belt") {
                const line = line_of_piece.get(end.entity_number);
                if (line !== undefined) touched.add(line);
            }
        }
    }
    const read_lines = geometry.lines.filter((l) => touched.has(l.first));
    const outlet_of = new Map(read_lines.map(line => [line.first, mergedOutlet(world, line)]));
    const laneReadPieces = (line: BuildGeometry["lines"][number]) => {
        const outlet = outlet_of.get(line.first);
        return outlet === undefined ? line.pieces : [outlet];
    };
    const drop_lane_at_outlet = new Map<number, 1 | 2>();
    for (const drop of geometry.drops) {
        const line = line_of_piece.get(drop.piece);
        const outlet = outlet_of.get(line ?? -1);
        if (outlet === undefined || drop.line.value === null) continue;
        walkBeltLane(world, world.piece(drop.piece)!, drop.line.value, new Set(), (_, piece, lane) => {
            if (line_of_piece.get(piece.entity_number) !== line) return false;
            if (piece.entity_number !== outlet) return;
            if ((lane === 1 || lane === 2) && lane !== drop.line.value) drop_lane_at_outlet.set(drop.inserter, lane);
            return false;
        });
    }
    const line_takers = new Map<number, Inserter[]>();
    const fuel_takers = new Map<number, { piece: number; fuels: ItemRef[] }[]>();
    for (const ins of inserters) {
        if (ins.source?.target !== "belt") continue;
        const piece = ins.source.entity_number;
        const line = line_of_piece.get(piece);
        if (line === undefined) continue;
        const takers = line_takers.get(line) ?? [];
        takers.push(ins);
        line_takers.set(line, takers);
        if (ins.sink?.target !== "machine") continue;
        const fuels = allowedBurnerFuels(listOf(own(data.crafting_machines, ins.sink.name)?.burner_fuels), filters.get(ins.n));
        if (fuels.length === 0) continue;
        const fuel = fuel_takers.get(line) ?? [];
        fuel.push({ piece, fuels });
        fuel_takers.set(line, fuel);
    }

    const walkLane = (piece: BeltPiece, lane: number, seen: Set<string>, visit: (key: string, piece: BeltPiece) => void | false) =>
        walkBeltLane(world, piece, lane, seen, visit);

    const outside_paths = inputs.outside_feed_keys ?? outsideFeedPaths(world, geometry, reads, read_lines, (entity) => {
        const vector = entity.prototype === "mining-drill" ? own(data.mining_drills, entity.name)?.vector_to_place_result
            : entity.prototype === "furnace" ? own(data.crafting_machines, entity.name)?.vector_to_place_result : undefined;
        return dropOf(entity, vector);
    });

    const silo_takers = inserters.filter(ins => ins.source?.target === "belt" && ins.sink?.target === "chest"
        && protoOf(ins.sink.entity_number) === "rocket-silo");
    // A wired recipe leaves the drop's item unknown on every lane it reaches, including on its own line.
    const wired_reach = new Set<string>();
    const wired_reach_other = new Set<string>();
    for (const d of geometry.drops) {
        const piece = world.piece(d.piece);
        if (!wired_arms.has(d.inserter) || piece === undefined || d.line.value === null) continue;
        const from_line = line_of_piece.get(d.piece);
        walkLane(piece, d.line.value, new Set(), (key, reached) => {
            wired_reach.add(key);
            if (line_of_piece.get(reached.entity_number) !== from_line) wired_reach_other.add(key);
        });
    }

    // ------------------------------------------------------------ one run of the fixed point, with the answers given so far
    // an infinity chest with removal off and no filter row that an inserter from a belt drops into: a chest of the one item
    // its feeds bring it, as the engine reads such a chest (config/belt-buffer.ts)
    const belt_chests = world.entities.filter((e) => e.kind === "chest" && protoOf(e.entity_number) === "infinity-container"
        && reads.get(e.entity_number)?.infinity?.remove_unfiltered_items !== true && infinityFilters(e.entity_number).size === 0
        && inserters.some((ins) => ins.sink?.target === "chest" && ins.sink.entity_number === e.entity_number && ins.source !== null && world.piece(ins.source.entity_number) !== undefined))
        .map((e) => e.entity_number);

    const belt_chest_set = new Set(belt_chests);

    /**
     * One run of the fixed point. `barred` holds the belt-fed infinity chests whose one item a later feed broke in an
     * earlier run, or a lane of whose belts is still asked: they give no item.
     */
    function solve(applied: ReadonlyMap<string, ItemRef | null>, filled: ReadonlyMap<string, ItemRef>, rejected: ReadonlyMap<string, LaneFeedConflict>,
        barred: ReadonlySet<number> = new Set()): Solved {
        const recipe = new Map<number, Found>();
        // the item of each belt-fed infinity chest, once the fixed point has settled with every feed of it known and one item
        const latched = new Map<number, ItemRef>();
        // the belt-fed infinity chests settled with no item: two or more items reach them, or their feeds stay unknown or
        // bring none once nothing else changes. Their takers' whitelists choose, as for any chest whose items are not known
        const itemless = new Set<number>(barred);
        /** An inserter out of a belt-fed infinity chest not yet settled: nothing is read from it until the chest is */
        const waitsOnChest = (ins: Inserter): boolean => ins.source?.target === "chest" && belt_chest_set.has(ins.source.entity_number)
            && !latched.has(ins.source.entity_number) && !itemless.has(ins.source.entity_number);
        const lane = new Map<string, ItemSet>();
        // What drops and loaders put on each lane. Local answers and inferred items are separate.
        const dropped = new Map<string, ItemSet>();
        const proven_feeds = new Map<string, ItemSet>();
        const known_feeds = new Map<string, ItemMap<LaneFeedConflict>>();
        const rememberFeed = (key: string, item: ItemRef, source: LaneFeedConflict["source"], entity_number: number) => {
            const feeds = known_feeds.get(key) ?? new ItemMap<LaneFeedConflict>();
            if (!feeds.has(item)) feeds.set(item, { item, source, entity_number });
            known_feeds.set(key, feeds);
        };
        const chest = new Map<number, ItemSet>();
        const tags = new Map<string, Set<Tag>>();
        let changes = 0;
        const grow = (set: ItemSet, items: Iterable<ItemRef>) => {
            for (const x of items) {
                if (!set.has(x)) {
                    set.add(x);
                    changes += 1;
                }
            }
        };
        const chestSet = (n: number) => {
            let set = chest.get(n);
            if (!set) chest.set(n, (set = new ItemSet()));
            return set;
        };
        const laneSet = (key: string) => {
            let set = lane.get(key);
            if (!set) lane.set(key, (set = new ItemSet()));
            return set;
        };
        const tag = (key: string, value: Tag) => {
            let set = tags.get(key);
            if (!set) tags.set(key, (set = new Set()));
            if (!set.has(value)) {
                set.add(value);
                changes += 1;
            }
        };

        for (const [n, r] of blueprint_recipes) recipe.set(n, r);

        // a drill's ore: by the rule or by an answer
        const ore_of = new Map<number, { item: ItemRef; steps: OreStep[] }>();
        for (const d of drill_rules) {
            if (d.target === null) continue;
            const answer = applied.get(`drill-ore:${d.entity_number}`);
            if (answer !== undefined && answer !== null) ore_of.set(d.entity_number, { item: answer, steps: ["answered"] });
            else if (d.final.size === 1) ore_of.set(d.entity_number, { item: [...d.final][0], steps: d.steps });
        }
        for (const d of drill_rules) {
            const ore = ore_of.get(d.entity_number);
            if (d.target === null || !ore) continue;
            const target = world.entity(d.target.entity_number)!;
            if (target.prototype === "furnace") {
                const found = furnaceRecipes(target.name, ore.item);
                if (found.length === 1 && !recipe.has(target.entity_number)) recipe.set(target.entity_number, { how: "ore", recipe: found[0], via: ore.item });
            } else if (target.kind === "chest") {
                if (!requester_stock.has(target.entity_number)) grow(chestSet(target.entity_number), [ore.item]);
            }
        }

        // an answered lane, and a filled one, goes onto the pieces its line is read at
        for (const line of geometry.lines) {
            for (const l of [1, 2] as const) {
                const key = `lane-item:${line.first}:${l}`;
                const answer = applied.has(key) ? applied.get(key) : filled.get(key);
                if (answer === undefined || answer === null) continue;
                const at = line.pickups.length > 0 ? line.pickups.map((p) => p.piece) : line.pieces;
                for (const p of at) grow(laneSet(laneKey(p, l)), [answer]);
                if (!applied.has(`lane-item:${line.first}:${l}`) || fuel_takers.size === 0) continue;
                // An answer can be evidence for another line only along its downstream route.
                const seen = new Set<string>();
                for (const n of line.pieces) {
                    const piece = world.piece(n);
                    if (!piece) continue;
                    walkLane(piece, l, seen, (key, reached) => {
                        const reached_line = line_of_piece.get(reached.entity_number);
                        if (reached_line !== undefined && reached_line !== line.first && fuel_takers.has(reached_line)) {
                            grow(laneSet(key), [answer]);
                            rememberFeed(key, answer, "belt", line.first);
                        }
                    });
                }
            }
        }

        const products = (n: number): ItemSet | null => {
            const r = recipe.get(n);
            return r ? itemsOf(r.recipe, "results", r.quality) : null;
        };
        const ingredients = (n: number): ItemSet | null => {
            const r = recipe.get(n);
            return r ? itemsOf(r.recipe, "ingredients", r.quality) : null;
        };
        const beltItems = (n: number): ItemSet | null => {
            const set = new ItemSet();
            for (const l of [1, 2]) for (const x of lane.get(laneKey(n, l)) ?? []) set.add(x);
            return set.size > 0 ? set : null;
        };
        const sourceItems = (ins: Inserter): ItemSet | null => {
            const src = ins.source;
            if (!src) return null;
            if (src.target === "machine") return products(src.entity_number);
            if (src.target === "chest") {
                const requested = requester_stock.get(src.entity_number);
                if (requested !== undefined) return new ItemSet([...requested].filter(item => lets(ins, item)));
                if (protoOf(src.entity_number) === "infinity-container") {
                    const f = infinityFilters(src.entity_number);
                    if (f.size > 0) return f;
                    // a belt-fed one gives its item only to an inserter whose filters let it through
                    const item = latched.get(src.entity_number);
                    return item === undefined ? null : new ItemSet(lets(ins, item) ? [item] : []);
                }
                const slots = slotFilters(src.entity_number);
                return slots.size > 0 ? slots : chest.get(src.entity_number) ?? null;
            }
            return world.piece(src.entity_number) ? beltItems(src.entity_number) : null;
        };
        /**
         * What an inserter that takes from no belt brings: what its source is known to hold, past its filters. Null where
         * that is not known: its source's items are not known, or its source is a plain chest,
         * a car or a wagon (what such a chest holds is read from its takers' whitelists, which a whitelist alone would then
         * make known)
         */
        const feedOf = (ins: Inserter): ItemSet | null => {
            const src = ins.source;
            if (src === null || (src.target === "chest" && protoOf(src.entity_number) !== "infinity-container")) return null;
            const holds = sourceItems(ins);
            return holds === null ? null : new ItemSet([...holds].filter((x) => lets(ins, x)));
        };
        /**
         * Whether an inserter moves nothing: its source is no belt and no wired circuit-recipe machine, and its filters
         * let none of the source's known items through
         */
        const movesNothing = (ins: Inserter): boolean => ins.source !== null && world.piece(ins.source.entity_number) === undefined
            && !wired_arms.has(ins.n) && feedOf(ins)?.size === 0;
        /** The inserters that take from a belt into a belt-fed infinity chest */
        const beltArmsInto = (n: number): Inserter[] => inserters.filter((ins) => ins.sink?.target === "chest" && ins.sink.entity_number === n
            && ins.source !== null && world.piece(ins.source.entity_number) !== undefined);
        /**
         * The one item of a belt-fed infinity chest: what its belt pickups bring it past each one's filters, as the engine
         * reads the chest (config/belt-buffer.ts), and what anything else puts into it. `unknown` while a feed's items are
         * not known; `none` where the pickups bring no item or two or more, or another feed brings another item.
         */
        const beltChestItem = (n: number): { kind: "item"; item: ItemRef } | { kind: "none" } | { kind: "unknown" } => {
            const items = new ItemSet();
            for (const ins of beltArmsInto(n)) {
                const from = beltItems(ins.source!.entity_number);
                if (from === null) return { kind: "unknown" };
                for (const x of from) if (lets(ins, x)) items.add(x);
            }
            // an arm at a wired circuit-recipe machine that drops into the chest brings what the blueprint cannot show
            if (geometry.ends.some((end) => wired_arms.has(end.inserter) && end.sink?.target === "chest" && end.sink.entity_number === n)) return { kind: "unknown" };
            const others = new ItemSet();
            for (const ins of inserters) {
                if (ins.sink?.target !== "chest" || ins.sink.entity_number !== n || ins.source === null || world.piece(ins.source.entity_number) !== undefined) continue;
                const brings = feedOf(ins);
                if (brings === null) return { kind: "unknown" };
                for (const x of brings) others.add(x);
            }
            for (const d of drill_rules) {
                if (d.target?.entity_number !== n) continue;
                const ore = ore_of.get(d.entity_number);
                if (ore === undefined) return { kind: "unknown" };
                others.add(ore.item);
            }
            if (items.size >= 2 || (items.size === 1 && [...others].some((x) => !items.has(x)))) return { kind: "none" };
            return items.size === 1 ? { kind: "item", item: [...items][0] } : { kind: "unknown" };
        };
        const sinkAccepts = (ins: Inserter): ItemSet | null => {
            if (ins.sink?.target !== "machine") return null;
            const need = ingredients(ins.sink.entity_number);
            if (need === null || !requesterPickup(ins)) return need;
            const fuels = listOf(own(data.crafting_machines, ins.sink.name)?.burner_fuels);
            const fuel = soleFuelOf(fuels, need);
            if (fuel !== null) need.add(fuel);
            return need;
        };
        /** What an inserter's hand can hold: its whitelist, its source's items and its sink's ingredients met, past a blacklist too */
        const handItems = (ins: Inserter): ItemSet | null => {
            if (waitsOnChest(ins)) return null;
            let candidates: ItemSet | null = null;
            const from_requester = requesterPickup(ins);
            for (const part of [from_requester ? null : whitelist(ins.n), sourceItems(ins), sinkAccepts(ins)]) {
                if (part === null) continue;
                candidates = candidates === null ? new ItemSet(part) : intersect(candidates, part);
            }
            return from_requester || candidates === null ? candidates : new ItemSet([...candidates].filter((x) => lets(ins, x)));
        };

        /** Items made here whose known drops reach a pickup into a machine here. Answers alone are not a drop. */
        const internalItems = (): ItemSet => {
            const by_number = new Map(inserters.map(ins => [ins.n, ins]));
            // A known pickup can take from either lane of its piece. The near lane gives the pickup order.
            const accepts_at = new Map<number, ItemSet>();
            for (const pickup of geometry.pickups) {
                const { value: lane, basis } = pickup.near_lane;
                if (lane === null || basis !== "game" || pickup.problem.value !== null) continue;
                const ins = by_number.get(pickup.inserter);
                if (ins?.sink?.target !== "machine") continue;
                const machine = ins.sink.entity_number;
                const need = ingredients(machine);
                const fuels = own(data.crafting_machines, ins.sink.name)?.burner_fuels ?? [];
                const accepted = accepts_at.get(pickup.piece) ?? new ItemSet();
                for (const item of [...(need ?? []), ...fuels]) if (lets(ins, item)) accepted.add(item);
                if (accepted.size > 0) accepts_at.set(pickup.piece, accepted);
            }
            const internal = new ItemSet();
            if (accepts_at.size === 0) return internal;
            for (const drop of geometry.drops) {
                const { value: lane, basis } = drop.line;
                if (lane === null || basis !== "game") continue;
                const ins = by_number.get(drop.inserter);
                const piece = world.piece(drop.piece);
                if (ins?.source?.target !== "machine" || piece === undefined || piece.kind === "splitter") continue;
                const hand = handItems(ins);
                if (hand?.size !== 1) continue;
                const [item] = hand;
                if (internal.has(item) || !products(ins.source.entity_number)?.has(item)) continue;
                walkLane(piece, lane, new Set(), (_, reached) => {
                    // The general flow walk follows both outputs. It cannot prove the path through a filtered splitter.
                    if (reached.kind === "splitter" && reads.get(reached.entity_number)?.filter !== undefined) return false;
                    if (accepts_at.get(reached.entity_number)?.has(item)) internal.add(item);
                    if (internal.has(item)) return false;
                });
            }
            return internal;
        };

        /**
         * The output rule of a furnace with no recipe: the recipes of its categories with one item ingredient that make an
         * item each of its output inserters takes, by name, each with the first such item; null where it has no output
         * inserter or one drops into what takes any item. What an inserter takes: the ingredients of a machine with a
         * recipe, or the filter items of a chest, met with its whitelist
         */
        const outputFits = (furnace: PlacedEntity): { recipe: string; via: ItemRef; quality?: ItemQuality }[] | null => {
            const takes: ItemSet[] = [];
            for (const ins of inserters) {
                if (ins.source?.target !== "machine" || ins.source.entity_number !== furnace.entity_number) continue;
                const sink = ins.sink;
                let accepts: ItemSet | null = null;
                if (sink?.target === "machine") accepts = ingredients(sink.entity_number);
                else if (sink?.target === "chest") {
                    const filters = slotFilters(sink.entity_number);
                    accepts = filters.size > 0 ? filters : null;
                }
                if (accepts === null) return null;
                const wl = whitelist(ins.n);
                takes.push(wl ? intersect(accepts, wl) : accepts);
            }
            if (takes.length === 0) return null;
            const categories = categoriesOf(furnace.name);
            const fits: { recipe: string; via: ItemRef; quality?: ItemQuality }[] = [];
            const qualities = new Set([...takes[0]].map(item => item.quality));
            for (const name of Object.keys(data.recipes).sort(compareText)) {
                const row = data.recipes[name];
                if (!listOf(row.categories).some((c) => categories.has(c))) continue;
                if (listOf(row.ingredients).filter(isItem).length !== 1) continue;
                for (const quality of qualities) {
                    const made = sortedOf(itemsOf(name, "results", quality)).find(x => takes.every(set => set.has(x)));
                    if (made !== undefined) fits.push({ recipe: name, via: made, ...(quality !== "normal" && { quality }) });
                }
            }
            return fits;
        };

        /** Puts items on a lane of a piece and on every lane that lane runs onto. */
        const push = (piece: BeltPiece, l: number, items: ItemSet, mark: Tag | null,
            source: LaneFeedConflict["source"], entity: number, proven: boolean) => {
            walkLane(piece, l, new Set(), (key, reached) => {
                grow(laneSet(key), items);
                let own = dropped.get(key);
                if (!own) dropped.set(key, (own = new ItemSet()));
                grow(own, items);
                const line = line_of_piece.get(reached.entity_number);
                if (line !== undefined && fuel_takers.has(line)) for (const item of items) rememberFeed(key, item, source, entity);
                if (mark) tag(key, mark);
            });
            if (!proven) return;
            walkLane(piece, l, new Set(), (key, reached) => {
                if (reached.kind === "splitter" && reads.get(reached.entity_number)?.filter !== undefined) return false;
                const known = proven_feeds.get(key) ?? new ItemSet();
                grow(known, items);
                proven_feeds.set(key, known);
            });
        };

        for (;;) {
            const before = changes;
            // drops onto belts: an inserter puts its hand items on the drop lane only when they are one item
            for (const ins of inserters) {
                if (!ins.sink || ins.sink.target !== "belt") continue;
                const piece = world.piece(ins.sink.entity_number);
                if (!piece) continue;
                const hand = handItems(ins);
                if (!hand || hand.size !== 1) continue;
                const landing = world.laneOfDrop(ins.drop, piece, ins.mirror);
                if (!landing) continue;
                const [item] = hand;
                const source = ins.source;
                const proven = source !== null && (source.target === "machine" && products(source.entity_number)?.has(item) === true
                    || source.target === "chest" && (slotFilters(source.entity_number).has(item) || requester_stock.get(source.entity_number)?.has(item) === true)
                    || source.target === "belt" && PHYSICAL_LANES.some(lane => proven_feeds.get(laneKey(source.entity_number, lane))?.has(item) === true));
                push(piece, landing.line, hand, landing.mark !== null && drop_basis.get(ins.n) === "unread" ? "drop-lane-outside-pin" : null, "inserter", ins.n, proven);
            }
            // loaders taking out of an infinity chest onto a belt: the chest's filter items on both lanes of what follows
            for (const piece of world.pieces) {
                if (piece.kind !== "loader" || piece.end !== "output" || !piece.loader || piece.loader.chest === null) continue;
                if (protoOf(piece.loader.chest) !== "infinity-container") continue;
                const f = infinityFilters(piece.loader.chest);
                if (f.size === 0) continue;
                for (const next of world.lineAfter(piece)) for (const l of PHYSICAL_LANES) push(next, l, f, "infinity-loader", "loader", piece.entity_number, true);
            }
            // Read all offers before assigning a furnace recipe, including offers from separate arms.
            const furnace_offers = new Map<number, ItemSet>();
            for (const ins of inserters) {
                const { sink, source } = ins;
                const hand = handItems(ins);
                if (sink?.target === "chest" && !requester_stock.has(sink.entity_number) && protoOf(sink.entity_number) !== "infinity-container" && hand && hand.size > 0) grow(chestSet(sink.entity_number), hand);
                if (sink && protoOf(sink.entity_number) === "furnace" && !recipe.has(sink.entity_number) && !waitsOnChest(ins)) {
                    let give = sourceItems(ins);
                    const wl = requesterPickup(ins) ? null : whitelist(ins.n);
                    if (wl) give = give === null ? wl : intersect(give, wl);
                    if (give !== null) {
                        const offered = furnace_offers.get(sink.entity_number) ?? new ItemSet();
                        for (const item of give) if (lets(ins, item)) offered.add(item);
                        furnace_offers.set(sink.entity_number, offered);
                    }
                }
                if (source?.target === "chest" && !requester_stock.has(source.entity_number) && protoOf(source.entity_number) !== "infinity-container") {
                    const wl = whitelist(ins.n);
                    const accepts = sinkAccepts(ins);
                    if (wl && wl.size === 1) grow(chestSet(source.entity_number), wl);
                    else if (accepts && accepts.size === 1) grow(chestSet(source.entity_number), accepts);
                }
            }
            for (const [number, offered] of furnace_offers) {
                if (offered.size !== 1) continue;
                const [item] = offered;
                const found = furnaceRecipes(world.entity(number)!.name, item);
                if (found.length !== 1) continue;
                const quality = item.quality;
                recipe.set(number, { how: "input", recipe: found[0], via: item,
                    ...(quality !== undefined && quality !== "normal" && { quality }) });
                changes += 1;
            }
            // once nothing that reaches a furnace gives more, the output rule: each furnace that one recipe fits makes it
            if (changes === before) {
                for (const furnace of smelters) {
                    if (recipe.has(furnace.entity_number)) continue;
                    const offered = furnace_offers.get(furnace.entity_number);
                    if (offered !== undefined && offered.size > 1 && [...offered].some(item => item.quality !== "normal")) continue;
                    // a furnace fed from a belt-fed infinity chest not yet settled waits for the chest's item
                    if (inserters.some((ins) => ins.sink?.entity_number === furnace.entity_number && waitsOnChest(ins))) continue;
                    const fits = outputFits(furnace);
                    if (fits === null || fits.length !== 1) continue;
                    recipe.set(furnace.entity_number, { ...fits[0], how: "output" });
                    changes += 1;
                }
            }
            // once the output rule gives no more either, a belt-fed infinity chest whose belts are all known and bring one
            // item holds that item, and its takers then carry it; one that two or more items reach holds none
            if (changes === before) {
                for (const n of belt_chests) {
                    if (latched.has(n) || itemless.has(n)) continue;
                    const found = beltChestItem(n);
                    if (found.kind === "unknown") continue;
                    if (found.kind === "item") latched.set(n, found.item);
                    else itemless.add(n);
                    changes += 1;
                }
            }
            // once nothing else changes, the belt-fed infinity chests left unsettled hold no item
            if (changes === before) {
                for (const n of belt_chests) {
                    if (latched.has(n) || itemless.has(n)) continue;
                    itemless.add(n);
                    changes += 1;
                }
            }
            if (changes === before) break;
        }
        // a feed that the chest's own item reached later may bring it a second item: run again without that chest's item
        const broken = [...latched].filter(([n, item]) => {
            const found = beltChestItem(n);
            return found.kind !== "item" || !sameItem(found.item, item);
        }).map(([n]) => n);
        if (broken.length > 0) return solve(applied, filled, rejected, new Set([...barred, ...broken]));

        // the furnaces with no recipe: those that several recipes fit offer their ingredients to the lanes they take from;
        // those that none fits, or whose output says nothing, are named
        const fit_ingredients = new Map<number, ItemSet>();
        const no_product: number[] = [];
        for (const furnace of smelters) {
            if (recipe.has(furnace.entity_number)) continue;
            const fits = outputFits(furnace);
            if (fits !== null && fits.length > 1) {
                const set = new ItemSet();
                for (const fit of fits) for (const x of itemsOf(fit.recipe, "ingredients", fit.quality)) set.add(x);
                fit_ingredients.set(furnace.entity_number, set);
            } else no_product.push(furnace.entity_number);
        }

        // ------------------------------------------------------ reading the lanes
        const drills_open = new Set(drill_rules.filter((d) => d.target !== null && !ore_of.has(d.entity_number)).map((d) => d.target!.entity_number));
        const fedByOpenDrill = (start: number): boolean => {
            const seen = new Set<number>();
            const walk = (n: number): boolean => {
                if (drills_open.has(n)) return true;
                if (seen.has(n)) return false;
                seen.add(n);
                return inserters.some((ins) => ins.sink?.entity_number === n && ins.source !== null && walk(ins.source.entity_number));
            };
            return walk(start);
        };
        // every lane that a drop fed by a drill not yet answered runs onto, through splitters and side loads: a line with
        // such a lane waits for that drill, also where the drop is on a line upstream of a splitter
        const drill_reach = new Set<string>();
        for (const ins of inserters) {
            if (ins.sink?.target !== "belt" || ins.source === null || !fedByOpenDrill(ins.source.entity_number)) continue;
            const piece = world.piece(ins.sink.entity_number);
            if (!piece) continue;
            const landing = world.laneOfDrop(ins.drop, piece, ins.mirror);
            for (const l of landing ? [landing.line] : PHYSICAL_LANES) walkLane(piece, l, drill_reach, () => {});
        }
        const waitsForDrill = (line: BuildGeometry["lines"][number]): boolean => {
            const own = new Set(line.pieces);
            return inserters.some((ins) => ins.sink?.target === "belt" && own.has(ins.sink.entity_number) && ins.source !== null && fedByOpenDrill(ins.source.entity_number))
                || line.pieces.some((p) => drill_reach.has(laneKey(p, 1)) || drill_reach.has(laneKey(p, 2)));
        };
        const line_of_at = new Map(geometry.lines.flatMap((line) => line.pieces.map((p) => [p, line] as const)));

        // The lanes reached by feeds whose items the drop pass could not read. A filter with several candidates can
        // still draw from a chest whose contents are unknown.
        // An inserter whose filters let none of its source's known items through moves nothing, so it is no feed; one whose
        // source's items are not known stays one
        // An inserter whose filters let none of a belt's known items through moves nothing too: a belt is known where each
        // lane of its line is answered or filled, or a known drop feeds the line, and no unread feed, wired drop or drill
        // not yet answered reaches it
        const unread_fed = new Set<string>();
        const possible_drops = new Map<string, ItemSet>();
        const beltKnown = (piece: number): boolean => {
            const line = line_of_at.get(piece);
            if (line === undefined || waitsForDrill(line)) return false;
            const lanesOf = (l: number) => line.pieces.map((p) => laneKey(p, l));
            if ([1, 2].some((l) => lanesOf(l).some((key) => unread_fed.has(key) || wired_reach.has(key)))) return false;
            const fed = [1, 2].some((l) => lanesOf(l).some((key) => (dropped.get(key)?.size ?? 0) > 0));
            return fed || [1, 2].every((l) => applied.has(`lane-item:${line.first}:${l}`) || filled.has(`lane-item:${line.first}:${l}`));
        };
        const noFeed = (ins: Inserter): boolean => {
            if (ins.source === null || wired_arms.has(ins.n)) return false;
            if (world.piece(ins.source.entity_number) === undefined) return movesNothing(ins);
            return feedOf(ins)?.size === 0 && beltKnown(ins.source.entity_number);
        };
        // a belt read as known can turn unknown once another unread feed reaches it, so this repeats until none is added
        const counted = new Set<number>();
        for (let grew = true; grew;) {
            grew = false;
            for (const ins of inserters) {
                if (counted.has(ins.n) || !ins.sink || ins.sink.target !== "belt") continue;
                const piece = world.piece(ins.sink.entity_number);
                const hand = handItems(ins);
                if (!piece || (hand && hand.size === 1)) continue;
                if (hand?.size === 0 && noFeed(ins)) continue;
                counted.add(ins.n);
                grew = true;
                const landing = world.laneOfDrop(ins.drop, piece, ins.mirror);
                for (const l of landing ? [landing.line] : PHYSICAL_LANES) {
                    walkLane(piece, l, unread_fed, () => {});
                    if (!hand?.size) continue;
                    walkLane(piece, l, new Set(), key => {
                        const items = possible_drops.get(key) ?? new ItemSet();
                        for (const item of hand) items.add(item);
                        possible_drops.set(key, items);
                    });
                }
            }
        }
        for (const piece of world.pieces) {
            if (piece.kind !== "loader" || piece.end !== "output") continue;
            const read = piece.loader?.chest != null && protoOf(piece.loader.chest) === "infinity-container" && infinityFilters(piece.loader.chest).size > 0;
            if (!read) for (const next of world.lineAfter(piece)) for (const l of PHYSICAL_LANES) walkLane(next, l, unread_fed, () => {});
        }

        /**
         * The fuel rule: the one fuel of the machines that the inserters from a fed line take nothing to from its dropped
         * lane, for the empty lane `l` beside it; null where the rule does not hold. An
         * inserter's hand on the line is its whitelist, else its machine's ingredients, met with what the other lane holds at
         * the inserter's own pickup piece (an inserter above the drop meets nothing there). A fuel taker is an inserter into a machine whose recipe takes an item and whose burner
         * burns exactly one item that is no ingredient (`soleFuelOf`). The rule holds
         * when every fuel taker's hand on the line is empty, at least one inserter's is, every inserter with an empty hand
         * is a fuel taker of the same fuel that its filters let through, each of their machines gets every item ingredient
         * by an inserter from elsewhere, and no feed the flows cannot read reaches lane `l`.
         */
        const suggestedFuel = (line: BuildGeometry["lines"][number], l: 1 | 2): ItemRef | null => {
            const pieces = new Set(line.pieces);
            const fromLine = (ins: Inserter) => ins.source?.target === "belt" && pieces.has(ins.source.entity_number);
            const fuelOf = (ins: Inserter): ItemRef | null => {
                if (ins.sink?.target !== "machine") return null;
                const need = ingredients(ins.sink.entity_number);
                const name = world.entity(ins.sink.entity_number)?.name;
                return need === null || name === undefined ? null : soleFuelOf(listOf(own(data.crafting_machines, name)?.burner_fuels), need);
            };
            let fuel: ItemRef | null = null;
            const takers: Inserter[] = [];
            for (const ins of line_takers.get(line.first) ?? []) {
                const other = lane.get(laneKey(ins.source!.entity_number, 3 - l)) ?? new ItemSet();
                const wants = whitelist(ins.n) ?? sinkAccepts(ins);
                const empty = (wants === null ? other : intersect(wants, other)).size === 0;
                const f = fuelOf(ins);
                if (!empty && f !== null) return null;
                if (!empty) continue;
                if (f === null || reads.get(ins.n)?.control_behavior?.circuit_set_filters === true
                    || !lets(ins, f) || (fuel !== null && !sameItem(f, fuel))) return null;
                fuel = f;
                takers.push(ins);
            }
            if (fuel === null) return null;
            for (const taker of takers) {
                const machine = taker.sink!.entity_number;
                const brought = new ItemSet();
                for (const ins of inserters) {
                    if (ins.sink?.target !== "machine" || ins.sink.entity_number !== machine || ins.source === null || fromLine(ins)) continue;
                    for (const x of handItems(ins) ?? []) brought.add(x);
                }
                if ([...(ingredients(machine) ?? [])].some((x) => !brought.has(x))) return null;
            }
            return line.pieces.some((p) => unread_fed.has(laneKey(p, l)) || wired_reach.has(laneKey(p, l))) ? null : fuel;
        };

        const fills = new Map<string, ItemRef>();
        const conflicts = new Map<string, LaneFeedConflict>();
        const lanes: LaneFlow[] = [];
        const unread: UnreadFlow[] = [];
        const questions: FlowQuestion[] = [];
        const mixed_lanes: MixedLaneCause[] = [];
        for (const line of read_lines) {
            const pickup_pieces = line.pickups.map((p) => p.piece);
            const drop_pieces = laneReadPieces(line);
            const drop_read_at = drop_pieces === line.pieces ? "whole-line" : "outlet";
            const waiting = waitsForDrill(line);
            const pickup_arms = line_takers.get(line.first) ?? [];
            const takers = new ItemSet();
            for (const ins of pickup_arms) {
                const c = whitelist(ins.n) ?? sinkAccepts(ins) ?? (ins.sink ? fit_ingredients.get(ins.sink.entity_number) : undefined);
                if (c) for (const x of c) if (lets(ins, x)) takers.add(x);
            }
            const filtered_silo = pickup_arms.some(ins => silo_takers.includes(ins) && [...(whitelist(ins.n) ?? [])].some(item => item.quality !== "normal"));
            const fuel = fuel_takers.get(line.first) ?? [];
            const fuels = new ItemSet(fuel.flatMap(taker => taker.fuels));
            const fuel_pieces = new Set(fuel.map(taker => taker.piece));
            // fed by a drop or a loader: an answer or a fill on a lane feeds nothing
            const fed = line.pieces.some((p) => [1, 2].some((l) => (dropped.get(laneKey(p, l))?.size ?? 0) > 0));
            for (const l of [1, 2] as const) {
                const key = `lane-item:${line.first}:${l}`;
                const mixed = new Map<string, { items: ItemSet; pieces: number[] }>();
                for (const piece of drop_pieces) {
                    const known = proven_feeds.get(laneKey(piece, l));
                    if (known === undefined || known.size < 2) continue;
                    const by_item = new Map<string, ItemRef[]>();
                    for (const item of known) {
                        const group = by_item.get(item.name) ?? [];
                        group.push(item);
                        by_item.set(item.name, group);
                    }
                    for (const [name, items] of by_item) {
                        if (items.length < 2) continue;
                        const cause = mixed.get(name) ?? { items: new ItemSet(), pieces: [] };
                        for (const item of items) cause.items.add(item);
                        cause.pieces.push(piece);
                        mixed.set(name, cause);
                    }
                }
                for (const { items, pieces } of mixed.values()) {
                    mixed_lanes.push({ code: "mixed-quality-lane", entity_number: line.first, lane: l, items: sortedOf(items), pieces });
                }
                const answer = applied.get(key);
                const union = (pieces: readonly number[]) => {
                    const set = new ItemSet();
                    for (const p of pieces) for (const x of lane.get(laneKey(p, l)) ?? []) set.add(x);
                    return set;
                };
                const at_pick = union(pickup_pieces);
                const read_at: LaneFlow["read_at"] = at_pick.size > 0 ? "pickup-pieces" : drop_read_at;
                const droppedAt = (pieces: readonly number[]) => {
                    const set = new ItemSet();
                    for (const p of pieces) for (const x of dropped.get(laneKey(p, l)) ?? []) set.add(x);
                    return set;
                };
                const read_pieces = at_pick.size > 0 ? pickup_pieces : drop_pieces;
                const unread_drop = drop_pieces.some((p) => wired_reach.has(laneKey(p, l)));
                let items: ItemSet;
                let source: LaneSource;
                let wait = false;
                let outside_feed = false;
                let fuel_question = false;
                let suggestion: ItemRef | null = null;
                let filledLane = false;
                const conflict = rejected.get(key);
                const at_pick_dropped = droppedAt(pickup_pieces);
                const has_pickup_drop = at_pick_dropped.size > 0;
                const read_drop_at = has_pickup_drop ? pickup_pieces : drop_pieces;
                const found = has_pickup_drop ? at_pick_dropped : droppedAt(read_drop_at);
                const possible = new ItemSet((pickup_pieces.length > 0 ? pickup_pieces : read_drop_at)
                    .flatMap(piece => [...(possible_drops.get(laneKey(piece, l)) ?? [])]));
                const unresolved_feed = read_drop_at.some((p) => {
                    const piece_lane = laneKey(p, l);
                    return unread_fed.has(piece_lane) || drill_reach.has(piece_lane);
                });
                // A wired drop from another line or sharing this lane with a known drop already needs an answer.
                const ask_wired_feed = drop_pieces.some((p) => wired_reach_other.has(laneKey(p, l))) || (unread_drop && found.size > 0);
                const ask_wired = ask_wired_feed || (unread_drop && pickup_arms.length > 0);
                const feeds = (p: number) => known_feeds.get(laneKey(p, l));
                if (answer !== undefined && fuels.size > 0) {
                    const mismatch = pickup_pieces.flatMap(p => [...(feeds(p)?.values() ?? [])]).find(feed => !sameItem(feed.item, answer));
                    if (mismatch !== undefined) conflicts.set(key, mismatch);
                }
                if (answer !== undefined) {
                    items = new ItemSet(answer === null ? [] : [answer]);
                    source = "answered";
                } else {
                    const other_answer = applied.get(`lane-item:${line.first}:${3 - l}`);
                    if (found.size > 0) {
                        const marks = new Set<Tag>();
                        for (const p of read_pieces) for (const t of tags.get(laneKey(p, l)) ?? []) marks.add(t);
                        for (const code of [...marks].sort(compareText)) unread.push({ code, entity_number: line.first, lane: l });
                    }
                    if (fuels.size > 0 || conflict !== undefined) {
                        const reached = new ItemSet(pickup_pieces.flatMap(p => [...(feeds(p)?.keys() ?? [])]));
                        const item = reached.size === 1 ? [...reached][0] : undefined;
                        const all_reached = item !== undefined && [...fuel_pieces].every(p => feeds(p)?.has(item) === true
                            && !unread_fed.has(laneKey(p, l)) && !wired_reach.has(laneKey(p, l)) && !drill_reach.has(laneKey(p, l)));
                        if (all_reached && conflict === undefined) {
                            items = new ItemSet([item]);
                            source = "drops";
                        } else {
                            items = new ItemSet([...takers, ...fuels, ...found, ...reached]);
                            if (conflict !== undefined) items.add(conflict.item);
                            source = "takers";
                            wait = waiting && conflict === undefined;
                            fuel_question = true;
                            if (!wait && fed && found.size === 0 && reached.size === 0 && !ask_wired_feed) suggestion = suggestedFuel(line, l);
                        }
                    } else if (ask_wired) {
                        // Ask even with one candidate, after any drill question for this line.
                        items = new ItemSet([...found, ...takers]);
                        source = "takers";
                        wait = waiting;
                    } else if (found.size === 1 && unresolved_feed) {
                        items = new ItemSet();
                        source = "other-lane";
                    } else if (found.size > 0) {
                        items = found;
                        source = "drops";
                    } else if (takers.size === 0 && outside_paths.has(key)) {
                        items = takers;
                        source = "takers";
                        outside_feed = true;
                    } else if (fed) {
                        items = new ItemSet();
                        source = "other-lane";
                    } else if (other_answer !== undefined && !waiting) {
                        // nothing drops onto the line and the other lane is answered: this lane holds what the takers can still take
                        const left = [...takers].filter((x) => !sameItem(x, other_answer));
                        items = new ItemSet(left);
                        if (left.length === 0) source = "other-lane";
                        else {
                            source = "takers";
                            if (left.length === 1) {
                                fills.set(key, left[0]);
                                filledLane = true;
                            }
                        }
                    } else {
                        items = takers;
                        source = "takers";
                        wait = waiting;
                    }
                }
                const unsettled = source === "other-lane" && (waiting || drop_pieces.some((p) => unread_fed.has(laneKey(p, l))));
                const awaits_drill_ore = drop_pieces.some((p) => drill_reach.has(laneKey(p, l)));
                const row: LaneFlow = { line: line.first, lane: l, items: sortedOf(items), source, waiting: wait, read_at, ...(unread_drop && { unread_drop: true as const }),
                    ...(unsettled && { unsettled: true as const }), ...(awaits_drill_ore && { awaits_drill_ore: true as const }),
                    ...(filledLane && { filled: true as const }) };
                lanes.push(row);
                const needs_silo_lane = filtered_silo && !fed && !applied.has(`lane-item:${line.first}:${3 - l}`);
                const ask_item = unread_drop ? ask_wired : items.size !== 1 || needs_silo_lane;
                if (source !== "answered" && source !== "other-lane" && !wait && (fuel_question || ask_item)) {
                    questions.push({ type: "lane-item", key, subject: { entity_number: line.first, lane: l }, candidates: sortedOf(new ItemSet([...items, ...possible])),
                        ...(fuel_question ? { reason: "fuel" } : outside_feed ? { reason: "outside-feed" } : {}),
                        ...(suggestion !== null && { suggested_fuel: suggestion }),
                        ...(conflict !== undefined && { feed_conflict: conflict }) });
                }
            }
        }
        for (const r of recyclers) if (r.mirrored) unread.push({ code: "mirrored-recycler", entity_number: r.entity_number });
        // a belt whose lane is still asked or waits for a drill, or whose lane with no answer or fill is fed what the flows
        // cannot read (an arm at a wired circuit-recipe machine among them), is not known: a chest it feeds holds no item
        // until it is
        const open_lines = new Set([...questions.filter((q) => q.type === "lane-item").map((q) => q.subject.entity_number),
            ...lanes.filter((row) => row.waiting).map((row) => row.line)]);
        const line_at = line_of_at;
        const unreadAt = (piece: number): boolean => {
            const line = line_at.get(piece);
            if (line === undefined) return false;
            return ([1, 2] as const).some((l) => !applied.has(`lane-item:${line.first}:${l}`) && !filled.has(`lane-item:${line.first}:${l}`)
                && (unread_fed.has(laneKey(piece, l)) || laneReadPieces(line).some((p) => wired_reach.has(laneKey(p, l)))));
        };
        const open = [...latched.keys()].filter((n) => beltArmsInto(n).some((ins) => open_lines.has(line_at.get(ins.source!.entity_number)?.first ?? -1)
            || unreadAt(ins.source!.entity_number)));
        if (open.length > 0) return solve(applied, filled, rejected, new Set([...barred, ...open]));

        const drills: DrillFlow[] = [];
        const left_out: LeftOutDrill[] = [];
        for (const d of drill_rules) {
            if (d.target === null) {
                left_out.push({ entity_number: d.entity_number, name: d.name, reason: d.left_out! });
                continue;
            }
            const ore = ore_of.get(d.entity_number) ?? null;
            drills.push({ entity_number: d.entity_number, name: d.name, target: d.target, candidates: sortedOf(d.candidates), ore });
            if (!ore) {
                questions.push({
                    type: "drill-ore",
                    key: `drill-ore:${d.entity_number}`,
                    subject: { entity_number: d.entity_number },
                    candidates: sortedOf(d.final.size > 1 ? d.final : d.candidates),
                });
            }
        }

        const pieces: PieceLane[] = [...lane.entries()]
            .filter(([, set]) => set.size > 0)
            .map(([key, set]) => {
                const [piece, l] = key.split(":").map(Number);
                return { piece, lane: l as 1 | 2, items: sortedOf(set) };
            })
            .sort((a, b) => a.piece - b.piece || a.lane - b.lane);
        const machines: MachineRecipe[] = world.entities
            .filter((e) => e.prototype === "furnace")
            .map((e) => {
                const found = recipe.get(e.entity_number);
                return found
                    ? { entity_number: e.entity_number, recipe: found.recipe, how: found.how, ...(found.via !== undefined ? { via: found.via } : {}), ...(found.quality !== undefined && { quality: found.quality }) }
                    : { entity_number: e.entity_number, recipe: null, how: null };
            });
        // a belt-fed infinity chest holds its one item, or none: a drill's ore put into one with no item is not its item
        for (const n of belt_chests) {
            const item = latched.get(n);
            if (item === undefined) chest.delete(n);
            else chest.set(n, new ItemSet([item]));
        }
        const drop_hands: DropHand[] = inserters.filter((ins) => ins.sink?.target === "belt")
            .map((ins) => ({ inserter: ins.n, items: sortedOf(handItems(ins) ?? new ItemSet()) }))
            .sort((a, b) => a.inserter - b.inserter);
        const requester_arms = new Map<number, ItemRef[]>();
        const used_requesters = new Set<number>();
        for (const ins of inserters) {
            if (!requesterPickup(ins) || ins.sink === null) continue;
            const items = handItems(ins);
            if (!items?.size || (ins.sink.target === "belt" && items.size !== 1)) continue;
            requester_arms.set(ins.n, sortedOf(items));
            used_requesters.add(ins.source!.entity_number);
        }
        const chests: ChestFlow[] = [...chest.entries()].filter(([, set]) => set.size > 0)
            .map(([n, set]) => ({ entity_number: n, items: sortedOf(set) }));
        for (const n of used_requesters) chests.push({ entity_number: n, items: sortedOf(requester_stock.get(n)!), requester: true });
        chests.sort((a, b) => a.entity_number - b.entity_number);

        questions.sort((a, b) => compareText(a.type, b.type) || a.subject.entity_number - b.subject.entity_number || (a.subject.lane ?? 0) - (b.subject.lane ?? 0));
        unread.sort((a, b) => a.entity_number - b.entity_number || compareText(a.code, b.code) || (a.lane ?? 0) - (b.lane ?? 0));
        const flows: BuildFlows = {
            lanes: lanes.sort((a, b) => a.line - b.line || a.lane - b.lane),
            pieces,
            machines,
            chests,
            ...(requester_arms.size > 0 && { requester_arms }),
            drills,
            left_out_drills: left_out,
            recyclers,
            circuit_set,
            unread,
            questions,
            no_product: no_product.sort((a, b) => a - b),
            drop_hands,
            ...(drop_lane_at_outlet.size > 0 && { drop_lane_at_outlet }),
        };
        const silo_filter_mismatch = silo_takers.find(ins => {
            const filter = filters.get(ins.n);
            if (!filter?.items.length || filter.blacklist || filter.causes.length > 0) return false;
            const piece = ins.source!.entity_number;
            const feeds = PHYSICAL_LANES.flatMap(lane => [...(proven_feeds.get(laneKey(piece, lane)) ?? [])]);
            const bases = new Set(filter.items.map(item => item.name));
            return feeds.some(item => bases.has(item.name)) && !feeds.some(item => lets(ins, item));
        })?.n;
        const sectionSupplies = (): SectionSupplies => {
            const ends = new Map(geometry.ends.map(end => [end.inserter, end]));
            const pickups = new Map<number, InserterEnds[]>();
            for (const end of geometry.ends) {
                if (end.source?.target !== "belt") continue;
                const piece = end.source.entity_number;
                const at = pickups.get(piece) ?? [];
                at.push(end);
                pickups.set(piece, at);
            }
            const mayTake = ({ inserter, sink }: InserterEnds, item: ItemRef): boolean => {
                const filter = filters.get(inserter);
                if (filter?.causes.length || filter?.missing_item) return true;
                if (!filterLetsThrough(filter, item)) return false;
                if (sink?.target !== "machine") return true;
                const need = ingredients(sink.entity_number);
                const fuels = listOf(own(data.crafting_machines, sink.name)?.burner_fuels);
                return need === null || need.has(item) || fuels.some(fuel => sameItem(fuel, item));
            };
            const reachesTaker = (start: BeltPiece, lane: number, item: ItemRef, through_unsupported_splitters: boolean): boolean => {
                let reached = false;
                walkBeltLane(world, start, lane, new Set(), (_, piece, physical_lane) => {
                    if (reached || (!through_unsupported_splitters && !allowsSplitterFeed(piece, reads.get(piece.entity_number)))) return false;
                    const line = line_of_piece.get(piece.entity_number);
                    const answer = line === undefined ? undefined : own(answers, `lane-export:${line}:${physical_lane}`);
                    const rate = isItemRef(answer) ? NaN : Number(answer);
                    reached ||= piece.kind === "loader" || (Number.isFinite(rate) && rate > 0)
                        || (pickups.get(piece.entity_number) ?? []).some(pickup => mayTake(pickup, item));
                    if (reached) return false;
                });
                return reached;
            };
            const items_of_drop = new Map(drop_hands.map(hand => [hand.inserter, hand.items]));
            const unused: number[] = [];
            const unlinked: number[] = [];
            for (const drop of geometry.drops) {
                const end = ends.get(drop.inserter);
                const source = end?.source;
                const start = world.piece(drop.piece);
                const items = items_of_drop.get(drop.inserter);
                const { value: lane, basis } = drop.line;
                // A chest filled in the build can carry a product. Only trim external supplies with a known item.
                if (end?.basis !== "game" || source?.target !== "chest" || incoming.has(source.entity_number)
                    || start === undefined || start.splitter !== null || items?.length !== 1) continue;
                const possible_lanes = basis === "game" && lane !== null ? [lane] : PHYSICAL_LANES;
                if (possible_lanes.some(lane => reachesTaker(start, lane, items[0], false))) continue;
                // A possible taker beyond an unsupported splitter needs a different omission note.
                if (possible_lanes.some(lane => reachesTaker(start, lane, items[0], true))) unlinked.push(drop.inserter);
                else unused.push(drop.inserter);
            }
            return { unused, unlinked };
        };
        return { flows, fills, conflicts, internalItems, mixed_lanes, silo_filter_mismatch, sectionSupplies };
    }

    // an answer counts only for a key that is asked; one answer can make another key appear, so this repeats until none is added.
    // A fill is read from the last run and put on its lane in the next, as an answer is, until the fills it reads are the fills it was given.
    const applied = new Map<string, ItemRef | null>(inputs.supply_items);
    const catalog = new Set(data.items);
    const answered_outside = new Set<string>();
    const rejected = new Map(inputs.feed_conflicts);
    for (const key of rejected.keys()) applied.delete(key);
    let filled: ReadonlyMap<string, ItemRef> = new Map();
    const seen = new Set<string>();
    for (;;) {
        const solved = solve(applied, filled, rejected);
        if (solved.conflicts.size > 0) {
            for (const [key, conflict] of solved.conflicts) {
                applied.delete(key);
                rejected.set(key, conflict);
            }
            filled = new Map();
            seen.clear();
            continue;
        }
        const outside = new Set(solved.flows.questions.filter(q => q.reason === "outside-feed").map(q => q.key));
        const added = solved.flows.questions.map(q => q.key)
            .filter(key => !applied.has(key) && !rejected.has(key) && (() => {
                    const answer = own(answers, key);
                    if (isItemRef(answer)) return !outside.has(key) || catalog.has(answer.name);
                    return answer === null && key.startsWith("lane-item:") && !outside.has(key);
                })())
            .sort(compareText);
        const settled = solved.fills.size === filled.size && [...solved.fills].every(([key, item]) => sameItem(filled.get(key), item));
        const state = JSON.stringify([[...applied], [...solved.fills], added]);
        if ((added.length === 0 && settled) || seen.has(state)) {
            return {
                ...solved.flows,
                internal_items: solved.internalItems(),
                requester_blockers,
                outside_feed_keys: new Set([...answered_outside, ...outside]),
                mixed_lanes: solved.mixed_lanes,
                silo_filter_mismatch: solved.silo_filter_mismatch,
                ...(inputs.find_section_supplies && { section_supplies: solved.sectionSupplies() }),
            };
        }
        seen.add(state);
        for (const key of added) {
            const answer = answers[key];
            if (isItemRef(answer) || answer === null) applied.set(key, answer);
            if (outside.has(key)) answered_outside.add(key);
        }
        filled = solved.fills;
    }
}
