import { isItemRef, sameItem, type ItemRef } from '../data/item-ref';
import { recipeWithItemQuality } from '../entities/machine/recipe/recipe-metadata';
import type { FactorioData } from '../data/factorio-data-types';
import type { FilterRead } from './blueprint-entities';
import { entitiesByNumber, ofKind, type BuildEntity } from './build-entity';
import { burnerFuelsOf } from './burner-fuels';
import type { DrillBelts } from './drill-belts';
import type { BuildFlows, FlowsData, FlowsInputs } from './flows-helpers';
import { foldedLaneTiesOf, hoodLoadOf, pickupPathOf, type Basis, type BuildGeometry, type GeometryData, type GeometryRow, type PickupProblem, type PlaceOnPath } from './geometry-paths';
import type { BeltId, BuildIds, IdsData } from './ids';
import type { GeometryNoteField, ImportBuild, ImportSpeed, ImportInputs, ImportNote, ImportProduct, LayoutLeftOutDrill, LayoutNotClocked, LeftOutDrillCode, NoteCode, NotClockedCode, QuestionKind, ReadKind, RequesterBlocker } from './outcome';
import { isPleaseCheck } from './outcome';
import type { Places } from './question-layout';
import type { TerminalProduct } from './parts';
import type { SingleItemFeeders } from './single-item-lanes';
import type { SpeedData, SpeedResult } from './speeds';
import { prototypeVectorOf, tileOf, turnedVector, type BeltPiece, type BuildWorld, type PrototypeRow, type WorldData, type WorldProblemCode } from './world';
import { deadEndEdges, wayOnEdges } from './output-walk';

// ---------------------------------------------------------------- the data each step takes, from the game data

/** The effects a module or a beacon can give, as the speeds' data names them */
type SpeedEffectName = NonNullable<SpeedData["beacon"][string]["allowed_effects"]>[number];


export const own = <T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined =>
    record !== undefined && Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;


/** The world's rows: each entity's game type and size, and an underground belt's reach */
export function worldDataOf(data: FactorioData): WorldData {
    const rows: Record<string, PrototypeRow> = {};
    for (const [name, footprint] of Object.entries(data.entity_footprint ?? {})) {
        const row: PrototypeRow = { type: footprint.type, tile_width: footprint.tile_width, tile_height: footprint.tile_height };
        const reach = (own(data.underground_belt, name) as { max_distance?: number } | undefined)?.max_distance;
        if (reach !== undefined) row.max_distance = reach;
        rows[name] = row;
    }
    return rows;
}


/** The geometry's rows: an entity's type and box, inserter vectors, belt speed and beacon reach */
export function geometryDataOf(data: FactorioData): GeometryData {
    const rows: Record<string, GeometryRow> = {};
    for (const [name, footprint] of Object.entries(data.entity_footprint ?? {})) {
        const row: GeometryRow = { type: footprint.type };
        if (footprint.collision_box) row.collision_box = footprint.collision_box;
        const inserter = own(data.inserter, name);
        if (inserter) {
            row.pickup_position = inserter.pickup_position;
            row.insert_position = inserter.insert_position;
        }
        const result = (own(data["mining-drill"], name) ?? own(data.crafting_machine, name))?.vector_to_place_result;
        if (result) row.vector_to_place_result = result;
        const beacon = own(data.beacon, name);
        if (beacon) {
            row.supply_area_distance = beacon.supply_area_distance;
            row.quality_affects_supply_area_distance = beacon.quality_affects_supply_area_distance;
        }
        for (const section of [data.transport_belt, data.underground_belt, data.splitter, data.loader] as Readonly<Record<string, { speed?: number }>>[]) {
            const speed = own(section, name)?.speed;
            if (speed !== undefined) row.speed = speed;
        }
        rows[name] = row;
    }
    return rows;
}


