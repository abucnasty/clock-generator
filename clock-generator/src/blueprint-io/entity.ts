/** One entity of a blueprint, as plain JSON, from and to its record. Nothing here knows a kind: each says in its own file what it owns. */
import { z } from "zod";
import { COMMON_NEEDED, COMMON_STATED, type CommonRecord } from "../entities/record/common";
import { value, type Fields } from "../entities/record/fields";
import type { StoredItems } from "../entities/record/items";
import type { RecordKind } from "../entities/record/kind";
import { isRecord, refusal, type FieldPath, type Refusal } from "../entities/record/refusal";
import { ownedKeyInRequestRest, storedItems, writtenItems } from "./items";
import { ownedKeyInRest, splitKeys, withRest, writtenKeys, type WrongValue } from "./rest";

/** `wrong` lists the owned keys that the record leaves in its rest, for the caller to tell the user of */
export interface RecordRead<Record> { kind: "record"; record: Record; wrong: WrongValue[] }

const NAME = { name: value(z.string()) };
const ownedKeysOf = ({ blueprint }: RecordKind): Fields => ({ ...COMMON_NEEDED, ...COMMON_STATED, ...blueprint });

/**
 * The record of an entity that is of this kind. It states nothing that the blueprint leaves out. `wired` tells whether a
 * circuit wire is on the entity. The circuit itself is not kept, only what it sets.
 */
export function recordOfEntity<Record extends CommonRecord>(kind: RecordKind<Record>, raw: unknown, { wired }: { wired: boolean }): RecordRead<Record> | Refusal {
    if (!isRecord(raw)) return { kind: "refused", reason: "The blueprint has an entity that is not one." };
    const { control_behavior, ...keys } = raw;
    const { own, rest, wrong } = splitKeys({ ...NAME, ...ownedKeysOf(kind) }, keys);
    const missing = ["name", ...Object.keys(COMMON_NEEDED)].find(key => !Object.hasOwn(own, key));
    if (missing !== undefined) return refusal([missing], field => `An entity of the blueprint has no ${field}, or a wrong one.`);
    const { entity_number, name, ...fields } = own;
    const { items: raw_items, ...rest_without_items } = rest;
    const has_items = kind.items !== undefined && Object.hasOwn(rest, "items");
    const items = has_items ? storedItems(raw_items, kind.items?.module_inventory) : undefined;
    if (has_items && items === undefined) wrong.push({ path: ["items"], value: raw_items });
    if (control_behavior !== undefined && !isRecord(control_behavior)) wrong.push({ path: ["control_behavior"], value: control_behavior });
    const circuit_set = isRecord(control_behavior) ? kind.circuit_set?.of({ control_behavior, wired, prototype: name as string }) : undefined;
    const record = withRest({ entity_number, kind: kind.kind, prototype: name, ...fields, ...items, ...(circuit_set !== undefined && { circuit_set }) },
        items === undefined ? rest : rest_without_items);
    return { kind: "record", record: record as unknown as Record, wrong };
}

/** The entity as the game reads it. What only the user states, and what a circuit sets, has no place in it. */
export function entityOfRecord<Record extends CommonRecord>(kind: RecordKind<Record>, record: Record): { entity_number: number; name: string; [key: string]: unknown } {
    const items = kind.items === undefined ? undefined : writtenItems(record as StoredItems, kind.items.module_inventory);
    return {
        ...record.blueprint_rest,
        entity_number: record.entity_number, name: record.prototype,
        ...writtenKeys(ownedKeysOf(kind), { ...record }),
        ...(items !== undefined && { items }),
    };
}

/** The path of the first key that stands in a `blueprint_rest` of this record though the record owns it. A circuit has no place there either. */
export function misplacedKeyOf<Record extends CommonRecord>(kind: RecordKind<Record>, record: Record): FieldPath | undefined {
    const { blueprint_rest = {}, item_requests = [] } = record as CommonRecord & StoredItems;
    if (Object.hasOwn(blueprint_rest, "control_behavior")) return ["blueprint_rest", "control_behavior"];
    if (kind.items !== undefined && storedItems(blueprint_rest.items) !== undefined) return ["blueprint_rest", "items"];
    for (const [index, request] of item_requests.entries()) {
        const found = ownedKeyInRequestRest(request, ["item_requests", index]);
        if (found !== undefined) return found;
    }
    return ownedKeyInRest({ ...NAME, ...ownedKeysOf(kind) }, { ...record });
}
