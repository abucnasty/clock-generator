/** A whole blueprint, as plain JSON, from and to what a build keeps of it beside the records of its entities */
import { z } from "zod";
import { isCombinator } from "../entities/other/record";
import { object, rows, value, type BlueprintRest, type Field, type StatedValues } from "../entities/record/fields";
import { isRecord, type FieldPath, type Refusal } from "../entities/record/refusal";
import { ownedKeyInRest, ownedValue, splitKeys, withRest, writtenKeys, type WrongValue } from "./rest";

type Json = Record<string, unknown>;

export const CIRCUIT_WIRE_ERROR = "The build has a circuit wire, and a build is saved without its circuits.";

const NUMBER = z.number().int();
const isCircuitConnector = (connector: unknown): boolean => typeof connector === "number" && connector >= 1 && connector <= 4;
/** A row is `[entity, connector, entity, connector]`. The connectors of a power wire are 5 and higher. */
const isCircuitWire = (row: unknown): boolean => Array.isArray(row) && (isCircuitConnector(row[1]) || isCircuitConnector(row[3]));

const isList = (value: unknown): value is unknown[] => Array.isArray(value);
/** A circuit wire that the import counts: a row that is wrong in any way sets nothing */
const isWiredRow = (row: unknown): row is number[] => isCircuitWire(row) && (row as unknown[]).length === 4 && [0, 2].every(end => typeof (row as unknown[])[end] === "number");

const WIRE = value(z.tuple([NUMBER, NUMBER, NUMBER, NUMBER]).refine(row => !isCircuitWire(row), CIRCUIT_WIRE_ERROR));
/** The game's lists that a build keeps beside the entities. All but `tiles` name entities. */
export const BLUEPRINT_LISTS = {
    tiles: rows({ name: value(z.string()), position: object({ x: value(NUMBER), y: value(NUMBER) }, {}) }, {}),
    wires: value(z.array(WIRE.schema)),
    stock_connections: rows({ stock: value(NUMBER) }, { front: value(NUMBER), back: value(NUMBER) }),
    schedules: rows({}, { locomotives: value(z.array(NUMBER)) }),
};
const { tiles, stock_connections, schedules } = BLUEPRINT_LISTS;
const ROWS: Readonly<Record<keyof typeof BLUEPRINT_LISTS, Field>> = { tiles: tiles.row, wires: WIRE, stock_connections: stock_connections.row, schedules: schedules.row };
const LISTS = Object.keys(ROWS) as (keyof typeof ROWS)[];

/** The game's key `version`: the version of the game as one number */
export const BLUEPRINT_VERSION = value(z.number().int().min(0));
const OWNED = { ...BLUEPRINT_LISTS, version: BLUEPRINT_VERSION };

type BlueprintLists = StatedValues<typeof BLUEPRINT_LISTS>;
export type BlueprintHead = BlueprintLists & { blueprint_version?: number; blueprint_rest?: BlueprintRest };

export interface BlueprintRead {
    kind: "blueprint";
    head: BlueprintHead;
    /** Without combinators, each for `recordOfEntity` */
    entities: { raw: unknown; wired: boolean }[];
    /** Entities with the number of an earlier one. The build cannot hold both. */
    repeated: unknown[];
    /** Values under an owned key that the game does not write, which stay in the rest, and references to no entity, which are left out */
    wrong: WrongValue[];
}

/**
 * The lists of a blueprint or a head without what refers to an entity that is not there, and each such reference with its path.
 * A row that is wrong in another way counts too, also in `blueprint_rest`: a later entity could get the number that it names.
 */
export function keepReferences<Lists extends object>(lists: Lists, isThere: (entity_number: number) => boolean, at: FieldPath = []): { kept: Lists; missing: WrongValue[] } {
    const missing: WrongValue[] = [];
    const isKept = (value: unknown, path: FieldPath): boolean => {
        if (!Number.isInteger(value) || isThere(value as number)) return true;
        missing.push({ path, value });
        return false;
    };
    const keepWire = (wire: unknown, path: FieldPath): unknown[] =>
        // both ends, so that each missing one is told
        !isList(wire) || [0, 2].filter(end => isKept(wire[end], [...path, end])).length === 2 ? [wire] : [];
    const keepCoupling = (row: unknown, path: FieldPath): unknown[] => {
        if (!isRecord(row)) return [row];
        const gone = ["stock", "front", "back"].filter(key => !isKept(row[key], [...path, key]));
        return gone.includes("stock") ? [] : [Object.fromEntries(Object.entries(row).filter(([key]) => !gone.includes(key)))];
    };
    const keepSchedule = (row: unknown, path: FieldPath): unknown[] => {
        if (!isRecord(row) || !isList(row.locomotives)) return [row];
        const locomotives = row.locomotives.filter((locomotive, index) => isKept(locomotive, [...path, "locomotives", index]));
        // a schedule that has lost all its trains goes, and one that the blueprint gives to no train stays
        return locomotives.length === 0 && row.locomotives.length > 0 ? [] : [{ ...row, locomotives }];
    };
    /** A row and what stands in its own rest */
    const keepRow = (keep: typeof keepWire) => (row: unknown, path: FieldPath): unknown[] => keep(row, path).flatMap(kept => {
        if (!isRecord(kept) || !isRecord(kept.blueprint_rest)) return [kept];
        return keep(kept.blueprint_rest, [...path, "blueprint_rest"]).map(blueprint_rest => ({ ...kept, blueprint_rest }));
    });
    const keepLists = (from: Json, path: FieldPath): Json => {
        const kept = { ...from };
        for (const [key, keep] of [["wires", keepWire], ["stock_connections", keepCoupling], ["schedules", keepSchedule]] as const) {
            const list = from[key];
            if (isList(list)) kept[key] = list.flatMap((row, index) => keepRow(keep)(row, [...path, key, index]));
        }
        return kept;
    };
    const kept = keepLists(lists as Json, at);
    if (isRecord(kept.blueprint_rest)) {
        const rest = kept.blueprint_rest;
        // an empty list has no place in the rest
        kept.blueprint_rest = Object.fromEntries(Object.entries(keepLists(rest, [...at, "blueprint_rest"])).filter(([key, value]) => !isList(value) || value.length > 0 || value === rest[key]));
    }
    return { kept: kept as Lists, missing };
}