/** The flows' slice: the types, the drills, the resources, the recipes, the crafting machines and the item names */
export function flowsDataOf(data: FactorioData): FlowsData {
    const drills = data["mining-drill"];
    const resources = data.resource;
    return {
        entity_types: Object.fromEntries(Object.entries(data.entity_footprint ?? {}).map(([name, row]) => [name, row.type])),
        mining_drills: Object.fromEntries(Object.entries(drills).map(([name, row]) => [name, { resource_categories: row.resource_categories, vector_to_place_result: row.vector_to_place_result }])),
        resources: Object.fromEntries(Object.entries(resources).map(([name, row]) => [name, { ...("category" in row && typeof row.category === "string" ? { category: row.category } : {}), minable: row.minable }])),
        recipes: data.recipe,
        recipeForQuality: (name, quality) => {
            const recipe = own(data.recipe, name);
            if (recipe === undefined) return undefined;
            try {
                return recipeWithItemQuality(recipe, quality);
            } catch {
                return undefined;
            }
        },
        crafting_machines: Object.fromEntries(Object.entries(data.crafting_machine).map(([name, row]) => {
            const burner_fuels = burnerFuelsOf(data, name);
            return [name, {
                type: row.type,
                crafting_categories: row.crafting_categories,
                ...(row.vector_to_place_result ? { vector_to_place_result: row.vector_to_place_result } : {}),
                ...(burner_fuels.length > 0 && { burner_fuels }),
            }];
        })),
        rocket_silo_recipes: Object.fromEntries(Object.entries(data.rocket_silo).flatMap(([name, row]) =>
            row.fixed_recipe === undefined ? [] : [[name, row.fixed_recipe] as const])),
        items: Object.keys(data.item),
    };
}


/** An effect list as the step reads it: the game may write one effect alone, which is a list of that one */
function effectListOf<T extends { allowed_effects?: string | readonly string[] }>(rows: Readonly<Record<string, T>>): Record<string, Omit<T, "allowed_effects"> & { allowed_effects?: SpeedEffectName[] }> {
    return Object.fromEntries(Object.entries(rows).map(([name, row]) => {
        const { allowed_effects, ...rest } = row;
        const list = allowed_effects === undefined ? undefined : (typeof allowed_effects === "string" ? [allowed_effects] : [...allowed_effects]) as SpeedEffectName[];
        return [name, { ...rest, ...(list !== undefined && { allowed_effects: list }) }];
    }));
}


/** The speeds' slice: the game data's own sections */
export function speedDataOf(data: FactorioData): SpeedData {
    return {
        quality: data.quality,
        module: data.module,
        beacon: effectListOf(data.beacon),
        crafting_machine: effectListOf(data.crafting_machine),
        rocket_silo: effectListOf(data.rocket_silo),
        "mining-drill": effectListOf(data["mining-drill"]),
    };
}


/** The ids' slice: each crafting machine's type, burner fuel categories, subgroup and fixed recipe, as the game data holds them */
export function idsDataOf(data: FactorioData): IdsData {
    return {
        crafting_machines: Object.fromEntries(Object.entries(data.crafting_machine).map(([name, row]) => [name, {
            type: row.type,
            burner_fuel_categories: row.burner_fuel_categories ?? [],
            subgroup: row.subgroup,
            ...(row.fixed_recipe !== undefined && { fixed_recipe: row.fixed_recipe }),
        }])),
    };
}


// ---------------------------------------------------------------- the notes each step's codes give

type SpeedUnreadReason = SpeedResult["rows"][number]["unread"][number]["reason"];

type SpeedProblemCode = SpeedResult["problems"][number]["problem"];


/** Every code of each step has its note: these records fail to compile when a step gains a code */
export const WORLD_NOTES: Record<WorldProblemCode, NoteCode> = {
    "unknown-name": "world:unknown-name", "bad-entity": "world:bad-entity", "duplicate-number": "world:duplicate-number", "no-size": "world:no-size", "bad-direction": "world:bad-direction",
    "bad-type": "world:bad-type", "no-reach": "world:no-reach", "off-grid": "world:off-grid", overlap: "world:overlap",
};

export const GEOMETRY_NOTES: Record<BuildGeometry["problems"][number]["code"], NoteCode> = {
    "no-vectors": "geometry:no-vectors", "bad-direction": "geometry:bad-direction", "no-box": "geometry:no-box", "bad-orientation": "geometry:bad-orientation",
};

export const FLOWS_UNREAD_NOTES: Record<BuildFlows["unread"][number]["code"], NoteCode> = {
    "mirrored-recycler": "flows:mirrored-recycler", "infinity-loader": "flows:infinity-loader", "drop-lane-outside-pin": "flows:drop-lane-outside-pin",
};

