/** The settings that a blueprint holds, by the game's own keys */
import type { EntityRecord } from "../../entities/record/all";
import { kindOf } from "../../entities/record/kinds";
import { beltLinesOf } from "../../import/belt-lines";
import { collisionBox, overlapsTile, reachedFrom, VEHICLE_TYPES } from "../../import/inserter-ends";
import { OFF_GRID_TYPES, prototypeVectorOf, resultDropOf, tileOf, worldOf, type Point, type Tile } from "../../import/world";
import { editedBuild } from "./edited-build";
import { heldModulesProblem, moduleSlotsOfPrototype } from "./modules";
import { fieldOf, recordsByNumber, standingOf, unchanged, withRecords, withSettings, type LayoutEdit } from "./records";
import { missingEntity, refused } from "./refusals";
import { roomProblem, type Standing } from "./room";
import { CARDINAL, directionOf, prototypeOf } from "./standing";
import { gameObject, listOf, anyNumber, oneOf, anyText, wholeFrom, yesOrNo, type Taker } from "./takers";
import type { EditData, EditRefusal } from "./types";

type Rows = readonly Record<string, unknown>[];

/** The settings of an entity as the game writes them. `undefined` removes one. */
export interface EntityValues {
    name?: string;
    quality?: string;
    recipe?: string;
    recipe_quality?: string;
    override_stack_size?: number;
    use_filters?: boolean;
    filters?: Rows;
    filter_mode?: "whitelist" | "blacklist";
    spoil_priority?: "spoiled-first" | "fresh-first";
    bar?: number;
    inventory?: { filters?: Rows; bar?: number } | null;
    trunk_inventory?: { filters?: Rows; bar?: number } | null;
    infinity_settings?: Readonly<Record<string, unknown>>;
    request_filters?: Readonly<Record<string, unknown>>;
    use_transitional_requests?: boolean;
    type?: "input" | "output";
    input_priority?: "left" | "right" | "none";
    output_priority?: "left" | "right" | "none";
    filter?: Readonly<Record<string, unknown>>;
    mirror?: boolean;
}

const CHESTS = ["container", "logistic-container", "infinity-container", "linked-container"];
const LOADERS = ["loader", "loader-1x1"];

const wholeNumber = wholeFrom(0);
const FILTER = { name: anyText, quality: anyText, comparator: anyText };
const filterRows = listOf(gameObject({ index: anyNumber }, FILTER));
const openInventory = gameObject({}, { bar: wholeNumber, filters: filterRows });
const requestRows = listOf(gameObject({ index: anyNumber, count: anyNumber }, { ...FILTER, type: anyText, import_from: anyText, request_from: anyText, max_count: anyNumber, minimum_delivery_count: anyNumber }));
const infinityChest = gameObject({}, { filters: listOf(gameObject({ name: anyText }, { index: anyNumber, quality: anyText, count: anyNumber, mode: anyText })), remove_unfiltered_items: yesOrNo });
const infinityPipe = gameObject({}, { name: anyText, mode: anyText, percentage: value => typeof value === "number" && value < 0 ? undefined : anyNumber(value), temperature: anyNumber });
const splitterSide = oneOf("left", "right", "none");

interface Setting {
    /** The entity types that have it; `null` for every entity */
    types: readonly string[] | null;
    taker: (type: string) => Taker;
    /** What to do about a value that the record cannot have */
    advice?: string;
}
const WHOLE = "Enter a whole number, zero or more.";
const setting = (types: Setting["types"], taker: Taker, advice?: string): Setting => ({ types, taker: () => taker, advice });