/** The keys that a build owns, and all others. A wrong row of a list is among the others without the good rows, which the import can read. */
function splitHead(keys: Json): { head: BlueprintHead; wrong: WrongValue[] } {
    const { own, rest, wrong } = splitKeys({ version: BLUEPRINT_VERSION }, keys);
    const { version, ...head } = own;
    if (version !== undefined) head.blueprint_version = version;
    for (const key of LISTS) {
        const list = keys[key];
        if (list === undefined) continue;
        if (!isList(list)) {
            wrong.push({ path: [key], value: list });
            continue;
        }
        const read = list.map((row, index) => ownedValue(ROWS[key], row, [key, index]));
        const wrong_rows = list.filter((_row, index) => read[index] === undefined);
        head[key] = read.flatMap(row => row === undefined ? [] : [row.value]);
        if (wrong_rows.length > 0) rest[key] = wrong_rows;
        else delete rest[key];
        wrong.push(...read.flatMap((row, index) => row?.wrong ?? [{ path: [key, index], value: list[index] }]));
    }
    return { head: withRest(head as BlueprintHead, rest), wrong };
}

/** What a build keeps of a blueprint, the object that a blueprint string holds under `blueprint`. No circuit is in it. */
export function readBlueprint(blueprint: unknown): BlueprintRead | Refusal {
    if (!isRecord(blueprint) || !Array.isArray(blueprint.entities)) return { kind: "refused", reason: "The blueprint has no entities." };
    const { entities: all, ...keys } = blueprint as Json & { entities: unknown[] };
    const wired = new Set<unknown>((isList(keys.wires) ? keys.wires : []).filter(isWiredRow).flatMap(([from, , to]) => [from, to]));
    const entities: BlueprintRead["entities"] = [], repeated: unknown[] = [], numbers = new Set<unknown>();
    for (const raw of all) {
        const { name, entity_number } = isRecord(raw) ? raw : {};
        if (isCombinator(name)) continue;
        if (entity_number !== undefined && numbers.has(entity_number)) repeated.push(raw);
        else entities.push({ raw, wired: wired.has(entity_number) });
        numbers.add(entity_number);
    }
    const without_circuits = isList(keys.wires) ? { ...keys, wires: keys.wires.filter(row => !isCircuitWire(row)) } : keys;
    const { kept, missing } = keepReferences(without_circuits, entity_number => numbers.has(entity_number));
    // from the lists before anything was left out, so that each path is that of the blueprint, but for its circuit wires
    const { wrong } = splitHead(without_circuits);
    return { kind: "blueprint", head: splitHead(kept).head, entities, repeated, wrong: [...wrong, ...missing] };
}

/** The blueprint as the game reads it, of the head and the entities that `entityOfRecord` gives */
export function writtenBlueprint<Entity>({ blueprint_version, blueprint_rest, ...lists }: BlueprintHead, entities: Entity[]): Json & { entities: Entity[] } {
    const blueprint: Json = { ...blueprint_rest, ...writtenKeys(OWNED, { ...lists, version: blueprint_version }) };
    for (const key of LISTS) {
        const wrong_rows = blueprint_rest?.[key];
        if (lists[key] !== undefined && isList(wrong_rows)) blueprint[key] = [...blueprint[key] as unknown[], ...wrong_rows];
    }
    return { ...blueprint, entities };
}

/** The path of the first key that stands in a `blueprint_rest` of the head though the build owns it. A circuit wire has no place there either. */
export function misplacedKeyOfHead({ blueprint_version: _version, ...head }: BlueprintHead): FieldPath | undefined {
    const { blueprint_rest: rest = {} } = head;
    if (rest.entities !== undefined) return ["blueprint_rest", "entities"];
    if (isList(rest.wires) && rest.wires.some(isCircuitWire)) return ["blueprint_rest", "wires"];
    const misplaced = LISTS.find(key => { const list = rest[key]; return isList(list) && list.some(row => ownedValue(ROWS[key], row) !== undefined); });
    if (misplaced !== undefined) return ["blueprint_rest", misplaced];
    return ownedKeyInRest(OWNED, head);
}
