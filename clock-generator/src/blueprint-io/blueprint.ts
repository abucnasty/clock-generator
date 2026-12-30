/** A whole blueprint, as plain JSON, from and to what a build keeps of it beside the records of its entities */
import { z } from "zod";
import { isCombinator } from "../entities/other/record";
import { object, rows, value, type BlueprintRest, type StatedValues } from "../entities/record/fields";
import { isRecord, type FieldPath, type Refusal } from "../entities/record/refusal";
import { ownedKeyInRest, ownedValue, splitKeys, withRest, writtenKeys, type WrongValue } from "./rest";

type Json = Record<string, unknown>;

export const CIRCUIT_WIRE_ERROR = "The build has a circuit wire, and a build is saved without its circuits.";

const NUMBER = z.number().int();
const isCircuitConnector = (connector: unknown): boolean => typeof connector === "number" && connector >= 1 && connector <= 4;
/** A row is `[entity, connector, entity, connector]`. The connectors of a power wire are 5 and higher. */
const isCircuitWire = (row: unknown): boolean => Array.isArray(row) && (isCircuitConnector(row[1]) || isCircuitConnector(row[3]));

/** The game's lists that a build keeps beside the entities. All but `tiles` name entities. */
export const BLUEPRINT_LISTS = {
    tiles: rows({ name: value(z.string()), position: object({ x: value(z.number()), y: value(z.number()) }, {}) }, {}),
    wires: value(z.array(z.tuple([NUMBER, NUMBER, NUMBER, NUMBER]).refine(row => !isCircuitWire(row), CIRCUIT_WIRE_ERROR))),
    stock_connections: rows({ stock: value(NUMBER) }, { front: value(NUMBER), back: value(NUMBER) }),
    schedules: rows({}, { locomotives: value(z.array(NUMBER)) }),
};
const isTile = (row: unknown): boolean => ownedValue(BLUEPRINT_LISTS.tiles.row, row) !== undefined;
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

/** These lists without what refers to an entity that is not there, and each such reference with its path */
export function keepReferences<Lists extends BlueprintLists>(lists: Lists, isThere: (entity_number: number) => boolean): { kept: Lists; missing: WrongValue[] } {
    const missing: WrongValue[] = [];
    const isKept = (entity_number: number, ...path: FieldPath): boolean => {
        if (!isThere(entity_number)) missing.push({ path, value: entity_number });
        return isThere(entity_number);
    };
    const { wires, stock_connections, schedules } = lists;
    const kept = {
        ...lists,
        // both ends, so that each missing one is told
        ...(wires && { wires: wires.filter((wire, index) => ([0, 2] as const).filter(end => isKept(wire[end], "wires", index, end)).length === 2) }),
        ...(stock_connections && { stock_connections: stock_connections.flatMap(({ front, back, ...row }, index) => isKept(row.stock, "stock_connections", index, "stock") ? [{
            ...row,
            ...(front !== undefined && isKept(front, "stock_connections", index, "front") && { front }),
            ...(back !== undefined && isKept(back, "stock_connections", index, "back") && { back }),
        }] : []) }),
        ...(schedules && { schedules: schedules.flatMap((schedule, index) => {
            const locomotives = schedule.locomotives?.filter((locomotive, at) => isKept(locomotive, "schedules", index, "locomotives", at));
            // a schedule that the blueprint gives to no train stays, and one that has lost all its trains goes
            return locomotives === undefined ? [schedule] : locomotives.length === 0 && schedule.locomotives!.length > 0 ? [] : [{ ...schedule, locomotives }];
        }) }),
    };
    return { kept, missing };
}

/** What a build keeps of a blueprint, the object that a blueprint string holds under `blueprint`. No circuit is in it. */
export function readBlueprint(blueprint: unknown): BlueprintRead | Refusal {
    if (!isRecord(blueprint) || !Array.isArray(blueprint.entities)) return { kind: "refused", reason: "The blueprint has no entities." };
    const { entities: all, ...keys } = blueprint as Json & { entities: unknown[] };
    const wires = Array.isArray(keys.wires) ? keys.wires as unknown[] : undefined;
    const wired = new Set((wires ?? []).flatMap(row => isCircuitWire(row) && (row as unknown[]).length === 4 ? [(row as unknown[])[0], (row as unknown[])[2]] : []));
    const tiles = Array.isArray(keys.tiles) ? keys.tiles as unknown[] : undefined;
    const entities: BlueprintRead["entities"] = [], repeated: unknown[] = [], numbers = new Set<unknown>();
    for (const raw of all) {
        const { name, entity_number } = isRecord(raw) ? raw : {};
        if (isCombinator(name)) continue;
        if (entity_number !== undefined && numbers.has(entity_number)) repeated.push(raw);
        else entities.push({ raw, wired: wired.has(entity_number) });
        numbers.add(entity_number);
    }
    const { own, rest, wrong } = splitKeys(OWNED, { ...keys, ...(wires && { wires: wires.filter(row => !isCircuitWire(row)) }), ...(tiles && { tiles: tiles.filter(isTile) }) });
    // the import goes by the tiles that it can read, so a wrong one does not take the others with it
    const wrong_tiles = (tiles ?? []).flatMap((value, index) => isTile(value) ? [] : [{ path: ["tiles", index], value }]);
    const { version, ...lists } = own;
    const { kept, missing } = keepReferences(lists as BlueprintLists, entity_number => numbers.has(entity_number));
    return {
        kind: "blueprint", entities, repeated,
        head: withRest({ ...kept, ...(version !== undefined && { blueprint_version: version as number }) },
            { ...rest, ...(wrong_tiles.length > 0 && { tiles: wrong_tiles.map(({ value }) => value) }) }),
        wrong: [...wrong, ...wrong_tiles, ...missing],
    };
}

/** The blueprint as the game reads it, of the head and the entities that `entityOfRecord` gives */
export function writtenBlueprint<Entity>({ blueprint_version, blueprint_rest, ...lists }: BlueprintHead, entities: Entity[]): Json & { entities: Entity[] } {
    const own = writtenKeys(OWNED, { ...lists, version: blueprint_version });
    const wrong_tiles = blueprint_rest?.tiles;
    return { ...blueprint_rest, ...own, ...(Array.isArray(own.tiles) && Array.isArray(wrong_tiles) && { tiles: [...own.tiles, ...wrong_tiles] }), entities };
}

/** The path of the first key that stands in a `blueprint_rest` of the head though the build owns it. A circuit wire has no place there either. */
export function misplacedKeyOfHead({ blueprint_version: _version, ...head }: BlueprintHead): FieldPath | undefined {
    const { entities, wires, tiles } = head.blueprint_rest ?? {};
    if (entities !== undefined) return ["blueprint_rest", "entities"];
    if (Array.isArray(wires) && wires.some(isCircuitWire)) return ["blueprint_rest", "wires"];
    if (Array.isArray(tiles) && tiles.some(isTile)) return ["blueprint_rest", "tiles"];
    return ownedKeyInRest(OWNED, head);
}