export const CIRCUIT_NOTES: Record<BuildFlows["circuit_set"][number]["sets"], NoteCode> = { recipe: "circuit:recipe", filters: "circuit:filters" };

export const LEFT_OUT_DRILL_NOTES: Record<BuildFlows["left_out_drills"][number]["reason"], LeftOutDrillCode> = {
    "no-target": "drill:no-target", "two-targets": "drill:two-targets", "onto-belt": "drill:onto-belt", "no-ore-item": "drill:no-ore-item", "no-data": "drill:no-data",
    "belt-several-drills": "drill:belt-several-drills", "belt-other-supply": "drill:belt-other-supply", "belt-bonus": "drill:belt-bonus",
    "belt-stack": "drill:belt-stack", "belt-copies": "drill:belt-copies", "belt-ore": "drill:belt-ore",
};

export const RECYCLER_NOTES: Record<NonNullable<BuildFlows["recyclers"][number]["reason"]>, NotClockedCode> = {
    "no-target": "recycler:no-target", "two-targets": "recycler:two-targets", "no-data": "recycler:no-data",
};

export const SPEED_UNREAD_NOTES: Record<SpeedUnreadReason, NoteCode> = {
    "beacon-mix": "speeds:beacon-mix", quality: "speeds:quality", "effect-limit": "speeds:effect-limit",
    "receiver-flags": "speeds:receiver-flags", "allowed-effects": "speeds:allowed-effects", "module-request": "speeds:module-request",
    "consumption-not-read": "speeds:consumption-not-read",
};

export const SPEED_PROBLEM_NOTES: Record<SpeedProblemCode, NoteCode> = {
    "not-placed": "speeds-problem:not-placed", "no-data": "speeds-problem:no-data", "beacon-not-square": "speeds-problem:beacon-not-square", "unknown-quality": "speeds-problem:unknown-quality",
};

export const ID_DIFFERENCE_NOTES: Record<BuildIds["differences"][number]["code"], NoteCode> = {
    crusher: "ids:crusher", "splitter-drop": "ids:splitter-drop", "splitter-or-loader-lane": "ids:splitter-or-loader-lane",
};

export const LEFT_OUT_INSERTER_NOTES: Record<BuildIds["left_out_inserters"][number]["end"], NoteCode> = { pickup: "inserter-left-out:pickup", drop: "inserter-left-out:drop" };

export const BELT_LEFT_OUT_NOTES: Record<"no-value" | "no-item", NoteCode> = { "no-value": "belt-left-out:no-value", "no-item": "belt-left-out:no-item" };

export const LEFT_OUT_DRILL_ID_NOTES: Record<BuildIds["left_out_drills"][number]["reason"], LeftOutDrillCode> = { "no-ore": "drill-left-out:no-ore", "target-has-no-id": "drill-left-out:target-has-no-id" };

export const ID_PROBLEM_NOTES: Record<BuildIds["problems"][number]["code"], NoteCode> = {
    "bad-input": "ids-problem:bad-input", "bad-entry": "ids-problem:bad-entry", "no-machine-data": "ids-problem:no-machine-data",
};

/** The reasons a belt pickup is refused: the geometry's problems, and a pickup that another belt side-loads onto */
export type PickupRefusal = PickupProblem | "side-loaded";

export const PICKUP_NOTES: Record<PickupRefusal, NoteCode> = {
    bend: "pickup:bend", splitter: "pickup:splitter", unsupported: "pickup:unsupported", inline: "pickup:inline", "side-loaded": "pickup:side-loaded",
};


// ---------------------------------------------------------------- small helpers

export const byNumber = (a: number, b: number) => a - b;

export const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The game's filters that block a slot: no item may go into it */
export const BLOCKING_FILTERS: readonly string[] = ["no-item", "deconstruction-planner"];

export const QUESTION_ORDER: readonly QuestionKind[] = ["drill-ore", "lane-item", "lane-export", "lane-sharing", "output-end"];

export const SPEED_LISTS: readonly ImportSpeed["list"][] = ["machines", "drills", "chests"];

const MACHINE_TYPES: readonly string[] = ["assembling-machine", "furnace"];

