import { decodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import {
    BlueprintEntityRead,
    FilterRead,
    InfinityFilterRead,
    InfinityRead,
    InventoryRead,
    LogisticRequestsRead,
    RequestRead,
    SplitterFilterRead,
} from "./blueprint-entities";

/**
 * Why a pasted text gives no entities to read. The kinds are codes: the words the user reads are the paste dialog's.
 * - not-a-blueprint: the text is not a blueprint string, or holds a blueprint the import cannot read
 * - book: a blueprint book
 * - planner: an upgrade planner or a deconstruction planner
 * - no-entities: a blueprint with no entities
 * - game-version: a blueprint of a game
 */
type DecodeProblem = "not-a-blueprint" | "book" | "planner" | "no-entities" | "game-version";

/** The four 16-bit parts of the game version that a blueprint carries as one number */
export type GameVersion = { major: number; minor: number; patch: number; build: number };

export type DecodeOutcome =
    | { kind: "problem"; problem: DecodeProblem }
    | { kind: "blueprint"; version: GameVersion | null; entities: BlueprintEntityRead[]; tiles?: BlueprintTile[]; circuit_wires?: true };

export type DecodedBlueprint = Extract<DecodeOutcome, { kind: "blueprint" }>;

export type BlueprintTile = { name: string; position: { x: number; y: number } };

type Json = Record<string, unknown>;

/** A part of the blueprint is not what the game writes; caught in `decodeBlueprintJson` and never seen outside it */
class Refused extends Error {}

const PART = 2 ** 16;

const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

/** The value of a key the record has itself, so that a key like `constructor` is not read from the prototype */
function field(record: Json, key: string): unknown {
    return has(record, key) ? record[key] : undefined;
}

const has = (record: Json, key: string): boolean => Object.prototype.hasOwnProperty.call(record, key);

function refuse(): never {
    throw new Refused();
}

function requireNumber(value: unknown): number {
    return typeof value === "number" ? value : refuse();
}

function requireString(value: unknown): string {
    return typeof value === "string" ? value : refuse();
}

function requireRecord(value: unknown): Json {
    return isRecord(value) ? value : refuse();
}

function requireList(value: unknown): unknown[] {
    return Array.isArray(value) ? value : refuse();
}

/** A key that may be left out: the value when it is there, and it must have the type the reader gives */
function optional<T>(record: Json, key: string, read: (value: unknown) => T): T | undefined {
    return has(record, key) ? read(record[key]) : undefined;
}

const requireBoolean = (value: unknown): boolean => (typeof value === "boolean" ? value : refuse());

const compareNumbers = (a: number, b: number): number => (a < b ? -1 : a > b ? 1 : 0);
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function readQuality(record: Json): string {
    return optional(record, "quality", requireString) ?? "normal";
}

function readRequests(value: unknown): RequestRead[] {
    const rows: RequestRead[] = [];
    for (const raw of requireList(value)) {
        const row = requireRecord(raw);
        const id = requireRecord(field(row, "id"));
        const item = requireString(field(id, "name"));
        const quality = readQuality(id);
        const slots = optional(row, "items", requireRecord);
        for (const raw_slot of slots ? optional(slots, "in_inventory", requireList) ?? [] : []) {
            const slot = requireRecord(raw_slot);
            const count = optional(slot, "count", requireNumber);
            rows.push({
                item,
                quality,
                inventory: requireNumber(field(slot, "inventory")),
                stack: requireNumber(field(slot, "stack")),
                ...(count !== undefined ? { count } : {}),
            });
        }
    }
    return rows.sort((a, b) => compareNumbers(a.inventory, b.inventory) || compareNumbers(a.stack, b.stack) || compareText(a.item, b.item));
}

function readFilters(value: unknown): FilterRead[] {
    return requireList(value).map(raw => readIndexedFilter(requireRecord(raw)))
        .sort((a, b) => compareNumbers(a.index, b.index));
}

function readFilterFields(filter: Json): SplitterFilterRead {
    const item = optional(filter, "name", requireString);
    const comparator = optional(filter, "comparator", requireString);
    return {
        ...(item !== undefined ? { item } : {}),
        quality: readQuality(filter),
        ...(comparator !== undefined ? { comparator } : {}),
    };
}

function readIndexedFilter(row: Json): FilterRead {
    return { index: requireNumber(field(row, "index")), ...readFilterFields(row) };
}

function readLogisticRequests(value: unknown): LogisticRequestsRead {
    const settings = requireRecord(value);
    const trash = optional(settings, "trash_not_requested", requireBoolean);
    const sections = (optional(settings, "sections", requireList) ?? []).map(raw => {
        const section = requireRecord(raw);
        const active = optional(section, "active", requireBoolean);
        const group = optional(section, "group", requireString);
        const multiplier = optional(section, "multiplier", requireNumber);
        const filters = (optional(section, "filters", requireList) ?? []).map(raw => {
            const row = requireRecord(raw);
            const type = optional(row, "type", requireString);
            const import_from = optional(row, "import_from", requireString);
            const max_count = optional(row, "max_count", requireNumber);
            const minimum_delivery_count = optional(row, "minimum_delivery_count", requireNumber);
            const request_from = optional(row, "request_from", requireString);
            return {
                ...readIndexedFilter(row),
                count: requireNumber(field(row, "count")),
                ...(type !== undefined && { type }),
                ...(import_from !== undefined && { import_from }),
                ...(max_count !== undefined && { max_count }),
                ...(minimum_delivery_count !== undefined && { minimum_delivery_count }),
                ...(request_from !== undefined && { request_from }),
            };
        });
        return {
            index: requireNumber(field(section, "index")),
            filters,
            ...(active !== undefined && { active }),
            ...(group !== undefined && { group }),
            ...(multiplier !== undefined && { multiplier }),
        };
    });
    return { sections, ...(trash !== undefined && { trash_not_requested: trash }) };
}

/** The chest shape of `infinity_settings`; the rows with an index come first, by index, and the others keep their order */
function readInfinity(settings: Json): InfinityRead {
    const rows: InfinityFilterRead[] = (optional(settings, "filters", requireList) ?? []).map(raw => {
        const row = requireRecord(raw);
        const index = optional(row, "index", requireNumber);
        const count = optional(row, "count", requireNumber);
        const mode = optional(row, "mode", requireString);
        return {
            item: requireString(field(row, "name")),
            quality: readQuality(row),
            ...(index !== undefined ? { index } : {}),
            ...(count !== undefined ? { count } : {}),
            ...(mode !== undefined ? { mode } : {}),
        };
    });
    const indexed = rows.filter(row => row.index !== undefined).sort((a, b) => compareNumbers(a.index as number, b.index as number));
    return {
        filters: [...indexed, ...rows.filter(row => row.index === undefined)],
        remove_unfiltered_items: optional(settings, "remove_unfiltered_items", requireBoolean) ?? false,
    };
}

function readInventory(inventory: Json): InventoryRead {
    const bar = optional(inventory, "bar", requireNumber);
    return {
        filters: optional(inventory, "filters", readFilters) ?? [],
        ...(bar !== undefined ? { bar } : {}),
    };
}

/** An inventory key of an entity: null is what the game writes for a vehicle with nothing in it, and gives no field */
function readInventoryKey(entity: Json, key: string): InventoryRead | undefined {
    const value = field(entity, key);
    return value === undefined || value === null ? undefined : readInventory(requireRecord(value));
}

function readEntity(raw: unknown): BlueprintEntityRead {
    const entity = requireRecord(raw);
    const position = requireRecord(field(entity, "position"));
    const entity_number = field(entity, "entity_number");
    if (!Number.isInteger(entity_number)) refuse();

    const recipe = optional(entity, "recipe", requireString);
    const recipe_quality = optional(entity, "recipe_quality", requireString);
    const filter_mode = optional(entity, "filter_mode", requireString);
    const override_stack_size = optional(entity, "override_stack_size", requireNumber);
    const bar = optional(entity, "bar", requireNumber);
    const request_filters = optional(entity, "request_filters", readLogisticRequests);
    const settings = optional(entity, "infinity_settings", requireRecord);
    const infinity = settings && !has(settings, "name") ? readInfinity(settings) : undefined;
    const infinity_name = settings?.name;
    const infinity_fluid = settings && typeof infinity_name === "string" && infinity_name !== "" ? {
        name: infinity_name,
        ...(typeof settings.mode === "string" && { mode: settings.mode }),
        ...(typeof settings.percentage === "number" && Number.isFinite(settings.percentage) && settings.percentage >= 0 && { percentage: settings.percentage }),
        ...(typeof settings.temperature === "number" && Number.isFinite(settings.temperature) && { temperature: settings.temperature }),
    } : undefined;
    // both inventory keys are read, so that a wrong one is refused, though only one is kept
    const wagon_inventory = readInventoryKey(entity, "inventory");
    const trunk_inventory = readInventoryKey(entity, "trunk_inventory");
    const inventory = wagon_inventory ?? trunk_inventory;
    const orientation = optional(entity, "orientation", requireNumber);
    const type = optional(entity, "type", requireString);
    const input_priority = optional(entity, "input_priority", requireString);
    const output_priority = optional(entity, "output_priority", requireString);
    const filter = optional(entity, "filter", value => readFilterFields(requireRecord(value)));
    const control_behavior = optional(entity, "control_behavior", requireRecord);
    // an inserter's spoil priority is kept only as text: any other value is passed over, and the blueprint is still read
    const spoil = field(entity, "spoil_priority");
    const spoil_priority = typeof spoil === "string" ? spoil : undefined;
    const automatic_requests = optional(entity, "use_transitional_requests", requireBoolean) ?? false;

    return {
        entity_number: entity_number as number,
        name: requireString(field(entity, "name")),
        position: { x: requireNumber(field(position, "x")), y: requireNumber(field(position, "y")) },
        direction: optional(entity, "direction", requireNumber) ?? 0,
        mirror: optional(entity, "mirror", requireBoolean) ?? false,
        quality: readQuality(entity),
        ...(recipe !== undefined ? { recipe } : {}),
        ...(recipe_quality !== undefined ? { recipe_quality } : {}),
        ...(infinity_fluid !== undefined && { infinity_fluid }),
        requests: optional(entity, "items", readRequests) ?? [],
        ...(request_filters !== undefined && { request_filters }),
        filters: optional(entity, "filters", readFilters) ?? [],
        ...(entity.name === "ee-infinity-loader" && Array.isArray(entity.filters)
            && entity.filters.every(row => field(requireRecord(row), "quality") !== undefined)
            && { explicit_filter_qualities: true as const }),
        use_filters: optional(entity, "use_filters", requireBoolean) ?? false,
        ...(filter_mode !== undefined ? { filter_mode } : {}),
        ...(override_stack_size !== undefined ? { override_stack_size } : {}),
        ...(bar !== undefined ? { bar } : {}),
        ...(infinity !== undefined ? { infinity } : {}),
        ...(inventory !== undefined ? { inventory } : {}),
        ...(orientation !== undefined ? { orientation } : {}),
        ...(type !== undefined ? { type } : {}),
        ...(input_priority !== undefined ? { input_priority } : {}),
        ...(output_priority !== undefined ? { output_priority } : {}),
        ...(filter !== undefined ? { filter } : {}),
        ...(control_behavior !== undefined ? { control_behavior } : {}),
        ...(spoil_priority !== undefined ? { spoil_priority } : {}),
        ...(automatic_requests && { use_transitional_requests: true as const }),
    };
}

/**
 * The game version in a blueprint is one number: the four 16-bit parts, major first. The parts come by division, which
 * is exact up to 2^53, and not by bit operators, which work on 32 bits.
 */
function readVersion(value: unknown): GameVersion {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) refuse();
    return {
        major: Math.floor(value / PART ** 3),
        minor: Math.floor(value / PART ** 2) % PART,
        patch: Math.floor(value / PART) % PART,
        build: value % PART,
    };
}

