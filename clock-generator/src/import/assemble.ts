import { compareItems, isItemRef, ItemSet, recipeRef, sameItem, type ItemRef, type ItemQuality } from "../data/item-ref";
/**
 * The last step of the import: it runs the steps in their order (decode, world, geometry, flows, speeds, ids), builds
 * each step's slice of the game data from `FactorioData`, and writes the five lists of the configuration from what the
 * steps give, in the configuration's own types. It also gives the research block, the questions, the notes, the counts
 * of what is read and what is not, and what the layout view can draw.
 *
 * It writes the fields that the Sidecar's export wrote, by the export's rules, with three changes: no `sidecar_version`,
 * no `pickup_warnings` (a refused pickup is its unsupported capture and a note), and no `sink.drop` or `output_belt`.
 * `writeOutputLines` writes the `output_lines` section from the output lines that a walk of the belts gives; no step calls it yet.
 */
import * as O from "fp-ts/Option";
import type { BeltConfig, ChestConfig, InserterConfig, MachineConfiguration, MiningDrillConfig } from "../config/schema";
import type { OutputLines, OutputLinesFallback, OutputLinesGraph, OutputLinesLine, OutputLinesSideLoad, OutputLinesSplitter, OutputLinesTerminalLane } from "../config/output-lines";
import type { ResearchBase } from "../config/research-block";
import { inferSuggestedTarget, suggestedTargetOf } from "../config/suggested-target";
import { terminalFluidProducts, unsupportedFluidRefusalOf } from "../config/setpoint-check";
import assert from "../common/assert";
import { recipeWithItemQuality } from "../entities/machine/recipe/recipe-metadata";
import type { FactorioData } from "../data/factorio-data-types";
import { beltSpeedOf, laneItemsPerSecond } from "../entities/belt/belt-speed";
import { applyResearch } from "./apply-research";
import type { BlueprintEntityRead, FilterRead } from "./blueprint-entities";
import { burnerFuelsOf } from "./burner-fuels";
import { decodeBlueprint, type DecodeOutcome } from "./decode";
import { fluidTopologyOf } from "./fluid-topology";
import { modeledFluidProducts } from "../config/setpoint-refusal";
import { decodedItemRef, flowsOf, knownLaneItem, laneSettledEmpty, resolveInserterFilters, type BuildFlows, type FlowsData, type FlowsInputs } from "./flows";
import { foldedLaneTiesOf, geometryOf, pickupPathOf, type Basis, type Based, type BuildGeometry, type EndEntity, type GeometryData, type GeometryRow, type PickupProblem } from "./geometry";
import { idsOf, type BeltId, type BuildIds, type DrillId, type IdsData, type InserterId } from "./ids";
import type { DropLane, DropPosition, GeometryNoteField, GroundInserter, ImportBuild, ImportEntity, ImportList, ImportSpeed, ImportInputs, ImportNote, ImportOutcome, ImportProduct, ImportQuestion, ImportUnit, LayoutNotClocked, NoteCode, NotClockedCode, OutputEndAnswer, OutputLine, QuestionKind, ReadKind, RequesterBlocker } from "./outcome";
import { isPleaseCheck, NOT_CLOCKED_CODES, OUTPUT_END_ANSWERS, OUTPUT_END_DEFAULT, READ_KINDS, SHARING_ANSWERS } from "./outcome";
import { placesOf, questionLayoutOf, type Places } from "./question-layout";
import { cutLaneRoles, partsOf, productSections, removedEntities, selectedUnits, suppliedCutLanes, terminalProductsOf, type TerminalProduct } from "./parts";
import { speedsOf, type SpeedData, type SpeedResult } from "./speeds";
import { splitterFeedsOf } from "./splitter-feeds";
import { throttlesOf } from "./throttles";
import { admitWorldEntities, prototypeVectorOf, tileOf, turnedVector, worldOf, type BeltPiece, type BuildWorld, type Point, type PrototypeRow, type WorldData, type WorldProblemCode } from "./world";
import { outputLineComponents, outputLinesProblems } from "../config/output-lines";
import { lanesCapacityOf } from "../config/lane-capacity-validator";
import { endsOfDrops } from "../config/output-lines-plan";
import { outputLineDropKey, outputLineOf } from "../entities/belt/join/output-line";
import { deadEndEdges, walkOutputLines, wayOnEdges, type OutputWalk } from "./output-walk";

// ---------------------------------------------------------------- the data each step takes, from the game data

/** The effects a module or a beacon can give, as the speeds' data names them */
type SpeedEffectName = NonNullable<SpeedData["beacon"][string]["allowed_effects"]>[number];

const own = <T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined =>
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