export const CHEST_TYPES: readonly string[] = ["container", "logistic-container", "linked-container", "infinity-container"];

const VEHICLE_TYPES: readonly string[] = ["car", "cargo-wagon"];

export const BELT_TYPES: readonly string[] = ["transport-belt", "underground-belt", "splitter", "loader", "loader-1x1"];

const BEACON_TYPES: readonly string[] = ["beacon"];

export const DRILL_TYPES: readonly string[] = ["mining-drill"];

const INSERTER_TYPES: readonly string[] = ["inserter"];


/** The kind `read` counts an entity of this game type as; null for a type the import does not read */
export function readKindOf(type: string | null): Exclude<ReadKind, "belt"> | null {
    if (type === null) return null;
    if (MACHINE_TYPES.includes(type)) return "machine";
    if (type === "rocket-silo") return "rocket-silo";
    if (DRILL_TYPES.includes(type)) return "drill";
    if (INSERTER_TYPES.includes(type)) return "inserter";
    if (CHEST_TYPES.includes(type)) return "chest";
    if (VEHICLE_TYPES.includes(type)) return "vehicle";
    if (BEACON_TYPES.includes(type)) return "beacon";
    return null;
}


export const position = (e: Pick<BuildEntity, "position">) => ({ x: e.position.x, y: e.position.y });


/**
 * The crafting machines of the ids' types that get no row, by entity number, each with the first reason that holds, in the
 * order of the ids' loop: no data row, a recipe a wired circuit sets, no recipe (a recycler whose results go nowhere the
 * import reads, a furnace the flows name as making nothing known, else any machine), then the numbering rule (the crusher,
 * else any machine).
 */
export function notClockedOf(world: BuildWorld, entities: readonly BuildEntity[], flows: BuildFlows, ids: BuildIds): LayoutNotClocked[] {
    const by_number = entitiesByNumber(entities);
    const with_recipe = new Set([...by_number.values()].flatMap((e) => {
        const recipe = ofKind(e, "machine")?.recipe;
        return typeof recipe === "string" && recipe !== "" ? [e.entity_number] : [];
    }));
    const rows = new Set(ids.machines.map((m) => m.entity_number));
    const no_data = new Set(ids.problems.flatMap((p) => p.code === "no-machine-data" && p.entity_number !== undefined ? [p.entity_number] : []));
    const wired = new Set(flows.circuit_set.filter((c) => c.sets === "recipe" && c.wired).map((c) => c.entity_number));
    const recycler = new Map(flows.recyclers.flatMap((r) => r.reason === null ? [] : [[r.entity_number, RECYCLER_NOTES[r.reason]] as const]));
    const no_product = new Set(flows.no_product);
    const furnace_recipe = new Set(flows.machines.filter((m) => typeof m.recipe === "string" && m.recipe !== "").map((m) => m.entity_number));
    const crushers = new Set(ids.differences.filter((d) => d.code === "crusher").map((d) => d.entity_number));
    const reasonOf = (n: number, type: string): NotClockedCode => {
        if (no_data.has(n)) return "ids-problem:no-machine-data";
        if (wired.has(n)) return "circuit:wired-recipe";
        const has_recipe = type === "furnace" ? furnace_recipe.has(n) : with_recipe.has(n);
        if (!has_recipe) return recycler.get(n) ?? (no_product.has(n) ? "furnace:no-product" : "machine:no-recipe");
        return crushers.has(n) ? "ids:crusher" : "machine:no-clock";
    };
    return [...world.entities]
        .filter((e) => e.kind === "machine" && e.prototype !== null && MACHINE_TYPES.includes(e.prototype) && !rows.has(e.entity_number) && by_number.has(e.entity_number))
        .sort((a, b) => a.entity_number - b.entity_number)
        // the name, place and direction of the entity the world keeps, the first of its number
        .map((e) => ({ entity_number: e.entity_number, name: e.name, position: { x: e.position.x, y: e.position.y }, direction: e.direction, code: reasonOf(e.entity_number, e.prototype!) }));
}

/**
 * The mining drills that are left out, by entity number, each with its reason: the flows name what is wrong with its place or
 * its data, the ids that its ore or its target has no row. A drill that waits for an answer (`waiting`) is not left out.
 */