/**
 * The entities at either end of the blueprint's wires, each row `[entity, connector, entity, connector]` as the game
 * writes it. A row the import cannot read is passed over, and so is a `wires` that is no list: a wire never refuses a paste.
 */
function wiredOf(wires: unknown): Set<number> {
    const wired = new Set<number>();
    if (!Array.isArray(wires)) return wired;
    for (const row of wires) {
        if (!Array.isArray(row) || row.length !== 4 || typeof row[0] !== "number" || typeof row[2] !== "number") continue;
        wired.add(row[0]);
        wired.add(row[2]);
    }
    return wired;
}

/** Whether a row of `wires` is a circuit wire: its connectors are 1 to 4, and those of a power wire are 5 and higher */
export const isCircuitWire = (row: readonly unknown[]): boolean =>
    [row[1], row[3]].some(connector => typeof connector === "number" && connector >= 1 && connector <= 4);

/** What the calculation takes of a blueprint, each part as the game writes it, or as a saved build gives it back */
export interface BlueprintParts { version: unknown; entities: unknown; tiles: unknown }

function readParts({ version: raw_version, entities: raw_entities, tiles: raw_tiles }: BlueprintParts): DecodeOutcome {
    const version = raw_version === undefined ? null : readVersion(raw_version);
    if (version !== null && version.major < 2) return { kind: "problem", problem: "game-version" };
    const raw = raw_entities === undefined ? [] : requireList(raw_entities);
    const entities = raw.map(readEntity).sort((a, b) => compareNumbers(a.entity_number, b.entity_number));
    if (entities.length === 0) return { kind: "problem", problem: "no-entities" };
    const tiles = Array.isArray(raw_tiles) ? raw_tiles.filter((tile: unknown): tile is BlueprintTile =>
        isRecord(tile) && typeof tile.name === "string" && isRecord(tile.position)
        && Number.isInteger(tile.position.x) && Number.isInteger(tile.position.y)) : [];
    return { kind: "blueprint", version, entities, ...(tiles.length > 0 && { tiles }) };
}