const SETTINGS: Readonly<Record<Exclude<keyof EntityValues, "name">, Setting>> = {
    quality: setting(null, anyText),
    recipe: setting(["assembling-machine"], anyText),
    recipe_quality: setting(["assembling-machine", "rocket-silo"], anyText),
    override_stack_size: setting(["inserter"], wholeNumber, WHOLE),
    use_filters: setting(["inserter"], yesOrNo),
    filters: setting(["inserter", ...LOADERS], filterRows),
    filter_mode: setting(["inserter", ...LOADERS], oneOf("whitelist", "blacklist")),
    spoil_priority: setting(["inserter"], oneOf("spoiled-first", "fresh-first")),
    bar: setting(CHESTS, wholeNumber, WHOLE),
    inventory: setting(["cargo-wagon"], openInventory),
    trunk_inventory: setting(["car"], openInventory),
    infinity_settings: { types: ["infinity-container", "infinity-pipe"], taker: type => type === "infinity-pipe" ? infinityPipe : infinityChest },
    request_filters: setting(["logistic-container"], gameObject({}, { sections: listOf(gameObject({ index: anyNumber }, { active: yesOrNo, group: anyText, multiplier: anyNumber, filters: requestRows })), trash_not_requested: yesOrNo })),
    use_transitional_requests: setting(["rocket-silo"], oneOf(true)),
    type: setting(["underground-belt", ...LOADERS], oneOf("input", "output")),
    input_priority: setting(["splitter"], splitterSide),
    output_priority: setting(["splitter"], splitterSide),
    filter: setting(["splitter"], gameObject({}, FILTER)),
    // the import reads it for the lane of an inserter's pickup or drop too
    mirror: setting(["assembling-machine", "furnace", "mining-drill", "inserter"], yesOrNo),
};

/** The game writes no key for these */
const isLeftOut = (key: string, value: unknown): boolean => value === undefined || (key === "use_transitional_requests" && value === false)
    || (value === null && (key === "inventory" || key === "trunk_inventory"));

/** What a circuit sets in place of the blueprint. The mode of a filter stays a setting of the blueprint. */
const SET_BY_CIRCUIT: Readonly<Partial<Record<string, string>>> = {
    recipe: "recipe", recipe_quality: "recipe", filters: "filters", use_filters: "filters", request_filters: "requests",
};

/** The record with these settings, each as the record has it */
export function withValues(record: EntityRecord, values: Readonly<Record<string, unknown>>, data: EditData): EntityRecord | EditRefusal {
    const { entity_number, prototype } = record;
    const type = prototypeOf(data, prototype)?.type;
    // a record of another kind does not own the setting: the game data was changed after the build was read
    const is_known = type !== undefined && kindOf(prototype, type) === record.kind;
    const settings: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(values)) {
        const known = Object.hasOwn(SETTINGS, key) ? SETTINGS[key as keyof typeof SETTINGS] : undefined;
        const clearing_held = value === undefined && fieldOf(record, key as never) !== undefined;
        if (known === undefined || (!clearing_held && known.types !== null && !(is_known && known.types.includes(type)))) return refused("not-a-setting", [entity_number]);
        const by_circuit = SET_BY_CIRCUIT[key];
        const belongs_to_type = known.types === null || (is_known && known.types.includes(type));
        if (by_circuit !== undefined && belongs_to_type && fieldOf(record, "circuit_set")?.[by_circuit] !== undefined) return refused("circuit-sets-it", [entity_number]);
        settings[key] = isLeftOut(key, value) ? undefined : known.taker(type ?? "")(value);
        if (settings[key] === undefined && !isLeftOut(key, value)) return refused("wrong-value", [entity_number], known.advice === undefined ? {} : { reason: known.advice });
    }
    return withSettings(record, settings);
}

/** The types of which one entity can take the place of another. They are of one kind, so the record stays right. */
const LIKE_TYPES: readonly (readonly string[])[] = [CHESTS, ["assembling-machine", "furnace"]];

function nameProblem(record: EntityRecord, name: string | undefined, data: EditData, quality: string | undefined): EditRefusal | undefined {
    const [from, to] = [record.prototype, name ?? ""].map(one => prototypeOf(data, one)?.type);
    if (to === undefined) return refused("unknown-entity", [record.entity_number]);
    if (from !== to && !LIKE_TYPES.some(types => from !== undefined && types.includes(from) && types.includes(to))) return refused("other-kind", [record.entity_number]);
    const problem = heldModulesProblem(record, data, name!, quality);
    return problem && refused(problem, [record.entity_number]);
}