export function leftOutDrillsOf(
    world: BuildWorld,
    flows: BuildFlows,
    ids: BuildIds,
    waiting: ReadonlySet<number>,
    stated_empty_lines?: ReadonlySet<number>,
    drill_belts?: ReadonlyMap<number, { target?: { line: number } }>,
): LayoutLeftOutDrill[] {
    const reasons: { entity_number: number; code: LeftOutDrillCode; reason?: string }[] = [
        ...flows.left_out_drills.map((d) => ({ entity_number: d.entity_number, code: LEFT_OUT_DRILL_NOTES[d.reason], ...(d.note_reason && { reason: d.note_reason }) })),
        ...ids.left_out_drills.filter((d) => !waiting.has(d.entity_number)).map((d) => {
            const line = d.reason === "target-has-no-id" ? drill_belts?.get(d.entity_number)?.target?.line : undefined;
            const reason = line !== undefined && stated_empty_lines?.has(line)
                ? "left out: the belt it drops onto has its lanes stated as empty."
                : undefined;
            return { entity_number: d.entity_number, code: LEFT_OUT_DRILL_ID_NOTES[d.reason], ...(reason && { reason }) };
        }),
    ];
    return reasons.sort((a, b) => a.entity_number - b.entity_number).map(({ entity_number, code, reason }) => {
        const { name, position: { x, y }, direction } = world.entity(entity_number)!;
        return { entity_number, name, position: { x, y }, direction, code, ...(reason !== undefined && { reason }) };
    });
}


/** Collects notes once each, and sorts them by entity number, code, lane and field */
export class Notes {
    private readonly by_key = new Map<string, ImportNote>();
    add(code: NoteCode, entity_number: number, extra: Omit<ImportNote, "code" | "entity_number" | "please_check"> = {}): void {
        const key = `${entity_number}|${code}|${extra.lane ?? ""}|${extra.field ?? ""}`;
        if (this.by_key.has(key)) return;
        this.by_key.set(key, {
            code, entity_number,
            ...(extra.lane !== undefined && { lane: extra.lane }),
            ...(extra.field !== undefined && { field: extra.field }),
            ...(extra.value !== undefined && { value: extra.value }),
            ...(extra.reason !== undefined && { reason: extra.reason }),
            ...(extra.subject_name !== undefined && { subject_name: extra.subject_name }),
            ...(extra.duplicate !== undefined && { duplicate: extra.duplicate }),
            please_check: isPleaseCheck(code),
        });
    }
    /** Takes out the notes of a code about an entity */
    remove(code: NoteCode, entity_number: number): void {
        for (const [key, note] of this.by_key) if (note.code === code && note.entity_number === entity_number) this.by_key.delete(key);
    }
    /** A note for an unverified or default value */
    based(basis: Basis, field: GeometryNoteField, entity_number: number, lane?: 1 | 2): void {
        const code = basisCode(basis, field);
        if (code !== null) this.add(code, entity_number, lane === undefined ? {} : { lane });
    }
    list(): ImportNote[] {
        return [...this.by_key.values()].sort((a, b) =>
            a.entity_number - b.entity_number || compareText(a.code, b.code) || (a.lane ?? 0) - (b.lane ?? 0) || compareText(a.field ?? "", b.field ?? ""));
    }
}


const needsBasisNote = (basis: Basis) => basis === "unread" || basis === "default";


function basisCode(basis: Basis, field: GeometryNoteField): NoteCode | null {
    return needsBasisNote(basis) ? (`${basis}:${field}` as NoteCode) : null;
}


/** The distinct bases that need a note. */
export const worstOf = (...bases: Basis[]): Basis[] => [...new Set(bases.filter(needsBasisNote))];


/** The one value all give, else `unknown` */
export const mergedOf = <T>(values: readonly T[], unknown: T): T => (values.every((v) => v === values[0]) ? values[0] : unknown);


/** A filter row with an item, or a note for one without */
export function itemsOfFilters(rows: readonly FilterRead[] | undefined, onMissing: () => void): FilterRead[] {
    const out: FilterRead[] = [];
    for (const row of [...(rows ?? [])].sort((a, b) => a.index - b.index)) {
        if (row.item === undefined || row.item === "") onMissing();
        else out.push(row);
    }
    return out;
}