/** Each entity with the defaults that the game leaves out, or the reason why these parts are no blueprint. It never throws. */
export function decodeParts(parts: BlueprintParts): DecodeOutcome {
    try {
        return readParts(parts);
    } catch {
        // a part that the import does not read
        return { kind: "problem", problem: "not-a-blueprint" };
    }
}

function readBlueprint(blueprint: Json): DecodeOutcome {
    const wires = field(blueprint, "wires");
    const outcome = readParts({ version: field(blueprint, "version"), entities: field(blueprint, "entities"), tiles: field(blueprint, "tiles") });
    if (outcome.kind === "problem") return outcome;
    const wired = wiredOf(wires);
    const circuit_wires = Array.isArray(wires) && wires.some(row => Array.isArray(row) && isCircuitWire(row));
    return { ...outcome, entities: outcome.entities.map(entity => wired.has(entity.entity_number) ? { ...entity, wired: true as const } : entity),
        ...(circuit_wires && { circuit_wires }) };
}

/** The entities of a blueprint as plain JSON, the object that a blueprint string holds under `blueprint`, or the reason it has none. It never throws. */
export function decodeBlueprintJson(blueprint: unknown): DecodeOutcome {
    try {
        return isRecord(blueprint) ? readBlueprint(blueprint) : { kind: "problem", problem: "not-a-blueprint" };
    } catch {
        // a blueprint with a part the import does not read
        return { kind: "problem", problem: "not-a-blueprint" };
    }
}

/**
 * The entities of a pasted blueprint string, or the reason it has none. It takes no game data and does not know what
 * kind of thing an entity is. It never throws: any text gives an outcome, and the same text gives the same outcome.
 * Safe to run in a web worker. A string that unpacks to more than `max_bytes` is no blueprint.
 */
export function decodeBlueprint(text: string, max_bytes?: number): DecodeOutcome {
    try {
        const trimmed = typeof text === "string" ? text.trim() : "";
        if (!trimmed.startsWith("0")) return { kind: "problem", problem: "not-a-blueprint" };
        const file: unknown = decodeBlueprintFileBrowser(trimmed, max_bytes);
        if (!isRecord(file)) return { kind: "problem", problem: "not-a-blueprint" };
        if (has(file, "blueprint_book")) return { kind: "problem", problem: "book" };
        if (has(file, "upgrade_planner") || has(file, "deconstruction_planner")) return { kind: "problem", problem: "planner" };
        return decodeBlueprintJson(field(file, "blueprint"));
    } catch {
        // a string that does not decode
        return { kind: "problem", problem: "not-a-blueprint" };
    }
}