function qualityShrinksModuleRoom(record: EntityRecord, data: EditData, next_quality: string | undefined): boolean {
    const row = prototypeOf(data, record.prototype);
    if (row === undefined) return false;
    return moduleSlotsOfPrototype(row, next_quality) < moduleSlotsOfPrototype(row, record.quality);
}

function standingOfRecords(entities: readonly EntityRecord[], data: EditData): Standing {
    const on_grid = entities.map(standingOf);
    return { entities: new Map(on_grid.map(entity => [entity.entity_number, entity])), world: worldOf(on_grid, data) };
}

/** Candidate centre shifts when the new prototype changes tile width or height parity: up-left, up-right, down-left, down-right */
function parityOffsets(record: EntityRecord, next_prototype: string, data: EditData): readonly Point[] {
    const from = prototypeOf(data, record.prototype);
    const to = prototypeOf(data, next_prototype);
    if (
        from === undefined || to === undefined
        || OFF_GRID_TYPES.includes(from.type) || OFF_GRID_TYPES.includes(to.type)
        || !Number.isInteger(from.tile_width) || !Number.isInteger(from.tile_height)
        || !Number.isInteger(to.tile_width) || !Number.isInteger(to.tile_height)
    ) return [{ x: 0, y: 0 }];
    const direction = directionOf(standingOf(record));
    const turned = direction === 4 || direction === 12;
    const [from_w, from_h] = turned ? [from.tile_height!, from.tile_width!] : [from.tile_width!, from.tile_height!];
    const [to_w, to_h] = turned ? [to.tile_height!, to.tile_width!] : [to.tile_width!, to.tile_height!];
    const dxs = from_w % 2 === to_w % 2 ? [0] : [-0.5, 0.5];
    const dys = from_h % 2 === to_h % 2 ? [0] : [-0.5, 0.5];
    const offsets: Point[] = [];
    for (const y of dys) for (const x of dxs) offsets.push({ x, y });
    return offsets;
}

/** Tiles of all inserter pickup and drop ends currently on `entity_number` (each end counted separately) */
function inserterEndsOn(standing: Standing, entity_number: number, data: EditData): Tile[] {
    const tiles: Tile[] = [];
    for (const entity of standing.entities.values()) {
        if (entity.entity_number === entity_number) continue;
        const row = prototypeOf(data, entity.name);
        if (row?.type !== "inserter") continue;
        const direction = directionOf(entity);
        if (!CARDINAL.includes(direction)) continue;
        const pickup = prototypeVectorOf(row.pickup_position);
        const drop = prototypeVectorOf(row.insert_position);
        if (pickup === null || drop === null) continue;
        for (const vector of [pickup, drop]) {
            const tile = tileOf(reachedFrom({ position: entity.position, direction }, vector));
            if (standing.world.entityAt(tile)?.entity_number === entity_number) tiles.push(tile);
        }
    }
    return tiles;
}

/** Entity or belt-line keys that an entity's own result drop (`vector_to_place_result`) lands on */
function ownDropTargets(standing: Standing, entity_number: number, data: EditData): Set<string> {
    const placed = standing.world.entity(entity_number);
    if (placed === undefined) return new Set();
    const drop = resultDropOf(placed, prototypeOf(data, placed.name)?.vector_to_place_result);
    if (drop === null) return new Set();
    const tile = tileOf(drop);
    const targets = new Set<string>();
    const holder = standing.world.entityAt(tile);
    if (holder !== undefined && holder.entity_number !== entity_number) {
        if (standing.world.piece(holder.entity_number) !== undefined) {
            for (const [line, members] of beltLinesOf(standing.world)) {
                if (members.includes(holder.entity_number)) {
                    targets.add(`line:${line}`);
                    break;
                }
            }
        } else {
            targets.add(`entity:${holder.entity_number}`);
        }
    }
    for (const entity of standing.entities.values()) {
        if (entity.entity_number === entity_number) continue;
        const row = prototypeOf(data, entity.name);
        if (row === undefined || !VEHICLE_TYPES.includes(row.type)) continue;
        const box = collisionBox(entity.position, row.collision_box, typeof entity.orientation === "number" ? entity.orientation : 0);
        if (box !== null && overlapsTile(box, tile)) targets.add(`entity:${entity.entity_number}`);
    }
    return targets;
}