export function unavailableProduct(
    product: TerminalProduct, cut: { build: ImportBuild; products: TerminalProduct[] },
): ImportProduct["unavailable"] {
    const accepted = cut.products.find(candidate => sameItem(candidate.item, product.item));
    const same_producers = accepted?.producers.length === product.producers.length
        && product.producers.every(producer => accepted.producers.some(candidate => candidate.number === producer.number));
    if (!same_producers || [...product.edges].some(edge => !accepted?.edges.has(edge))) return "route";
    const target = cut.build.suggested_target?.target;
    if (target === undefined || !sameItem(target.item, product.item) || !(target.items_per_second > 0)) return "rate";
    return undefined;
}


/** Keep the known item of a lane fed from outside a cut, even if the edited pickup cannot take it. */
export function circuitCutSupply(
    whole: ImportBuild, selected: ReadonlySet<number>, removed: ReadonlySet<number>,
    known: Readonly<Record<string, ItemRef>>, answers: ImportInputs["answers"],
): ReadonlyMap<string, ItemRef> {
    const circuit = new Set(whole.entities.filter(e => e.circuit_filters !== undefined && selected.has(e.entity_number)).map(e => e.entity_number));
    const pickup_lines = new Set(whole.layout.inserter_lines.filter(i => circuit.has(i.entity_number)).map(i => i.source_line));
    const line_of_piece = new Map(whole.layout.lines.filter(l => pickup_lines.has(l.first)).flatMap(l => l.pieces.map(p => [p.entity_number, l.first] as const)));
    const external = new Set<string>();
    const internal = new Set<string>();
    for (const drop of whole.layout.drop_lanes) {
        const line = line_of_piece.get(drop.piece);
        if (line === undefined) continue;
        if (!removed.has(drop.inserter)) {
            for (const lane of drop.line === null ? [1, 2] : [drop.line]) internal.add(`lane-item:${line}:${lane}`);
        } else if (drop.line !== null) external.add(`lane-item:${line}:${drop.line}`);
    }
    return new Map([...external].flatMap(key => {
        if (known[key] === undefined || internal.has(key)) return [];
        const answer = answers[key];
        return [[key, isItemRef(answer) ? answer : known[key]]];
    }));
}


/**
 * Labs are not modelled: a paste is refused when an inserter has a lab at its pickup or drop tile (its one end or any
 * candidate of it), or when labs are its only machines. A lab that no inserter reaches, beside other machines, is not read.
 * Read from the prototype type, so a biolab counts.
 */
export function labsRefused(world: BuildWorld, geometry: BuildGeometry): boolean {
    const isLab = (entity_number: number) => world.entity(entity_number)?.prototype === "lab";
    if (!world.entities.some(e => e.prototype === "lab")) return false;
    if (!world.entities.some(e => e.placed && e.kind === "machine" && e.prototype !== "lab")) return true;
    return geometry.ends.some(end => [...end.source_candidates, ...end.sink_candidates].some(isLab));
}


/** The whole paste's transport edges that a cut's line ends follow (output-walk.ts) */
export const wholeEdgesOfPaste = (world: BuildWorld) => ({ whole_edges: wayOnEdges(world), whole_dead_ends: deadEndEdges(world) });


/** The recipes missing from the game data, by the blueprint entity number of the machine */
export function unknownRecipesOf(machines: ImportBuild["machines"], number_of: ReadonlyMap<number, number>, data: FactorioData): Map<number, string> {
    return new Map(machines.filter(machine => own(data.recipe, machine.recipe.name) === undefined)
        .map(machine => [number_of.get(machine.id)!, machine.recipe.name]));
}