/** The ids' slice: each crafting machine's type, burner fuel categories and subgroup, as the game data holds them */
export function idsDataOf(data: FactorioData): IdsData {
    return {
        crafting_machines: Object.fromEntries(Object.entries(data.crafting_machine).map(([name, row]) => [name, {
            type: row.type,
            burner_fuel_categories: row.burner_fuel_categories ?? [],
            subgroup: row.subgroup,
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
export const LEFT_OUT_DRILL_NOTES: Record<BuildFlows["left_out_drills"][number]["reason"], NoteCode> = {
    "no-target": "drill:no-target", "two-targets": "drill:two-targets", "onto-belt": "drill:onto-belt", "no-ore-item": "drill:no-ore-item", "no-data": "drill:no-data",
};
export const RECYCLER_NOTES: Record<NonNullable<BuildFlows["recyclers"][number]["reason"]>, NotClockedCode> = {
    "no-target": "recycler:no-target", "two-targets": "recycler:two-targets", "no-data": "recycler:no-data",
};
export const SPEED_UNREAD_NOTES: Record<SpeedUnreadReason, NoteCode> = {
    "beacon-mix": "speeds:beacon-mix", quality: "speeds:quality", "rounding-tie": "speeds:rounding-tie", "effect-limit": "speeds:effect-limit",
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
const BELT_LEFT_OUT_NOTES: Record<"no-value" | "no-item", NoteCode> = { "no-value": "belt-left-out:no-value", "no-item": "belt-left-out:no-item" };
export const LEFT_OUT_DRILL_ID_NOTES: Record<BuildIds["left_out_drills"][number]["reason"], NoteCode> = { "no-ore": "drill-left-out:no-ore", "target-has-no-id": "drill-left-out:target-has-no-id" };
export const ID_PROBLEM_NOTES: Record<BuildIds["problems"][number]["code"], NoteCode> = {
    "bad-input": "ids-problem:bad-input", "bad-entry": "ids-problem:bad-entry", "no-machine-data": "ids-problem:no-machine-data",
};
/** The reasons a belt pickup is refused: the geometry's problems, and a pickup that another belt side-loads onto */
export type PickupRefusal = PickupProblem | "side-loaded";
export const PICKUP_NOTES: Record<PickupRefusal, NoteCode> = {
    bend: "pickup:bend", splitter: "pickup:splitter", unsupported: "pickup:unsupported", inline: "pickup:inline", "side-loaded": "pickup:side-loaded",
};

// ---------------------------------------------------------------- small helpers

const byNumber = (a: number, b: number) => a - b;
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** The game's filters that block a slot: no item may go into it */
const BLOCKING_FILTERS: readonly string[] = ["no-item", "deconstruction-planner"];
const QUESTION_ORDER: readonly QuestionKind[] = ["drill-ore", "lane-item", "lane-export", "lane-sharing", "output-end"];
const SPEED_LISTS: readonly ImportSpeed["list"][] = ["machines", "drills", "chests"];
const MACHINE_TYPES: readonly string[] = ["assembling-machine", "furnace"];
const CHEST_TYPES: readonly string[] = ["container", "logistic-container", "linked-container", "infinity-container"];
const VEHICLE_TYPES: readonly string[] = ["car", "cargo-wagon"];
const BELT_TYPES: readonly string[] = ["transport-belt", "underground-belt", "splitter", "loader", "loader-1x1"];
const BEACON_TYPES: readonly string[] = ["beacon"];
const DRILL_TYPES: readonly string[] = ["mining-drill"];
const INSERTER_TYPES: readonly string[] = ["inserter"];

/** The kind `read` counts an entity of this game type as; null for a type the import does not read */
function readKindOf(type: string | null): Exclude<ReadKind, "belt"> | null {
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

const position = (e: BlueprintEntityRead) => ({ x: e.position.x, y: e.position.y });

/**
 * The crafting machines of the ids' types that get no row, by entity number, each with the first reason that holds, in the
 * order of the ids' loop: no data row, a recipe a wired circuit sets, no recipe (a recycler whose results go nowhere the
 * import reads, a furnace the flows name as making nothing known, else any machine), then the numbering rule (the crusher,
 * else any machine).
 */
function notClockedOf(world: BuildWorld, entities: readonly BlueprintEntityRead[], flows: BuildFlows, ids: BuildIds): LayoutNotClocked[] {
    const read = new Set(entities.map((e) => e.entity_number));
    const with_recipe = new Set(entities.filter((e) => typeof e.recipe === "string" && e.recipe !== "").map((e) => e.entity_number));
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
        .filter((e) => e.kind === "machine" && e.prototype !== null && MACHINE_TYPES.includes(e.prototype) && !rows.has(e.entity_number) && read.has(e.entity_number))
        .sort((a, b) => a.entity_number - b.entity_number)
        // the name, place and direction of the entity the world keeps, the first of its number
        .map((e) => ({ entity_number: e.entity_number, name: e.name, position: { x: e.position.x, y: e.position.y }, direction: e.direction, code: reasonOf(e.entity_number, e.prototype!) }));
}

/** Collects notes once each, and sorts them by entity number, code, lane and field */
class Notes {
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
const worstOf = (...bases: Basis[]): Basis[] => [...new Set(bases.filter(needsBasisNote))];

/** The one value all give, else `unknown` */
const mergedOf = <T>(values: readonly T[], unknown: T): T => (values.every((v) => v === values[0]) ? values[0] : unknown);

/** A filter row with an item, or a note for one without */
function itemsOfFilters(rows: readonly FilterRead[] | undefined, onMissing: () => void): FilterRead[] {
    const out: FilterRead[] = [];
    for (const row of [...(rows ?? [])].sort((a, b) => a.index - b.index)) {
        if (row.item === undefined || row.item === "") onMissing();
        else out.push(row);
    }
    return out;
}

// ---------------------------------------------------------------- the import

/** The build of a pasted blueprint, or why there is none. Pure: it reads only its arguments. */
export function assembleImport(text: string, inputs: ImportInputs, data: FactorioData): ImportOutcome {
    const decoded = decodeBlueprint(text);
    if (decoded.kind === "problem") return { kind: "problem", problem: decoded.problem };
    const { entities, invalid, duplicates } = admitWorldEntities(decoded.entities);
    const world_data = worldDataOf(data);
    const world = worldOf(entities, world_data);
    // the whole paste, before any cut: a selection cannot avoid the refusal
    if (labsRefused(world, entities, data)) return { kind: "problem", problem: "labs" };
    const input_notes = new Notes();
    for (const entry of invalid) input_notes.add("world:bad-entity", entry.entity_number, { subject_name: entry.name });
    for (const [number, duplicate] of duplicates) input_notes.add("world:duplicate-number", number, { duplicate });
    const paste_notes = input_notes.list();
    const inserter_filters = resolveInserterFilters(entities, inputs.inserter_filters);
    const assembled = assemble(entities, inputs, data, world, paste_notes, inserter_filters, decoded);
    if ("kind" in assembled) return assembled;
    const { build: whole, all_units, products, outside_feed_keys, geometry } = assembled;
    const scope = inputs.product === undefined ? selectedUnits(whole, inputs.selection) : [];
    if (inputs.product === undefined && scope.length === 0) return whole;
    const answers: Record<string, ItemRef> = {};
    for (const line of whole.layout.lines) {
        const belt = whole.belts.find(b => b.id === line.belt);
        for (const [index, lane] of (belt?.lanes ?? []).entries()) {
            const number = line.lane_lines?.[index];
            if (number !== undefined && lane.ingredient !== null) answers[`lane-item:${line.first}:${number}`] = lane.ingredient;
        }
    }
    const assembleCut = (kept: ImportUnit[], product?: ItemRef, discovering_products = false) => {
        const removed = removedEntities(all_units, kept);
        const removed_belt_pieces = new Set<number>();
        for (const { inserter, source, sink } of geometry.ends) {
            if (!removed.has(inserter)) continue;
            if (source?.target === "belt") removed_belt_pieces.add(source.entity_number);
            if (sink?.target === "belt") removed_belt_pieces.add(sink.entity_number);
        }
        const cut_entities = entities.filter(e => !removed.has(e.entity_number));
        const selected_inserters = new Set(kept.flatMap(u => u.inserters));
        return assemble(cut_entities, {
            ...inputs, answers: { ...answers, ...inputs.answers }, product,
            ...(product !== undefined && { setpoint: { ...inputs.setpoint, item: product } }),
        }, data, worldOf(cut_entities, world_data), paste_notes.filter(note => !removed.has(note.entity_number)), inserter_filters, decoded, {
            removed, removed_belt_pieces, whole_fluid: whole.fluid_topology, selected_inserters, outside_feed_keys, discovering_products,
            feed_conflicts: new Map(whole.questions.flatMap(q => q.feed_conflict === undefined ? [] : [[q.key, q.feed_conflict] as const])),
            supply_items: circuitCutSupply(whole, selected_inserters, removed, answers, inputs.answers),
            requester_blockers: new Map(whole.requester_blockers?.map(blocker => [blocker.entity_number, blocker])),
            belt_places: new Map(whole.layout.lines.map(l => [l.first, l.place])),
            drill_places: new Map(whole.layout.drills.map(d => [d.entity_number, d.place])),
            ...wholeEdgesOfPaste(world),
        });
    };
    const cutReply = (cut: ImportBuild, kept: ImportUnit[], choices: ImportBuild["products"], product?: ItemRef): ImportBuild => ({
        ...cut,
        paste_causes: whole.paste_causes,
        units: whole.units, parts: whole.parts, products: choices,
        ...(whole.missing_circuit_recipes && { missing_circuit_recipes: whole.missing_circuit_recipes }),
        selection: {
            ...(product !== undefined && { product }),
            units: kept.map(u => u.key), parts: [...new Set(kept.map(u => u.part))].sort(byNumber), lanes: cut.selection!.lanes,
        },
        whole: {
            machines: whole.machines, drills: whole.drills, inserters: whole.inserters, belts: whole.belts, chests: whole.chests, layout: whole.layout, entities: whole.entities,
            paste_causes: whole.paste_causes,
            ...(whole.ground_inserters && { ground_inserters: whole.ground_inserters }),
            output_lines: whole.output_lines, output_lines_item: whole.output_lines_item,
            ...(whole.fluid_topology && { fluid_topology: whole.fluid_topology }),
        },
    });

    const chooseProduct = (item: ItemRef | undefined, candidates: TerminalProduct[], pending: ImportBuild, units: ImportUnit[]): ImportOutcome => {
        const product = candidates.find(candidate => sameItem(candidate.item, item));
        const choice = pending.products?.find(candidate => sameItem(candidate.item, product?.item));
        if (product === undefined || choice === undefined || choice.units.length === 0) return pending;
        const kept = units.filter(unit => choice.units.includes(unit.key));
        const picked = assembleCut(kept, product.item);
        if ("kind" in picked) return picked;
        const unavailable = unavailableProduct(product, picked);
        if (unavailable !== undefined) {
            choice.unavailable = unavailable;
            return pending;
        }
        return cutReply(picked.build, kept, pending.products, product.item);
    };
    if (inputs.product !== undefined) return chooseProduct(inputs.product, products, whole, all_units);

    const discovery = assembleCut(scope, undefined, true);
    if ("kind" in discovery) return discovery;
    if (discovery.build.machines.length === 0) return whole;
    const choices = productSections(discovery.products, scope);
    if (discovery.build.suggested_target !== null || choices.length <= 1) {
        const ordinary = assembleCut(scope);
        if ("kind" in ordinary) return ordinary;
        return cutReply(ordinary.build, scope, choices.length > 1 ? undefined : choices);
    }

    const pending = cutReply(discovery.build, scope, choices);
    return chooseProduct(inputs.section_product, discovery.products, pending, scope);
}

function unavailableProduct(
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
function circuitCutSupply(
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
function labsRefused(world: BuildWorld, entities: readonly BlueprintEntityRead[], data: FactorioData): boolean {
    const isLab = (entity_number: number) => world.entity(entity_number)?.prototype === "lab";
    if (!world.entities.some(e => e.prototype === "lab")) return false;
    if (!world.entities.some(e => e.placed && e.kind === "machine" && e.prototype !== "lab")) return true;
    const geometry = geometryOf(world, entities, geometryDataOf(data));
    return geometry.ends.some(end => [...end.source_candidates, ...end.sink_candidates].some(isLab));
}

/** The whole paste's transport edges that a cut's line ends follow (output-walk.ts) */
const wholeEdgesOfPaste = (world: BuildWorld) => ({ whole_edges: wayOnEdges(world), whole_dead_ends: deadEndEdges(world) });

/** Follow the existing whole-paste routes, including physical endpoints which never get config rows. */
function qualityModuleCauses(owners: readonly number[], world: BuildWorld, geometry: BuildGeometry, flows: BuildFlows,
    data: FlowsData, fluid: ImportBuild["fluid_topology"], paste_notes: readonly ImportNote[]): ImportBuild["paste_causes"] {
    if (owners.length === 0) return [];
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
        if ("target" in drop && drop.target !== null) {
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
    return owners.map(entity_number => {
        const seen = new Set([entity_number]);
        const unresolved = new Set(uncertain);
        for (const number of seen) {
            const prototype = world.entity(number)?.prototype;
            if (prototype === "logistic-container" || prototype === "linked-container") unresolved.add(number);
            for (const receiving of next.get(number) ?? []) seen.add(receiving);
        }
        seen.delete(entity_number);
        return { code: "quality-module", entity_number, dependencies: [...seen].sort(byNumber), unresolved: [...unresolved].sort(byNumber) };
    });
}

type Cut = Pick<Places, "belt_places" | "drill_places"> & {
    removed: ReadonlySet<number>;
    removed_belt_pieces: ReadonlySet<number>;
    /** Read the manual scope before an item is chosen, without asking for non-target export rates. */
    discovering_products: boolean;
    whole_fluid: ImportBuild["fluid_topology"];
    selected_inserters: ReadonlySet<number>;
    supply_items: ReadonlyMap<string, ItemRef>;
    requester_blockers: ReadonlyMap<number, RequesterBlocker>;
    outside_feed_keys: ReadonlySet<string>;
    feed_conflicts: NonNullable<FlowsInputs["feed_conflicts"]>;
    /** The lines of the whole paste that have a way on, as `<entity>/<transport line>`: a cut line with none drains where the whole paste has one */
    whole_edges: ReadonlySet<string>;
    /** The lines of the whole paste that end as a dead end: a cut line ends there as a dead end too */
    whole_dead_ends: ReadonlySet<string>;
};

/** A cut leaves an edge end unproved when an arm it removed touches the in-line path to that end. */
function hasRemovedDownstreamActorOnEdgeEnd(world: BuildWorld, pickup: BeltPiece, removed_belt_pieces: ReadonlySet<number>): boolean {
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
                // This includes a side load into a hood, even though the hood stops one lane.
                return false;
            }
            if (world.inputsOf(next).some(input => input.entity_number !== piece.entity_number)) return false;
        }
        piece = next;
    }
    return false;
}

function assemble(
    entities: readonly BlueprintEntityRead[], inputs: ImportInputs, data: FactorioData, world: BuildWorld,
    paste_notes: readonly ImportNote[], inserter_filters: ReturnType<typeof resolveInserterFilters>,
    blueprint: Pick<Extract<DecodeOutcome, { kind: "blueprint" }>, "tiles" | "version">, cut?: Cut,
): { build: ImportBuild; geometry: BuildGeometry; all_units: ImportUnit[]; products: TerminalProduct[]; outside_feed_keys: ReadonlySet<string> }
    | Extract<ImportOutcome, { kind: "problem" }> {
    // (a) each step's data, built from the game data and typed as the step takes it
    const geometry_data: GeometryData = geometryDataOf(data);
    const flows_data: FlowsData = flowsDataOf(data);
    const speed_data: SpeedData = speedDataOf(data);
    const ids_data: IdsData = idsDataOf(data);

    const answers = inputs.answers ?? {};
    const flows_inputs: FlowsInputs = { answers,
        ...(cut && { supply_items: cut.supply_items, requester_blockers: cut.requester_blockers, outside_feed_keys: cut.outside_feed_keys,
            feed_conflicts: cut.feed_conflicts, find_section_supplies: true }),
        ...(inputs.setpoint?.item !== undefined && { setpoint: { item: inputs.setpoint.item } }) };
    const geometry: BuildGeometry = geometryOf(world, entities, geometry_data);
    const flows = flowsOf(world, geometry, entities, flows_inputs, flows_data, inserter_filters);
    if (cut === undefined && flows.silo_filter_mismatch !== undefined) {
        return { kind: "problem", problem: "silo-belt-filter-quality-mismatch", entity_number: flows.silo_filter_mismatch };
    }
    const speeds: SpeedResult = speedsOf(entities, world, speed_data);
    const ids: BuildIds = idsOf(world, entities, geometry, flows, ids_data);
    // The drop still describes the pasted lane. It does not become a config row or an export of the cut.
    const omitted_supplies = new Set([...(flows.section_supplies?.unused ?? []), ...(flows.section_supplies?.unlinked ?? [])]);
    const selected_inserters = new Set([...(cut?.selected_inserters ?? [])].filter(inserter => !omitted_supplies.has(inserter)));
    const cut_lanes = cut === undefined ? [] : cutLaneRoles(geometry, flows, entities, data, selected_inserters, inserter_filters);
    const supplied_lanes = cut === undefined ? new Set<string>()
        : suppliedCutLanes(geometry, flows, entities, data, selected_inserters, inserter_filters);
    // the inserters that empty a lane into a voiding chest: left out, and the lane they empty is asked the rate it exports at (a line whose item is still asked may give either lane)
    const throttles = throttlesOf(world, geometry, entities, (first) => {
        const line = ids.lines.find((l) => l.line === first);
        return line?.why === "open" ? [1, 2] : (ids.belts.find((b) => b.id === line?.belt)?.lane_lines ?? []);
    });

    const notes = new Notes();
    for (const note of paste_notes) notes.add(note.code, note.entity_number, note);
    const entity_of = new Map(entities.map((e) => [e.entity_number, e]));
    const speed_of = new Map(speeds.rows.map((row) => [row.entity_number, row]));
    const line_of = new Map(geometry.lines.map((line) => [line.first, line]));
    const pickup_of = new Map(geometry.pickups.map((p) => [p.inserter, p]));
    const drop_of = new Map(geometry.drops.map((d) => [d.inserter, d]));
    const ends_of = new Map(geometry.ends.map((e) => [e.inserter, e]));

    // ------------------------------------------------ machines
    const furnace_recipe = new Map(flows.machines.map(m => [m.entity_number, m]));
    const recipeOfMachine = (n: number): string => {
        const placed = world.entity(n);
        return (placed?.prototype === "furnace" ? furnace_recipe.get(n)?.recipe : entity_of.get(n)?.recipe) ?? "";
    };
    const percent = (value: { toDecimal(): number } | undefined): number => (value === undefined ? 0 : value.toDecimal());
    const machines: MachineConfiguration[] = ids.machines.map((m) => {
        const e = entity_of.get(m.entity_number)!;
        const row = speed_of.get(m.entity_number);
        const recipe_quality = furnace_recipe.get(m.entity_number)?.quality ?? e.recipe_quality ?? "normal";
        const crafting_speed = row?.crafting_speed?.toDecimal() ?? own(data.crafting_machine, e.name)?.crafting_speed ?? 1;
        return {
            id: m.id,
            recipe: recipeRef(recipeOfMachine(m.entity_number), recipe_quality as ItemQuality),
            productivity: percent(row?.productivity),
            crafting_speed,
            ...(row?.energy_consumption_bonus !== undefined && { energy_consumption_bonus: row.energy_consumption_bonus.toDecimal() }),
            prototype: e.name,
            quality: e.quality as MachineConfiguration["quality"],
            position: position(e),
            ...(m.result_target !== null && { result_target: m.result_target }),
        } as MachineConfiguration;
    });

    const machine_base = machines.map(m => ({ id: m.id, recipe: m.recipe.name, productivity: m.productivity }));
    // A cut needs the item before it can ask which rates leave its belts. Caps only lower the rate of that same item.
    let cut_target = inputs.setpoint?.item;
    if (cut !== undefined && !cut.discovering_products && cut_target === undefined) {
        const researched = applyResearch({ machines, inserters: [], belts: [] }, {
            machines: machine_base, drills: [], silos: [], inserters: [], belts: [],
        }, inputs.research, data);
        cut_target = O.toNullable(inferSuggestedTarget(researched.build.machines, flows.internal_items))?.item ?? null;
    }

    // ------------------------------------------------ the questions: the flows' two kinds and the sharing of a line
    const own_places = placesOf(world, geometry, DRILL_TYPES);
    const places = { ...own_places, ...(cut !== undefined && {
        belt_places: cut.belt_places,
        drill_places: new Map([...own_places.drill_places].map(([n, place]) => [n, cut.drill_places.get(n) ?? place])),
    }) };
    const { drill_places, arm_lines, belt_places, line_of_piece } = places;

    const questions: ImportQuestion[] = flows.questions.map((q) => ({
        key: q.key,
        kind: q.type,
        subject: {
            label: q.type === "drill-ore" ? `Drill ${drill_places.get(q.subject.entity_number) ?? q.subject.entity_number}` : `Belt ${belt_places.get(q.subject.entity_number) ?? q.subject.entity_number}`,
            entity_number: q.subject.entity_number,
            ...(q.subject.lane !== undefined && { lane: q.subject.lane }),
        },
        candidates: [...q.candidates],
        ...(q.reason && { reason: q.reason }),
        ...(q.suggested_fuel !== undefined && { suggested_fuel: q.suggested_fuel }),
        ...(q.feed_conflict !== undefined && { feed_conflict: q.feed_conflict }),
    }));

    // (f) where the blueprint cannot show whether the copies share a line, and the user has more than one copy, it asks
    const copies = inputs.setpoint?.copies ?? 1;
    const sharing_answer = new Map<number, (typeof SHARING_ANSWERS)[number]>();
    for (const first of arm_lines) {
        const line = line_of.get(first)!;
        if (!line.sharing.some((s) => s.basis === "default") || !(copies > 1)) continue;
        const key = `lane-sharing:${first}`;
        const answer = own(answers, key);
        const sharing = SHARING_ANSWERS.find(value => !isItemRef(answer) && value === answer);
        if (sharing !== undefined) {
            sharing_answer.set(first, sharing);
            continue;
        }
        questions.push({ key, kind: "lane-sharing", subject: { label: `Belt ${belt_places.get(first)}`, entity_number: first }, candidates: [...SHARING_ANSWERS] });
    }
    // the lanes that a throttle empties: each asks how many items a second leave it; an answer above 0 makes the lane an export at that rate.
    // Only a lane whose one item is known is asked: not while its item is asked or depends on an answer, nor an empty lane
    const export_lanes = cut === undefined ? throttles
        : cut.discovering_products ? [] : cut_lanes.filter(l => l.role === "drops" && !sameItem(l.item, cut_target));
    const throttle_lanes = [...new Set(export_lanes.map((t) => `${t.line}:${t.lane}`))].map((key) => key.split(":").map(Number) as [number, 1 | 2])
        .filter(([first, lane]) => knownLaneItem(flows, first, lane) !== null);
    const rate_of = new Map<string, number>();
    for (const [first, lane] of throttle_lanes) {
        const key = `lane-export:${first}:${lane}`;
        const text = own(answers, key);
        const answer = !isItemRef(text) && typeof text === "string" ? Number(text) : NaN;
        if (Number.isFinite(answer) && answer > 0) {
            rate_of.set(`${first}:${lane}`, answer);
            continue;
        }
        const item = knownLaneItem(flows, first, lane);
        assert(item !== null, "An export rate requires an item");
        questions.push({ key, kind: "lane-export", subject: { label: `Belt ${belt_places.get(first)}`, entity_number: first, lane, item }, candidates: [] });
    }
    const asksRate = (first: number, lane: number) => throttle_lanes.some(([f, l]) => f === first && l === lane);
    questions.sort((a, b) => QUESTION_ORDER.indexOf(a.kind) - QUESTION_ORDER.indexOf(b.kind) || a.subject.entity_number - b.subject.entity_number || (a.subject.lane ?? 0) - (b.subject.lane ?? 0));

    // ------------------------------------------------ drills (g)
    const drill_flow = new Map(flows.drills.map((d) => [d.entity_number, d]));
    const drillDraft = (d: DrillId) => {
        const e = entity_of.get(d.entity_number)!;
        const row = speed_of.get(d.entity_number);
        const item = drill_flow.get(d.entity_number)?.ore?.item ?? null;
        return {
            id: d.id,
            type: e.name as MiningDrillConfig["type"],
            mined_item_name: item,
            speed_bonus: row?.speed_bonus?.toDecimal() ?? 0,
            productivity: percent(row?.productivity),
            target: d.target,
            position: position(e),
            direction: e.direction,
        };
    };
    const drills: MiningDrillConfig[] = ids.drills.map(drill => {
        const draft = drillDraft(drill);
        assert(draft.mined_item_name !== null, "An admitted drill requires a mined item");
        return { ...draft, mined_item_name: draft.mined_item_name };
    });

    // ------------------------------------------------ belts (d): each id is one physical line (the merge below is of that one line)
    const beltRow = (b: BeltId): BeltConfig => {
        const lines = b.lines.map((n) => line_of.get(n)).filter((l): l is NonNullable<typeof l> => l !== undefined);
        const first = line_of.get(b.first_line) ?? lines[0];
        const pickups = lines.flatMap((l) => l.pickups);
        const flows_of_lines = lines.map((l) => l.flow_direction).filter((f): f is Based<number | null> => f !== null);
        const flow_values = flows_of_lines.map((f) => f.value);
        const flow = flow_values.length > 0 ? mergedOf<number | null>(flow_values, null) : null;
        const lanes = b.lanes.map((lane, index) => {
            const line = b.lane_lines?.[index] ?? null;
            const out: Record<string, unknown> = { ingredient: lane.ingredient, stack_size: 1 };
            const rate = line === null ? undefined : lines.map((l) => rate_of.get(`${l.first}:${line}`)).find((r) => r !== undefined);
            const asked = line !== null && lines.some((l) => asksRate(l.first, line));
            if (rate !== undefined && lane.ingredient !== null) out.consumption_per_second = rate;
            const takes = line !== null && cut_lanes.find(l => l.role === "takes" && l.lane === line && lines.some(b => b.first === l.line));
            // only a lane that shows a supply field takes a supply answer: not while its item waits for an answer, nor an
            // empty lane, nor one whose item the selected pickup's filters block
            if (takes && supplied_lanes.has(`${takes.line}:${takes.lane}`)) {
                const supply = Number(own(answers, `lane-supply:${takes.line}:${takes.lane}`));
                if (Number.isFinite(supply) && supply > 0) out.supply_rate = supply;
            }
            if (pickups.length > 0 && !asked) {
                out.lane_end = { kind: line === null ? "unknown" : mergedOf(pickups.map((p) => p.lane_ends[line - 1].value), "unknown") };
            }
            if (line !== null) {
                const values = lines.map(l => {
                    const sharing = l.sharing[line - 1];
                    const inferred = (copies > 1 || geometry.copy_offset.value !== null) && sharing.basis !== "default";
                    return sharing_answer.get(l.first) ?? (inferred ? sharing.value : null);
                });
                if (values.every((v) => v !== null)) out.sharing = mergedOf(values, "shared");
            }
            return out;
        });
        return {
            id: b.id,
            type: first.belt_type.value,
            ...(flow !== null && { flow_direction: flow }),
            lanes,
            ...(lanes.some((l) => l.consumption_per_second !== undefined) && { strategy: "export" }),
        } as unknown as BeltConfig;
    };
    const belts: BeltConfig[] = ids.belts.map(beltRow);

    // ------------------------------------------------ a buffer chest whose limit leaves it no slot: left out, with the inserters at it
    const storageOf = (e: BlueprintEntityRead): number => e.bar ?? e.inventory?.bar ?? (own(data.chest, e.name) as { inventory_size?: number } | undefined)?.inventory_size ?? 0;
    const no_slots = new Set(ids.chests.filter((c) => c.chest_type === "buffer-chest" && storageOf(entity_of.get(c.entity_number)!) <= 0).map((c) => c.id));
    for (const c of ids.chests) if (no_slots.has(c.id)) notes.add("chest:no-slots", c.entity_number);
    const atNoSlots = (end: { type: string; id: number }) => end.type === "chest" && no_slots.has(end.id);
    // a throttle and its chest are left out too
    const throttle_inserters = new Set(throttles.map((t) => t.inserter));
    const throttle_chests = new Set(throttles.map((t) => t.chest));
    // an inserter left out gets one note, the first that holds: a throttle, its pickup, its drop
    const left_out_inserters = new Set<number>();
    const leaveOut = (code: NoteCode, entity_number: number) => {
        if (left_out_inserters.has(entity_number)) return;
        left_out_inserters.add(entity_number);
        notes.add(code, entity_number);
    };
    for (const t of throttles) {
        leaveOut("inserter-left-out:throttle", t.inserter);
        notes.add("chest:throttle", t.chest);
    }
    for (const n of flows.section_supplies?.unused ?? []) leaveOut("inserter-left-out:unused-supply", n);
    for (const n of flows.section_supplies?.unlinked ?? []) leaveOut("inserter-left-out:splitter-supply", n);
    const kept_inserters = ids.inserters.filter((i) => {
        if (omitted_supplies.has(i.entity_number)) return false;
        if (atNoSlots(i.source)) leaveOut(LEFT_OUT_INSERTER_NOTES.pickup, i.entity_number);
        else if (atNoSlots(i.sink)) leaveOut(LEFT_OUT_INSERTER_NOTES.drop, i.entity_number);
        return !atNoSlots(i.source) && !atNoSlots(i.sink) && !throttle_inserters.has(i.entity_number);
    });
    // A chest used only by omitted supplies leaves with them. It still has a physical inserter at it.
    const touched = new Set<number>();
    const omitted_supply_chests = new Set<number>();
    for (const { inserter, source, sink } of geometry.ends) {
        const chests = omitted_supplies.has(inserter) ? omitted_supply_chests : touched;
        if (source?.target === "chest") chests.add(source.entity_number);
        if (sink?.target === "chest") chests.add(sink.entity_number);
    }
    const filled_ids = new Set([...ids.drills.map((d) => d.target), ...ids.machines.map((m) => m.result_target)].filter((t) => t?.type === "chest").map((t) => t!.id));
    const filled = new Set(ids.chests.filter((c) => filled_ids.has(c.id)).map((c) => c.entity_number));
    for (const chest of omitted_supply_chests) if (touched.has(chest) || filled.has(chest)) omitted_supply_chests.delete(chest);
    // A chest with no inserter, drill or machine at it gets its own note.
    // a chest already left out keeps its one note
    const left_out = new Set([...ids.chests.filter((c) => no_slots.has(c.id)).map((c) => c.entity_number), ...throttle_chests]);
    const untouched = new Set(world.entities.filter((e) => CHEST_TYPES.includes(e.prototype ?? "")
        && !touched.has(e.entity_number) && !filled.has(e.entity_number) && !omitted_supply_chests.has(e.entity_number)
        && !left_out.has(e.entity_number)).map((e) => e.entity_number));
    for (const n of untouched) notes.add("chest:untouched", n);
    const used_requester_ids = new Set(kept_inserters.flatMap(i => flows.requester_arms?.has(i.entity_number) ? [i.source.id] : []));
    const kept_chests = ids.chests.filter((c) => !no_slots.has(c.id) && !throttle_chests.has(c.entity_number)
        && !untouched.has(c.entity_number) && !omitted_supply_chests.has(c.entity_number)
        && (c.name !== "requester-chest" || c.chest_type !== "infinity-chest" || used_requester_ids.has(c.id)));
    // a chest an inserter touches that has no chest row is read, and left out: its flows give it no one item, or it is linked to others
    const chest_rows = new Set(ids.chests.map((c) => c.entity_number));
    for (const e of world.entities) {
        if (!touched.has(e.entity_number) || chest_rows.has(e.entity_number)) continue;
        if (e.prototype === "linked-container") notes.add("chest:linked", e.entity_number);
        else if (e.prototype === "container" || e.prototype === "logistic-container") notes.add("chest:item-unknown", e.entity_number);
    }

    // ------------------------------------------------ inserters (b, e)
    const paths = new Map<number, [number, number]>();
    const folded_ties = new Set<number>();
    if ((inputs.setpoint?.copies ?? 1) <= 1) {
        for (const line of geometry.lines) {
            if (line.pickups.length === 0) continue;
            const path = pickupPathOf(world, line);
            if (path !== null) {
                for (const { piece } of line.pickups) paths.set(piece, path.get(piece)!);
            } else {
                const pickups = geometry.pickups.filter(pickup => line_of_piece.get(pickup.piece) === line.first);
                for (const inserter of foldedLaneTiesOf(world, line, pickups, geometry.copy_offset.value)) folded_ties.add(inserter);
            }
        }
    }
    const splitter_feeds = splitterFeedsOf(world, geometry, flows.drop_hands, ids.belts, kept_inserters, entity_of);
    const inserterRow = (i: InserterId, notes: Notes): InserterConfig => {
        const e = entity_of.get(i.entity_number)!;
        let source: Record<string, unknown> = { type: i.source.type, id: i.source.id };
        if (i.source.type === "belt") {
            const pickup = pickup_of.get(i.entity_number);
            const piece = pickup === undefined ? undefined : world.entity(pickup.piece);
            const entity_type = piece?.prototype ?? undefined;
            let layout = pickup?.pickup_layout.value ?? null;
            const length = pickup?.pickup_length.value ?? null;
            let refusal: PickupRefusal | null = pickup?.supply_problem.value ?? pickup?.problem.value ?? null;
            if (length === null || layout === null || entity_type === undefined) refusal ??= "unsupported";
            const source_belt = ids.belts.find(belt => belt.id === i.source.id);
            const physical_lines = source_belt?.lane_lines ?? null;
            const lines = layout?.startsWith("bend-") ? physical_lines : null;
            const legacy_bend = layout === "bend-right-upstream" && !e.mirror;
            const mapped_bend = layout?.startsWith("bend-") && !legacy_bend;
            // The unmirrored right upstream control has no record for a belt with an item on physical line 2 only.
            const line2_only = lines !== null && source_belt !== undefined && source_belt.lanes[lines.indexOf(1)]?.ingredient === null
                && source_belt.lanes[lines.indexOf(2)]?.ingredient != null;
            if ((legacy_bend && line2_only)
                || (mapped_bend && (lines === null || e.name !== "stack-inserter" || e.quality !== "legendary"))) {
                refusal ??= "bend";
                layout = null;
            }
            const midpoint = pickup === undefined ? undefined : paths.get(pickup.piece);
            const path_position = refusal === null && midpoint !== undefined && physical_lines?.length
                ? Object.fromEntries(physical_lines.map((line, index) => [index + 1, midpoint[line - 1]])) : undefined;
            source = {
                ...source,
                ...(splitter_feeds.has(i.entity_number) && { splitter_feeds: splitter_feeds.get(i.entity_number) }),
                ...(path_position !== undefined && { path_position }),
                ...(mapped_bend && refusal === null && lines !== null && { pickup_lane_lines: lines }),
                ...(pickup?.near_lane.value != null && { near_lane: pickup.near_lane.value }),
                ...(length !== null && { pickup_length: length }),
                ...(layout !== null && { pickup_layout: layout }),
                pickup_capture: refusal === null
                    ? { status: "supported", model: "belt", model_version: mapped_bend ? 4 : layout === "bend-right-upstream" ? 3 : 2, entity_type, entity_name: piece!.name }
                    : { status: "unsupported", ...(entity_type !== undefined && { entity_type }), ...(piece !== undefined && { entity_name: piece.name }), reason: refusal },
            };
            if (refusal !== null) notes.add(PICKUP_NOTES[refusal], i.entity_number);
            if (folded_ties.has(i.entity_number)) notes.add("geometry:folded-lane-tie", i.entity_number);
            if (pickup) {
                for (const basis of worstOf(pickup.near_lane.basis, pickup.pickup_length.basis, pickup.pickup_layout.basis, pickup.problem.basis, pickup.supply_problem.basis)) notes.based(basis, "pickup", i.entity_number);
            }
        }
        let sink: Record<string, unknown> = { type: i.sink.type, id: i.sink.id };
        if (i.sink.type === "belt") {
            const drop = drop_of.get(i.entity_number);
            if (drop) {
                const tiles = drop.side_load_tiles.value;
                sink = { ...sink, ...(tiles !== null && { drop_capture: { status: "side-loaded", tiles } }), belt_direction: drop.belt_direction.value };
                if (tiles !== null) notes.add("drop:side-loaded", i.entity_number, { value: tiles });
                notes.based(drop.side_load_tiles.basis, "side-load-tiles", i.entity_number);
                notes.based(drop.belt_direction.basis, "belt-direction", i.entity_number);
                // a drop's line carries one note: on a curve or an underground end it is the flows' note on the line
                const line = line_of_piece.get(drop.piece);
                const pinned = flows.unread.some((u) => u.code === "drop-lane-outside-pin" && u.entity_number === line);
                if (!pinned) notes.based(drop.line.basis, "drop-line", i.entity_number);
            }
        }
        const ends = ends_of.get(i.entity_number);
        if (ends) notes.based(ends.basis, "inserter-ends", i.entity_number);
        const filter = inserter_filters.get(i.entity_number);
        if (filter?.missing_item) notes.add("filter-no-item:filters", i.entity_number);
        const control = e.control_behavior;
        const condition = control?.circuit_condition;
        if (control?.circuit_enabled === true && typeof condition === "object" && condition !== null && !Array.isArray(condition)) {
            notes.add("circuit:enable", i.entity_number);
        }
        // a spoil priority changes no row: the clock does not model spoiling, so the inserter only gets a note; any other value gets none
        if (e.spoil_priority === "spoiled-first") notes.add("inserter:spoiled-first", i.entity_number);
        if (e.spoil_priority === "fresh-first") notes.add("inserter:fresh-first", i.entity_number);
        const requester_items = flows.requester_arms?.get(i.entity_number);
        return {
            id: i.id,
            source,
            sink,
            prototype: e.name,
            quality: e.quality,
            ...(requester_items ? { filters: requester_items } : filter?.items.length ? { filters: filter.items } : {}),
            ...(!requester_items && filter?.blacklist && { filter_mode: "blacklist" }),
            position: position(e),
            direction: e.direction,
        } as unknown as InserterConfig;
    };
    const inserters: InserterConfig[] = kept_inserters.map((i) => inserterRow(i, notes));

    // ------------------------------------------------ chests (b)
    const slotFiltersOf = (e: BlueprintEntityRead) => itemsOfFilters(e.inventory?.filters, () => notes.add("filter-no-item:inventory", e.entity_number))
        .flatMap((row): NonNullable<Extract<ChestConfig, { type: "car" }>["slot_filters"]> => {
            if (BLOCKING_FILTERS.includes(row.item!)) return [{ slot: row.index, blocked: true }];
            const key = (row.comparator ?? "=") === "=" ? decodedItemRef(row.item!, row.quality) : undefined;
            return key === undefined ? [] : [{ slot: row.index, item: key }];
        });
    const chests: ChestConfig[] = kept_chests.map((c): ChestConfig => {
        const e = entity_of.get(c.entity_number)!;
        if (c.chest_type === "infinity-chest") {
            if (c.name === "requester-chest") {
                notes.add("chest:requester-stock", c.entity_number);
                return {
                    type: "infinity-chest",
                    id: c.id,
                    item_filter: c.items.map(item_name => ({ item_name, request_count: own(data.item, item_name.name)!.stack_size })),
                    remove_unfiltered_items: false,
                    position: position(e),
                };
            }
            const filters = (e.infinity?.filters ?? []).flatMap(f => {
                const key = decodedItemRef(f.item, f.quality);
                return key === undefined ? [] : [{ item_name: key, request_count: f.count ?? 0 }];
            }).sort((a, b) => compareItems(a.item_name, b.item_name));
            return { type: "infinity-chest", id: c.id, item_filter: filters, remove_unfiltered_items: e.infinity?.remove_unfiltered_items === true, position: position(e) } as ChestConfig;
        }
        if (c.chest_type === "rocket-silo") {
            const row = speed_of.get(c.entity_number);
            return {
                type: "rocket-silo", id: c.id,
                recipe_quality: (e.recipe_quality ?? "normal") as "normal",
                ...(row?.crafting_speed !== undefined && { crafting_speed: row.crafting_speed.toDecimal() }),
                productivity: percent(row?.productivity),
                position: position(e),
            };
        }
        if (c.chest_type === "cargo-wagon" || c.chest_type === "car" || c.chest_type === "tank") {
            const slot_filters = slotFiltersOf(e);
            return {
                type: c.chest_type,
                id: c.id,
                ...(c.chest_type === "cargo-wagon" && { quality: e.quality }),
                ...(slot_filters.length > 0 && { slot_filters }),
                position: position(e),
            } as ChestConfig;
        }
        return { type: "buffer-chest", id: c.id, storage_size: storageOf(e), item_filter: c.items[0], prototype: e.name, position: position(e) };
    });

    // ------------------------------------------------ the filters that are not written: a splitter's or loader's with no item
    for (const e of entities) {
        const type = world.entity(e.entity_number)?.prototype ?? null;
        if (type === "splitter" && e.filter !== undefined && (e.filter.item === undefined || e.filter.item === "")) notes.add("filter-no-item:splitter", e.entity_number);
        if ((type === "loader" || type === "loader-1x1") && e.filters.some((f) => f.item === undefined || f.item === "")) notes.add("filter-no-item:filters", e.entity_number);
    }

    // ------------------------------------------------ the bases of the belts' values (i)
    for (const b of ids.belts) {
        for (const n of b.lines) {
            const line = line_of.get(n);
            if (!line) continue;
            notes.based(line.belt_type.basis, "belt-type", n);
            if (line.flow_direction) notes.based(line.flow_direction.basis, "flow-direction", n);
            for (const p of line.pickups) {
                // a lane that a throttle empties is asked its rate, and has no end to note
                for (const lane of [1, 2] as const) {
                    if (asksRate(n, lane)) continue;
                    const { basis, value } = p.lane_ends[lane - 1];
                    const cut_end = cut !== undefined && value === "dead_end" && basis === "game"
                        && hasRemovedDownstreamActorOnEdgeEnd(world, world.piece(p.piece)!, cut.removed_belt_pieces);
                    notes.based(cut_end ? "default" : basis, "lane-end", n, lane);
                }
            }
            ([1, 2] as const).forEach((lane) => {
                const { basis } = line.sharing[lane - 1];
                // A path in the paste cannot show how externally repeated copies will connect.
                if ((basis === "unread" || (copies > 1 && basis !== "default")) && !sharing_answer.has(n)) notes.based("unread", "sharing", n, lane);
            });
        }
    }
    if (geometry.copy_offset.value !== null) notes.based(geometry.copy_offset.basis, "copy-offset", 0);

    // ------------------------------------------------ the steps' own notes (i)
    for (const p of world.problems) notes.add(WORLD_NOTES[p.code], p.entity_number);
    for (const p of geometry.problems) notes.add(GEOMETRY_NOTES[p.code], p.entity_number);
    for (const u of flows.unread) notes.add(FLOWS_UNREAD_NOTES[u.code], u.entity_number, u.lane === undefined ? {} : { lane: u.lane });
    for (const c of flows.circuit_set) notes.add(c.sets === "recipe" && c.wired ? "circuit:wired-recipe" : CIRCUIT_NOTES[c.sets], c.entity_number);
    for (const d of flows.left_out_drills) notes.add(LEFT_OUT_DRILL_NOTES[d.reason], d.entity_number);
    for (const r of flows.recyclers) if (r.reason !== null) notes.add(RECYCLER_NOTES[r.reason], r.entity_number);
    for (const n of flows.no_product) notes.add("furnace:no-product", n);
    for (const row of speeds.rows) for (const u of row.unread) notes.add(SPEED_UNREAD_NOTES[u.reason], row.entity_number, { field: u.field });
    for (const p of speeds.problems) notes.add(SPEED_PROBLEM_NOTES[p.problem], p.entity_number);
    for (const d of ids.differences) notes.add(ID_DIFFERENCE_NOTES[d.code], d.entity_number, d.lane === undefined ? {} : { lane: d.lane });
    for (const p of ids.problems) notes.add(ID_PROBLEM_NOTES[p.code], p.entity_number ?? 0);
    // a belt line with no id: nothing is known to move on it, or the flows put no item on it
    for (const l of ids.lines) if (l.why === "no-value" || l.why === "no-item") notes.add(BELT_LEFT_OUT_NOTES[l.why], l.line);

    // ------------------------------------------------ the crafting machines that get no row: one note each, with the first reason that holds
    const not_clocked = notClockedOf(world, entities, flows, ids);
    const missing_circuit_recipes = cut === undefined
        ? not_clocked.filter(m => m.code === "circuit:wired-recipe" && !entity_of.get(m.entity_number)?.recipe).map(m => m.entity_number)
        : [];
    for (const { entity_number, code } of not_clocked) {
        for (const other of NOT_CLOCKED_CODES) if (other !== code) notes.remove(other, entity_number);
        notes.add(code, entity_number);
    }

    // ------------------------------------------------ research (h): the base, then the profile's numbers on it
    const base: ResearchBase = {
        machines: machine_base,
        drills: drills.map((d) => ({ id: d.id, productivity: d.productivity })),
        silos: chests.flatMap((c) => {
            if (c.type !== "rocket-silo") return [];
            const e = entity_of.get(kept_chests.find((x) => x.id === c.id)!.entity_number)!;
            const recipe = e.recipe ?? own(data.rocket_silo, e.name)?.fixed_recipe ?? "";
            return [{ id: c.id, recipe, productivity: c.productivity ?? 0 }];
        }),
        inserters: kept_inserters.map((i) => {
            const override = entity_of.get(i.entity_number)?.override_stack_size;
            return { id: i.id, ...(override !== undefined && override > 0 && { stack_size: override }) };
        }),
        belts: belts.map((b) => ({ id: b.id })),
    };
    const researched = applyResearch({ machines, drills: { configs: drills }, inserters, belts, chests }, base, inputs.research, data);

    // ------------------------------------------------ the setpoint the machines suggest (g)
    const listed = researched.build;
    const machine_number = new Map(ids.machines.map(entry => [entry.id, entry.entity_number]));
    const products = terminalProductsOf(
        listed.machines.map(machine => ({ machine, entity_number: machine_number.get(machine.id)! })),
        world, geometry, flows, entities, new Set(kept_inserters.map(arm => arm.entity_number)), data, inserter_filters,
    );
    const machine_config = new Map(listed.machines.map(config => [config.id, config]));
    const fluid_topology = fluidTopologyOf({ world, entities, data, version: blueprint.version, tiles: blueprint.tiles,
        machines: ids.machines.flatMap(({ id, entity_number }) => {
            const config = machine_config.get(id);
            return config === undefined ? [] : [{ entity_number, config }];
        }),
        cut: cut && { removed: cut.removed, whole: cut.whole_fluid },
    });
    const modeled_fluids = modeledFluidProducts(fluid_topology);
    const fluid_products = [...new ItemSet([
        ...terminalFluidProducts(listed.machines.map(machine => machine.recipe.name)),
        ...modeled_fluids,
    ])];
    const picked = inputs.setpoint?.item;
    const picked_fluid = picked !== undefined && fluid_products.some(entry => sameItem(entry, picked));
    const needs_product = (cut === undefined || cut.discovering_products) && products.length > 1
        && (picked === undefined || !modeled_fluids.some(fluid => sameItem(fluid, picked)));
    const terminal = cut !== undefined && inputs.product !== undefined
        ? products.find(product => sameItem(product.item, inputs.product))
        : !picked_fluid && products.length === 1 ? products[0] : undefined;
    const outputs = {
        inserters: listed.inserters, belts: listed.belts,
        ...(terminal !== undefined && { target_producers: new Set(terminal.producers.map(producer => producer.id)) }),
    };
    const rest = { chests: listed.chests ?? [], drills: listed.drills?.configs ?? [] };
    const terminal_target = terminal === undefined ? undefined : {
        item: terminal.item, copies: 1, items_per_second: terminal.producers.reduce((sum, producer) => sum + producer.rate, 0),
    };
    const suggest = (output_lines?: OutputLines) => {
        if ((products.length === 0 && fluid_products.length === 0) || needs_product) return O.none;
        return suggestedTargetOf(undefined, listed.machines, { ...outputs, output_lines }, rest, flows.internal_items, picked ?? undefined, terminal_target, fluid_products);
    };
    const suggested = suggest();

    // ------------------------------------------------ the output lines: the walk from the target item's drops (output-walk.ts)
    const target = needs_product ? null : cut_target ?? O.toNullable(suggested)?.target.item ?? null;
    const fluid_target = fluid_products.some(entry => sameItem(entry, target));
    const walk_target = fluid_target ? null : target;
    const belt_of_line = new Map(ids.lines.map((l) => [l.line, l.belt]));
    const belt_ids = new Map(ids.belts.map((b) => [b.id, b]));
    const output_end_answers = new Map<number, OutputEndAnswer>();
    for (const [key, value] of Object.entries(answers)) {
        if (!key.startsWith("output-end:") || isItemRef(value)) continue;
        const entrance = Number(key.slice("output-end:".length));
        const choice = OUTPUT_END_ANSWERS.find((candidate) => candidate === value);
        if (Number.isInteger(entrance) && choice !== undefined) output_end_answers.set(entrance, choice);
    }
    const walked = walkOutputLines({
        world, geometry, flows, read: entity_of, geometry_data, target: walk_target,
        stack: Math.min(4, 1 + inputs.research.bonuses.belt_stack_size_bonus),
        inserters: kept_inserters.map((i) => ({ id: i.id, entity_number: i.entity_number, marked: i.sink.type === "belt" && drop_of.get(i.entity_number)?.side_load_tiles.value != null })),
        sourceOf: (piece, physical) => {
            const first = line_of_piece.get(piece);
            const belt = first === undefined ? null : belt_of_line.get(first) ?? null;
            const at = belt === null ? -1 : (belt_ids.get(belt)?.lane_lines ?? []).indexOf(physical);
            return { belt, lane: at < 0 ? null : at + 1, physical };
        },
        nameOf: (id) => {
            const name = own(data.names?.item, id) ?? id.replace(/-/g, " ");
            return name.charAt(0).toLowerCase() + name.slice(1);
        },
        ...(cut !== undefined && { whole_edges: cut.whole_edges, whole_dead_ends: cut.whole_dead_ends }),
        ...(output_end_answers.size > 0 && { output_end_answers }),
    });
    const lines = outputLinesOf(walked, listed.belts, listed.inserters, new Map(kept_inserters.map((i) => [i.id, i.entity_number])));
    for (const entrance of lines.unpaired_entrances) {
        if (output_end_answers.has(entrance)) continue;
        const first = line_of_piece.get(entrance);
        const place = first === undefined ? undefined : belt_places.get(first);
        questions.push({
            key: `output-end:${entrance}`,
            kind: "output-end",
            subject: { label: `Belt ${place ?? entrance}`, entity_number: entrance },
            candidates: [...OUTPUT_END_ANSWERS],
            default_answer: OUTPUT_END_DEFAULT,
        });
    }
    if (lines.unpaired_entrances.length > 0) {
        questions.sort((a, b) => QUESTION_ORDER.indexOf(a.kind) - QUESTION_ORDER.indexOf(b.kind) || a.subject.entity_number - b.subject.entity_number || (a.subject.lane ?? 0) - (b.subject.lane ?? 0));
    }
    for (const fallback of lines.fallbacks) {
        if (fallback.entity === null) continue;
        notes.remove("drop:side-loaded", fallback.entity);
        notes.add("drop:output-line-fallback", fallback.entity, { reason: fallback.reason });
    }
    for (const entity of lines.dropped) notes.remove("drop:side-loaded", entity);
    // the suggestion again with the lines it was walked for: the lanes at their ends hold it where a part of them may install
    const suggestion = lines.section !== null && "drops" in lines.section && sameItem(O.toNullable(suggested)?.target.item, walk_target)
        ? suggest(lines.section)
        : suggested;
    // the chests of the loaders that end the written lines are their ends: no longer untouched
    for (const loader of lines.loaders) {
        const chest = world.piece(loader)?.loader?.chest;
        if (chest != null && untouched.delete(chest)) {
            notes.remove("chest:untouched", chest);
            // read now, as the line's end, with no row of the lists (the untouched chests got none): left out, with its reason
            notes.add("chest:line-end", chest);
        }
    }

    // ------------------------------------------------ what is read and what is not
    const counts = new Map<ReadKind, number>();
    const ignored = new Map<string, number>();
    // a machine whose recipe a wired circuit sets, and any crafting machine that gets no row, is not read: its note names it in the line of what is not
    const wired_recipe = new Set(flows.circuit_set.filter((c) => c.sets === "recipe" && c.wired).map((c) => c.entity_number));
    const not_clocked_numbers = new Set(not_clocked.map((m) => m.entity_number));
    for (const e of world.entities) {
        if (wired_recipe.has(e.entity_number) || not_clocked_numbers.has(e.entity_number)) continue;
        // Count only chests read for this import.
        if (untouched.has(e.entity_number) || omitted_supply_chests.has(e.entity_number)) continue;
        const kind = readKindOf(e.prototype);
        if (kind !== null) counts.set(kind, (counts.get(kind) ?? 0) + 1);
        else if (e.prototype === null || !BELT_TYPES.includes(e.prototype)) ignored.set(e.name, (ignored.get(e.name) ?? 0) + 1);
    }
    if (geometry.lines.length > 0) counts.set("belt", geometry.lines.length);

    // ------------------------------------------------ the layout view's values, not written
    const drop_lanes: DropLane[] = geometry.drops.map((d) => ({ inserter: d.inserter, piece: d.piece, line: d.line.value }));
    const drop_positions: DropPosition[] = geometry.drops.map((d) => ({ inserter: d.inserter, x: ends_of.get(d.inserter)!.drop.x, y: ends_of.get(d.inserter)!.drop.y }));
    const output_firsts = [...new Set(geometry.drops.map((d) => line_of_piece.get(d.piece)).filter((n): n is number => n !== undefined))].sort(byNumber);
    const output_lines: OutputLine[] = output_firsts.map((first) => ({ first, pieces: [...line_of.get(first)!.pieces] }));
    // the lines, the drills and the inserters by number, and the rows the open questions keep out of the lists: built by the code of the written rows, with notes of no list
    const numbered = questionLayoutOf({
        world, geometry, flows, ids, places, entity_of, kept_inserters, kept_chests,
        omitted_inserters: omitted_supplies,
        include_route_geometry: cut === undefined && inputs.omitRouteGeometry !== true,
    });
    // what the ids leave out gets its note at each ask, also while a question is open, unless an open question holds it back.
    // A drill can be waiting even when its target has no row to draw in the layout.
    const held_inserters = new Set(numbered.held.inserters.map((i) => i.entity_number));
    const ore_asked = new Set(questions.filter((q) => q.kind === "drill-ore").map((q) => q.subject.entity_number));
    // the pickup comes before the drop: one whose drop reaches nothing but whose pickup is a chest with no slot gets the pickup's note
    const no_slot_chests = new Set(ids.chests.filter((c) => no_slots.has(c.id)).map((c) => c.entity_number));
    const pickup_at_no_slots = new Set(geometry.ends.filter((e) => e.source?.target === "chest" && no_slot_chests.has(e.source.entity_number)).map((e) => e.inserter));
    const tileKey = ({ x, y }: Point): string => `${x},${y}`;
    const unplaced_tiles = new Set(world.entities.filter(e => !e.placed).map(e => tileKey(tileOf(e.position))));
    const isEmptyGround = (point: Point, resolved: EndEntity | null, candidates: readonly number[]): boolean => {
        if (resolved !== null || candidates.length > 0) return false;
        const tile = tileOf(point);
        return world.entityAt(tile) === undefined && !unplaced_tiles.has(tileKey(tile));
    };
    const ground_ends = new Map<number, { end: GroundInserter["end"]; pickup?: string; drop?: string; connected_number?: number }>();
    const ground_pickups = new Set<string>();
    const ground_drops = new Set<string>();
    for (const i of ids.left_out_inserters) {
        if (held_inserters.has(i.entity_number)) continue;
        if (pickup_at_no_slots.has(i.entity_number)) {
            leaveOut(LEFT_OUT_INSERTER_NOTES.pickup, i.entity_number);
            continue;
        }
        const ends = ends_of.get(i.entity_number);
        const ground_pickup = ends !== undefined && isEmptyGround(ends.pickup, ends.source, ends.source_candidates);
        const ground_drop = ends !== undefined && isEmptyGround(ends.drop, ends.sink, ends.sink_candidates);
        if (ends === undefined || (!ground_pickup && !ground_drop)) {
            leaveOut(LEFT_OUT_INSERTER_NOTES[i.end], i.entity_number);
            continue;
        }
        const pickup = ground_pickup ? tileKey(tileOf(ends.pickup)) : undefined;
        const drop = ground_drop ? tileKey(tileOf(ends.drop)) : undefined;
        if (pickup !== undefined) ground_pickups.add(pickup);
        if (drop !== undefined) ground_drops.add(drop);
        const end = ground_pickup && ground_drop ? "both" : ground_pickup ? "pickup" : "drop";
        const connected_number = (end === "drop" ? ends.source : end === "pickup" ? ends.sink : null)?.entity_number;
        ground_ends.set(i.entity_number, { end, pickup, drop, connected_number });
        leaveOut(`inserter-left-out:ground-${end}`, i.entity_number);
    }
    for (const d of ids.left_out_drills) {
        if (d.reason === "no-ore" && ore_asked.has(d.entity_number)) continue;
        notes.add(LEFT_OUT_DRILL_ID_NOTES[d.reason], d.entity_number);
    }
    const unlisted = new Notes();
    const held_back = {
        belts: numbered.held.belts.map((b) => beltRow({ id: b.place, lines: [b.first], first_line: b.first, items: [], lanes: b.items.map((ingredient) => ({ ingredient })), lane_lines: [1, 2] })),
        inserters: numbered.held.inserters.map((i) => inserterRow(i, unlisted)),
        drills: numbered.held.drills.map(drillDraft),
    };

    // ------------------------------------------------ each entity by its number, and the row of the lists it is
    const row_of = new Map<number, { list: ImportList; id: number }>();
    for (const m of ids.machines) row_of.set(m.entity_number, { list: "machines", id: m.id });
    for (const d of ids.drills) row_of.set(d.entity_number, { list: "drills", id: d.id });
    for (const i of kept_inserters) row_of.set(i.entity_number, { list: "inserters", id: i.id });
    for (const c of kept_chests) row_of.set(c.entity_number, { list: "chests", id: c.id });
    for (const b of ids.belts) for (const n of b.lines) for (const piece of line_of.get(n)?.pieces ?? []) if (!row_of.has(piece)) row_of.set(piece, { list: "belts", id: b.id });
    const ground_inserters: GroundInserter[] = [...ground_ends].sort(([a], [b]) => a - b).map(([entity_number, ground]) => {
        const { name, quality, position } = entity_of.get(entity_number)!;
        const { pickup, drop } = ends_of.get(entity_number)!;
        const connected = ground.connected_number === undefined ? undefined : row_of.get(ground.connected_number);
        const chained = (ground.drop !== undefined && ground_pickups.has(ground.drop))
            || (ground.pickup !== undefined && ground_drops.has(ground.pickup));
        return { entity_number, name, quality, position, pickup, drop, end: ground.end, chained, ...(connected && { connected }) };
    });
    const import_entities: ImportEntity[] = [...entities].sort((a, b) => a.entity_number - b.entity_number).map((e) => {
        const row = row_of.get(e.entity_number);
        const editable = ends_of.has(e.entity_number) && e.control_behavior?.circuit_set_filters === true;
        const inserter = own(data.inserter, e.name) !== undefined;
        return { entity_number: e.entity_number, name: e.name, ...(inserter && { quality: e.quality }), ...(row !== undefined && { row }),
            ...(editable && { circuit_filters: inserter_filters.get(e.entity_number)!.items }) };
    });

    // ------------------------------------------------ what each productivity is made of, for the dialog to show
    const modulesIn = (e: BlueprintEntityRead) => e.requests.filter((r) => own(data.module, r.item) !== undefined)
        .reduce((sum, r) => sum + (Number.isInteger(r.count) && (r.count as number) > 0 ? (r.count as number) : 1), 0);
    const baseEffect = (row: { effect_receiver?: { base_effect?: { productivity?: number } } } | undefined) => 100 * (row?.effect_receiver?.base_effect?.productivity ?? 0);
    const bonuses = inputs.research.bonuses;
    const capOf = (recipe: string) => 100 * (own(data.recipe, recipe)?.maximum_productivity ?? 3);
    const speedRow = (list: ImportSpeed["list"], id: number, n: number, base: number, research: number, cap: number | null): ImportSpeed => {
        const total = percent(speed_of.get(n)?.productivity);
        return { list, id, beacons: speed_of.get(n)?.beacons.length ?? 0, modules: modulesIn(entity_of.get(n)!), productivity: { base, modules: total - base, research, cap } };
    };
    const import_speeds: ImportSpeed[] = [
        ...ids.machines.map((m) => {
            const recipe = recipeOfMachine(m.entity_number);
            return speedRow("machines", m.id, m.entity_number, baseEffect(own(data.crafting_machine, entity_of.get(m.entity_number)!.name)), own(bonuses.recipes, recipe)?.productivity_bonus ?? 0, capOf(recipe));
        }),
        ...ids.drills.map((d) => speedRow("drills", d.id, d.entity_number, baseEffect(own(data["mining-drill"], entity_of.get(d.entity_number)!.name)), bonuses.mining_drill_productivity_bonus, null)),
        ...kept_chests.filter((c) => c.chest_type === "rocket-silo").map((c) => {
            const recipe = researched.block.base.silos.find((s) => s.id === c.id)?.recipe ?? "";
            return speedRow("chests", c.id, c.entity_number, baseEffect(own(data.rocket_silo, entity_of.get(c.entity_number)!.name)), own(bonuses.recipes, recipe)?.productivity_bonus ?? 0, capOf(recipe));
        }),
    ].sort((a, b) => SPEED_LISTS.indexOf(a.list) - SPEED_LISTS.indexOf(b.list) || a.id - b.id);

    const fluid_machine_layout = new Map(fluid_topology?.machines.map(({ machine_id, direction, mirror }) =>
        [machine_id, { direction, mirror }]));
    const refusal_item = picked ?? O.toNullable(suggestion)?.target.item ?? null;
    const recipes = new Set(listed.machines.map(machine => machine.recipe.name));
    let setpoint_refusal: ImportBuild["setpoint_refusal"];
    for (const recipe of recipes) {
        setpoint_refusal = unsupportedFluidRefusalOf(own(data.recipe, recipe), refusal_item);
        if (setpoint_refusal !== undefined) break;
    }
    const terminals_at_cut = new Map<string, Map<string, { place: number; lane: number; capacity: number }>>();
    if (cut !== undefined && lines.section !== null && "drops" in lines.section) {
        assert(walk_target !== null, "A walked output line requires an item");
        const line = outputLineOf({ setpoint: { item: walk_target, copies: lines.section.copies }, inserters: listed.inserters,
            belts: listed.belts, output_lines: lines.section })!;
        const drops = [...line.drops.values()];
        const reaches = endsOfDrops({ line, drops });
        const landings = new Map(geometry.drops.map(drop => [drop.inserter, drop]));
        for (const drop of drops) {
            const landing = drop.entity === null ? undefined : landings.get(drop.entity);
            if (landing === undefined || landing.line.value === null) continue;
            const first = line_of_piece.get(landing.piece);
            if (first === undefined) continue;
            const key = `${first}/${flows.drop_lane_at_outlet?.get(landing.inserter) ?? landing.line.value}`;
            const ends = reaches.get(outputLineDropKey(drop.inserter, drop.copy)) ?? [];
            const at_cut = terminals_at_cut.get(key) ?? new Map();
            for (const terminal of line.terminal_lanes) {
                if (!ends.includes(terminal.line)) continue;
                const belt = listed.belts.find(row => row.id === terminal.belt);
                const first = belt_ids.get(terminal.belt)?.first_line;
                const place = first === undefined ? undefined : belt_places.get(first);
                if (belt !== undefined && place !== undefined) {
                    at_cut.set(`${place}/${terminal.physical}`, { place, lane: terminal.physical, capacity: lanesCapacityOf(belt, [terminal.lane]).toDecimal() });
                }
            }
            if (at_cut.size > 0) terminals_at_cut.set(key, at_cut);
        }
    }
    const build: ImportBuild = {
        kind: "build",
        paste_causes: cut === undefined ? [
            ...qualityModuleCauses(speeds.quality_module_owners ?? [], world, geometry, flows, flows_data, fluid_topology, paste_notes),
            ...entities.flatMap(e => world.entity(e.entity_number)?.prototype === "inserter"
                ? inserter_filters.get(e.entity_number)?.causes ?? [] : []),
            ...flows.mixed_lanes,
        ] : [],
        ...(missing_circuit_recipes.length > 0 && { missing_circuit_recipes }),
        ...(flows.requester_blockers.length > 0 && { requester_blockers: flows.requester_blockers }),
        machines: fluid_machine_layout.size > 0
            ? listed.machines.map(machine => ({ ...machine, ...fluid_machine_layout.get(machine.id) })) : listed.machines,
        drills: listed.drills?.configs ?? [],
        inserters: listed.inserters,
        belts: listed.belts,
        chests: listed.chests ?? [],
        ...(ground_inserters.length > 0 && { ground_inserters }),
        suggested_target: O.toNullable(suggestion),
        ...(setpoint_refusal !== undefined && { setpoint_refusal }),
        output_lines: lines.section,
        output_lines_item: lines.section === null || fluid_target ? null : walk_target,
        ...(fluid_products.length > 0 && { fluid_products }),
        ...(fluid_topology && { fluid_topology }),
        copy_offset: geometry.copy_offset.value === null ? null : { x: geometry.copy_offset.value.x, y: geometry.copy_offset.value.y },
        research: researched.block,
        questions,
        notes: notes.list(),
        read: READ_KINDS.filter((kind) => (counts.get(kind) ?? 0) > 0).map((name) => ({ name, count: counts.get(name)! })),
        ignored: [...ignored.entries()].sort((a, b) => compareText(a[0], b[0])).map(([name, count]) => ({ name, count })),
        layout: {
            drop_lanes, drop_positions, output_lines,
            lines: numbered.lines, drills: numbered.drills, inserter_lines: numbered.inserter_lines,
            held_back, not_clocked,
            ...(numbered.route_pieces !== undefined && { route_pieces: numbered.route_pieces }),
            unpaired_output_entrances: lines.unpaired_entrances,
        },
        entities: import_entities,
        speeds: import_speeds,
        units: [],
        parts: [],
        selection: cut === undefined ? null : {
            units: [], parts: [],
            lanes: cut_lanes.map(l => ({
                ...l,
                place: belt_places.get(l.line)!,
                capacity: laneItemsPerSecond(beltSpeedOf(line_of.get(l.line)!.belt_type.value), Math.min(4, 1 + inputs.research.bonuses.belt_stack_size_bonus)).toDecimal(),
                ...(l.role === "takes" && supplied_lanes.has(`${l.line}:${l.lane}`) && { supply_key: `lane-supply:${l.line}:${l.lane}` }),
                ...(l.item === null && laneSettledEmpty(flows, l.line, l.lane) && { empty: true as const }),
                ...(l.item === null && flows.lanes.some(f => f.line === l.line && f.lane === l.lane && f.awaits_drill_ore) && { awaits_drill_ore: true as const }),
                target: l.role === "drops" && l.item !== null && sameItem(l.item, walk_target),
                ...(l.role === "drops" && terminals_at_cut.has(`${l.line}/${l.lane}`) && {
                    terminal_lanes: [...terminals_at_cut.get(`${l.line}/${l.lane}`)!.values()].sort((a, b) => a.place - b.place || a.lane - b.lane),
                }),
            })),
        },
        whole: null,
    };
    if (cut !== undefined) return { build, geometry, all_units: [], products, outside_feed_keys: flows.outside_feed_keys };
    const { units, parts } = partsOf(build, world, geometry, flows, data);
    const offered = new Set(parts.flatMap(part => part.units));
    build.products = productSections(products, units);
    if (build.products.length > 1) for (const product of build.products) for (const unit of product.units) offered.add(unit);
    build.units = units.filter(unit => offered.has(unit.key));
    build.parts = parts;
    return { build, geometry, all_units: units, products, outside_feed_keys: flows.outside_feed_keys };
}

// ---------------------------------------------------------------- the output lines

/** The output lines as a walk of the belts gives them, in any order: the drops without their entities, no terminal lane */
export interface OutputLinesWalk {
    lines: OutputLinesLine[];
    side_loads: OutputLinesSideLoad[];
    splitters: OutputLinesSplitter[];
    drops: { inserter: number; copy: number; line: string; spot: number }[];
    /** The copies the lines hold: 1 for a whole paste */
    copies: number;
    fallbacks: OutputLinesFallback[];
}

/**
 * The config belt, lane and transport line that a line of the output lines ends on. `belt` is null where the import has no
 * belt row for the line (a splitter output that no inserter touches); `lane` is null where the belt's lanes have no entry for
 * the transport line (lanes `[2]`: transport line 1)
 */
export interface OutputLineSource {
    belt: number | null;
    lane: number | null;
    physical: 1 | 2;
}

export interface OutputLinesWriterInputs {
    /** The import's belts and inserters, before a setpoint is chosen */
    belts: BeltConfig[];
    inserters: InserterConfig[];
    /** No line and no fallback: no section */
    graph: OutputLinesWalk;
    notes: ImportNote[];
    /** By inserter id: the inserter's entity number in the blueprint */
    inserter_entities: ReadonlyMap<number, number>;
    /**
     * By line id: the config belt, lane and transport line it ends on. A drain takes its source line's. A line that ends on
     * no belt row or no lane refuses the lines joined to it: their drops are written as fallbacks (`graph-refused`).
     */
    terminal_sources: ReadonlyMap<string, OutputLineSource>;
}

export interface OutputLinesWritten {
    inserters: InserterConfig[];
    belts: BeltConfig[];
    /** After `belts`; absent where the graph has no line and no fallback */
    output_lines?: OutputLines;
    /** The notes, less the side-loaded drop of each inserter that the section holds a drop of */
    notes: ImportNote[];
}

const DRAIN = "drain/";
const sourceKey = (id: string) => id.startsWith(DRAIN) ? id.slice(DRAIN.length) : id;
const upstreamFirst = (load: OutputLinesSideLoad) => load.side === "upstream" ? 0 : 1;

/**
 * The order of the output lines (the merge order, config/output-lines.ts): the lines of the blueprint by entity number and
 * transport line, then for each receiving line the places its senders hold taken again by those senders upstream first
 * (a tie keeps their order); then the drains, in the order of the lines they drain; then any other line as given. The side
 * loads by their receiver's place, then their sender's.
 */
function mergeOrder(graph: OutputLinesWalk): { lines: OutputLinesLine[]; side_loads: OutputLinesSideLoad[] } {
    const physical = graph.lines.filter(line => line.entity !== undefined && line.line !== undefined)
        .sort((a, b) => a.entity! - b.entity! || a.line! - b.line!);
    const place = (ids: OutputLinesLine[]) => new Map(ids.map((line, at) => [line.id, at]));
    const receivers = new Map<string, OutputLinesSideLoad[]>();
    for (const load of graph.side_loads) receivers.set(load.receiver, [...(receivers.get(load.receiver) ?? []), load]);
    for (const loads of receivers.values()) {
        const at = place(physical);
        const senders = loads.filter(load => at.has(load.sender)).sort((a, b) => at.get(a.sender)! - at.get(b.sender)!);
        const slots = senders.map(load => at.get(load.sender)!);
        const lines = senders.map(load => physical[at.get(load.sender)!]);
        const upstream_first = senders.map((load, k) => ({ load, line: lines[k] })).sort((a, b) => upstreamFirst(a.load) - upstreamFirst(b.load));
        slots.forEach((slot, k) => { physical[slot] = upstream_first[k].line; });
    }
    const physical_at = place(physical);
    const rest = graph.lines.filter(line => !physical_at.has(line.id));
    const sourceAt = (line: OutputLinesLine) => line.id.startsWith(DRAIN) ? physical_at.get(line.id.slice(DRAIN.length)) : undefined;
    const drains = rest.filter(line => sourceAt(line) !== undefined).sort((a, b) => sourceAt(a)! - sourceAt(b)!);
    const lines = [...physical, ...drains, ...rest.filter(line => sourceAt(line) === undefined)];
    const at = place(lines);
    const order = (id: string) => at.get(id) ?? Number.MAX_SAFE_INTEGER;
    const side_loads = [...graph.side_loads].sort((a, b) => order(a.receiver) - order(b.receiver) || order(a.sender) - order(b.sender));
    return { lines, side_loads };
}

/** Why a line with an end cannot have a terminal lane, or null where it can */
function refusalOf(id: string, source: OutputLineSource): string | null {
    if (source.belt === null) return `Output line "${id}" ends on no belt of the config.`;
    if (source.lane === null) return `Output line "${id}" ends on transport line ${source.physical} of belt ${source.belt}, which has no lane for it.`;
    return null;
}

/**
 * The `output_lines` section of the import, from the lines a walk of the belts gives: in the merge order, the drops by
 * inserter and copy with their entity numbers, a terminal lane for each line with an end (a drain's is its source line's),
 * and the fallbacks by inserter and copy. A line with an end on no belt row or no lane refuses the lines joined to it: they
 * are left out, and each of their drops is a fallback (`graph-refused`). Lines of fallbacks alone are written as
 * `{ fallbacks }`. The belts and inserters are returned as given: each inserter keeps its side-load mark. The
 * `drop:side-loaded` note of each inserter that has a drop in the section is removed from the notes.
 */
export function writeOutputLines(inputs: OutputLinesWriterInputs): OutputLinesWritten {
    const { belts, inserters, graph } = inputs;
    const entityOf = (inserter: number) => inputs.inserter_entities.get(inserter) ?? null;
    const sourceOf = (id: string) => {
        const source = inputs.terminal_sources.get(id) ?? inputs.terminal_sources.get(sourceKey(id));
        if (source === undefined) throw new Error(`Output line "${id}" has an end and no config belt it ends on`);
        return source;
    };
    const { lines: ordered, side_loads: ordered_loads } = mergeOrder(graph);
    const component = outputLineComponents(graph);
    const refused = new Map<string, string>();
    for (const line of ordered) {
        if (line.end === undefined) continue;
        const reason = refusalOf(line.id, sourceOf(line.id));
        if (reason !== null && !refused.has(component(line.id))) refused.set(component(line.id), reason);
    }
    const kept = (id: string) => !refused.has(component(id));
    const lines = ordered.filter(line => kept(line.id));
    const side_loads = ordered_loads.filter(load => kept(load.receiver));
    const splitters = graph.splitters.filter(splitter => kept(splitter.inputs.left[0]));
    const byInserter = <T extends { inserter: number; copy: number }>(a: T, b: T) => a.inserter - b.inserter || a.copy - b.copy;
    const drops = graph.drops.filter(drop => kept(drop.line)).sort(byInserter)
        .map(drop => ({ inserter: drop.inserter, copy: drop.copy, entity: entityOf(drop.inserter), line: drop.line, spot: drop.spot }));
    const fallbacks: OutputLinesFallback[] = [...graph.fallbacks, ...graph.drops.filter(drop => !kept(drop.line)).map((drop): OutputLinesFallback => ({
        inserter: drop.inserter, copy: drop.copy, entity: entityOf(drop.inserter), rule: "graph-refused", reason: refused.get(component(drop.line))!, cause: "missing-exit",
    }))].sort(byInserter);
    if (lines.length === 0) {
        return { inserters, belts, ...(fallbacks.length > 0 && { output_lines: { fallbacks } }), notes: inputs.notes };
    }
    const terminal_lanes = lines.filter(line => line.end !== undefined).map((line): OutputLinesTerminalLane => {
        const { belt, lane, physical } = sourceOf(line.id);
        return { line: line.id, belt: belt!, lane: lane!, physical };
    });
    const output_lines: OutputLinesGraph = { lines, side_loads, splitters, drops, terminal_lanes, copies: graph.copies, fallbacks };
    const written = new Set(drops.flatMap(drop => drop.entity === null ? [] : [drop.entity]));
    const notes = inputs.notes.filter(note => !(note.code === "drop:side-loaded" && written.has(note.entity_number)));
    return { inserters, belts, output_lines, notes };
}

/**
 * The section of a walk: each component written and checked on its own, a component the checks refuse written as
 * fallbacks (`graph-refused`) with one sentence that the check refused them, then every kept component and every
 * fallback written as one section. Null where the walk gives no line and no fallback.
 */
export function outputLinesOf(walked: OutputWalk, belts: BeltConfig[], inserters: InserterConfig[], inserter_entities: ReadonlyMap<number, number>): {
    section: OutputLines | null;
    fallbacks: OutputLinesFallback[];
    /** The inserters with a drop on the written lines, by entity number */
    dropped: number[];
    /** The loaders that end the written lines, by entity number */
    loaders: number[];
    /** Unpaired underground entrances ending the written lines, by entity number */
    unpaired_entrances: number[];
} {
    const fallbacks: OutputLinesFallback[] = [...walked.fallbacks];
    const graph: OutputLinesWalk = { lines: [], side_loads: [], splitters: [], drops: [], copies: 1, fallbacks: [] };
    const terminal_sources = new Map<string, OutputLineSource>();
    const dropped: number[] = [];
    const loaders: number[] = [];
    const unpaired_entrances = new Set<number>();
    for (const component of walked.components) {
        const alone = writeOutputLines({ belts, inserters, notes: [], inserter_entities, terminal_sources: component.terminal_sources, graph: component.walk });
        const problems = alone.output_lines === undefined ? [] : outputLinesProblems(alone.output_lines, { inserters, belts });
        if (problems.length > 0) {
            // the check's own words name lines by entity number: the note says only that the check refused them
            const reason = "The check of the output lines found a problem in this line, so it is not modelled.";
            for (const d of component.drops) fallbacks.push({ inserter: d.inserter, copy: 1, entity: d.entity, rule: "graph-refused", reason });
            continue;
        }
        graph.lines.push(...component.walk.lines);
        graph.side_loads.push(...component.walk.side_loads);
        graph.splitters.push(...component.walk.splitters);
        graph.drops.push(...component.walk.drops);
        for (const [id, source] of component.terminal_sources) terminal_sources.set(id, source);
        dropped.push(...component.drops.map((d) => d.entity));
        loaders.push(...component.loaders);
        for (const entrance of component.unpaired_entrances) unpaired_entrances.add(entrance);
    }
    graph.fallbacks = fallbacks.sort((a, b) => a.inserter - b.inserter || a.copy - b.copy);
    const written = writeOutputLines({ belts, inserters, notes: [], inserter_entities, terminal_sources, graph });
    return { section: written.output_lines ?? null, fallbacks: graph.fallbacks, dropped, loaders, unpaired_entrances: [...unpaired_entrances].sort((a, b) => a - b) };
}