/** Changes settings of entities that the blueprint holds */
export function setValues(numbers: readonly number[], values: EntityValues): LayoutEdit {
    return (build, data) => {
        if (numbers.length === 0) return unchanged(build);
        const present = recordsByNumber(build);
        const missing = missingEntity(present, numbers);
        if (missing !== undefined) return missing;
        const { name, ...settings } = values;
        const isRenamed = (record: EntityRecord) => "name" in values && name !== record.prototype;
        const changed = withRecords(build, numbers, record => {
            const next_quality = "quality" in settings ? (settings.quality as string | undefined) : record.quality;
            const problem = isRenamed(record)
                ? nameProblem(record, name, data, next_quality)
                : ("quality" in settings && (next_quality === undefined || typeof next_quality === "string") && next_quality !== record.quality && qualityShrinksModuleRoom(record, data, next_quality)
                    ? (() => {
                        const code = heldModulesProblem(record, data, record.prototype, next_quality, false);
                        return code && refused(code, [record.entity_number]);
                    })()
                    : undefined);
            return problem ?? withValues(isRenamed(record) ? { ...record, prototype: name! } : record, { ...settings }, data);
        });
        if ("kind" in changed) return changed;
        const renamed = [...new Set(numbers)].filter(number => isRenamed(present.get(number)!)).sort((a, b) => a - b);
        if (renamed.length === 0) return editedBuild(build, data, { entities: changed.entities, checked: [] });

        const changed_by_number = new Map(changed.entities.map(record => [record.entity_number, record]));
        const renamed_set = new Set(renamed);
        const before = standingOfRecords(build.entities, data);
        let current_entities = build.entities.map(record => renamed_set.has(record.entity_number) ? record : changed_by_number.get(record.entity_number)!);
        let current_standing = standingOfRecords(current_entities, data);
        const no_originals = new Map<number, number>();

        for (const number of renamed) {
            const original = present.get(number)!;
            const target = changed_by_number.get(number)!;
            const offsets = parityOffsets(original, target.prototype, data);
            const needs_choice = offsets.length > 1;
            const kept_inserter_tiles = needs_choice ? inserterEndsOn(current_standing, number, data) : [];
            const before_drop = needs_choice ? ownDropTargets(current_standing, number, data) : new Set<string>();

            let first_problem: EditRefusal | undefined;
            let best: { entities: EntityRecord[]; standing: Standing; score: number } | undefined;
            for (const offset of offsets) {
                const placed_record = offset.x === 0 && offset.y === 0
                    ? target
                    : { ...target, position: { x: target.position.x + offset.x + 0, y: target.position.y + offset.y + 0 } };
                const candidate_entities = current_entities.map(record => record.entity_number === number ? placed_record : record);
                const candidate_standing = standingOfRecords(candidate_entities, data);
                const problem = roomProblem(before, candidate_standing, [number], no_originals, data);
                if (problem !== undefined) {
                    first_problem ??= problem;
                    continue;
                }
                if (!needs_choice) {
                    best = { entities: candidate_entities, standing: candidate_standing, score: 0 };
                    break;
                }
                const kept_drop = before_drop.size > 0
                    && [...ownDropTargets(candidate_standing, number, data)].some(entry => before_drop.has(entry)) ? 1 : 0;
                const score = kept_inserter_tiles.filter(tile => candidate_standing.world.entityAt(tile)?.entity_number === number).length + kept_drop;
                if (best === undefined || score > best.score) {
                    best = { entities: candidate_entities, standing: candidate_standing, score };
                }
            }
            if (best === undefined) return first_problem!;
            current_entities = best.entities;
            current_standing = best.standing;
        }
        return editedBuild(build, data, { entities: current_entities, checked: renamed });
    };
}