/** Follow the existing whole-paste routes, including physical endpoints which never get config rows. */
export function unknownRecipeCauses(unknown: ReadonlyMap<number, string>, world: BuildWorld, geometry: BuildGeometry, flows: BuildFlows,
    data: FlowsData, fluid: ImportBuild["fluid_topology"], paste_notes: readonly ImportNote[]): ImportBuild["paste_causes"] {
    if (unknown.size === 0) return [];
    const next = new Map<number, Set<number>>();
    const link = (from: number, to: number) => {
        const ends = next.get(from) ?? new Set<number>();
        ends.add(to);
        next.set(from, ends);
    };
    for (const arm of geometry.ends) {
        const sources = arm.source !== null && arm.basis === "game" ? [arm.source.entity_number] : arm.source_candidates;
        const sinks = arm.sink !== null && arm.basis === "game" ? [arm.sink.entity_number] : arm.sink_candidates;
        for (const source of sources) link(source, arm.inserter);
        for (const sink of sinks) link(arm.inserter, sink);
    }
    for (const piece of world.pieces) {
        for (const receiving of world.lineAfter(piece)) link(piece.entity_number, receiving.entity_number);
        for (const side of piece.side_loads) link(piece.entity_number, side.receiver);
        const chest = piece.loader?.chest;
        if (chest == null) continue;
        if (piece.end === "output") link(chest, piece.entity_number);
        else link(piece.entity_number, chest);
    }
    const uncertain = new Set(geometry.problems.map(problem => problem.entity_number));
    for (const problem of world.problems) uncertain.add(problem.entity_number);
    for (const note of paste_notes) uncertain.add(note.entity_number);
    for (const entity of world.entities) {
        // A one-tile loader has no piece in the belt graph.
        if (entity.prototype === "loader-1x1") uncertain.add(entity.entity_number);
    }
    for (const drop of [...flows.drills, ...flows.left_out_drills, ...flows.recyclers]) {
        if ("target" in drop && drop.target !== null && drop.target !== undefined) {
            link(drop.entity_number, drop.target.entity_number);
            continue;
        }
        const entity = world.entity(drop.entity_number)!;
        const vector = own(data.mining_drills, entity.name)?.vector_to_place_result
            ?? own(data.crafting_machines, entity.name)?.vector_to_place_result;
        const v = prototypeVectorOf(vector);
        if (v === null || ![0, 4, 8, 12].includes(entity.direction) || ("reason" in drop && drop.reason === "two-targets")) {
            uncertain.add(drop.entity_number);
            continue;
        }
        const offset = turnedVector({ x: entity.mirror ? -v.x : v.x, y: v.y }, entity.direction);
        const target = world.entityAt(tileOf({ x: entity.position.x + offset.x, y: entity.position.y + offset.y }));
        if (target !== undefined) link(drop.entity_number, target.entity_number);
    }
    const fluid_consumers = new Map<string, Set<number>>();
    for (const machine of fluid?.machines ?? []) for (const box of machine.boxes) {
        if (box.role !== "input") continue;
        const consumers = fluid_consumers.get(box.system) ?? new Set<number>();
        consumers.add(machine.entity_number);
        fluid_consumers.set(box.system, consumers);
    }
    for (const machine of fluid?.machines ?? []) for (const box of machine.boxes) {
        if (box.role !== "output") continue;
        for (const consumer of fluid_consumers.get(box.system) ?? []) link(machine.entity_number, consumer);
    }
    for (const diagnostic of fluid?.diagnostics ?? []) {
        if (diagnostic.reason !== "missing-geometry" && diagnostic.reason !== "ambiguous-port") continue;
        if (diagnostic.entity_number !== undefined) uncertain.add(diagnostic.entity_number);
    }
    const scope = (entity_number: number) => {
        const seen = new Set([entity_number]);
        // An unknown recipe has no trustworthy fluid ports. A missing edge cannot
        // prove a cut independent of it. Include possible consumers for blocking only.
        for (const consumers of fluid_consumers.values()) {
            for (const consumer of consumers) seen.add(consumer);
        }
        const unresolved = new Set(uncertain);
        for (const number of seen) {
            const prototype = world.entity(number)?.prototype;
            if (prototype === "logistic-container" || prototype === "linked-container") unresolved.add(number);
            for (const receiving of next.get(number) ?? []) seen.add(receiving);
        }
        seen.delete(entity_number);
        return { entity_number, dependencies: [...seen].sort(byNumber), unresolved: [...unresolved].sort(byNumber) };
    };
    return [...unknown].map(([n, recipe]) => ({ code: "unknown-recipe" as const, recipe, ...scope(n) }));
}


export type Cut = Pick<Places, "belt_places" | "drill_places"> & {
    removed: ReadonlySet<number>;
    removed_belt_pieces: ReadonlySet<number>;
    /** Read the manual scope before an item is chosen, without asking for non-target export rates. */
    discovering_products: boolean;
    whole_fluid: ImportBuild["fluid_topology"];
    selected_inserters: ReadonlySet<number>;
    supply_items: ReadonlyMap<string, ItemRef>;
    requester_blockers: ReadonlyMap<number, RequesterBlocker>;
    outside_feed_keys: ReadonlySet<string>;
    /** The lanes that the whole paste settles without their question, and the outlets where it reads them */
    settled: { lanes: ReadonlySet<string>; outlets: ReadonlyMap<number, number> };
    feed_conflicts: NonNullable<FlowsInputs["feed_conflicts"]>;
    /** The lines of the whole paste that have a way on, as `<entity>/<transport line>`: a cut line with none drains where the whole paste has one */
    whole_edges: ReadonlySet<string>;
    singleItemFeeders: SingleItemFeeders;
    /** What the whole paste says of the drills onto a belt: a section no longer shows everything at the belt */
    drill_belts: DrillBelts;
    /** The lines of the whole paste that end as a dead end: a cut line ends there as a dead end too */
    whole_dead_ends: ReadonlySet<string>;
};


/** The place of each pickup piece on the path of its belt, and the inserters whose places collide where a belt has none */
export function pickupPlacesOf(world: BuildWorld, geometry: BuildGeometry, belts: readonly BeltId[]): { paths: Map<number, PlaceOnPath>; folded_ties: Set<number> } {
    const paths = new Map<number, PlaceOnPath>();
    const folded_ties = new Set<number>();
    for (const line of geometry.lines) {
        if (line.pickups.length === 0) continue;
        const lanes = belts.find(belt => belt.lines.includes(line.first))?.lanes;
        const path = pickupPathOf(world, line, { same_item: sameItem(lanes?.[0]?.ingredient, lanes?.[1]?.ingredient), landings: geometry.landings });
        if (path !== null) {
            for (const { piece } of line.pickups) paths.set(piece, path.get(piece)!);
            continue;
        }
        const pieces = new Set(line.pieces);
        const pickups = geometry.pickups.filter(pickup => pieces.has(pickup.piece));
        for (const inserter of foldedLaneTiesOf(world, line, pickups, geometry.copy_offset.value)) folded_ties.add(inserter);
    }
    return { paths, folded_ties };
}


/** A cut leaves an edge end of a pickup's lane unproved when an arm it removed touches the lane's path to that end. */
export function hasRemovedDownstreamActorOnEdgeEnd(world: BuildWorld, pickup: BeltPiece, pickup_lane: 1 | 2, removed_belt_pieces: ReadonlySet<number>): boolean {
    if (removed_belt_pieces.size === 0) return false;
    // Match laneEnds: a curved belt takes items in from a different direction than it sends them.
    const incomingOf = (piece: BeltPiece): number => {
        if (piece.shape === "right") return (piece.direction + 12) % 16;
        if (piece.shape === "left") return (piece.direction + 4) % 16;
        return piece.direction;
    };
    const seen = new Set<number>();
    let touched = false;
    let piece = pickup;
    let lane = pickup_lane;
    while ((piece.kind === "belt" || piece.kind === "underground") && !seen.has(piece.entity_number)) {
        seen.add(piece.entity_number);
        touched ||= removed_belt_pieces.has(piece.entity_number);
        const outputs = world.lineAfter(piece);
        if (outputs.length === 0) return touched;
        if (outputs.length !== 1) return false;
        const next = outputs[0];
        if (piece.kind === "underground" && piece.end === "input") {
            // The tunnel is absent from inputsOf: every surface input to the exit is a merge.
            if (world.inputsOf(next).length > 0) return false;
        } else {
            if (next.kind === "belt") {
                if (piece.direction !== incomingOf(next)) return false;
            } else if (next.kind !== "underground" || next.end !== "input" || next.direction !== piece.direction) {
                // A hood ends the lane that it holds back, whatever the cut removed. The other lane goes on.
                const hood = hoodLoadOf(world, piece, next);
                if (hood?.passing !== lane) return false;
                lane = hood.landing;
            }
            if (world.inputsOf(next).some(input => input.entity_number !== piece.entity_number)) return false;
        }
        piece = next;
    }
    return false;
}
