/**
 * The record of the game's key `items`: the items that a blueprint requests for an entity. The modules stand by slot, because
 * the page and the edits work by slot. All other requests are `item_requests`, one row for each slot.
 */
import { z } from "zod";
import { strictObject } from "../../config/zod-issues";
import { object, value, type FieldValue } from "./fields";

/** The names are text, not only items of the game data: a blueprint can have those of a mod. The quality and the count are there only where the blueprint states them. */
const ModuleSchema = strictObject({ name: z.string(), quality: z.string().optional(), count: z.literal(1).optional() });
export type StoredModule = z.output<typeof ModuleSchema>;

/** By slot, `null` for an empty one */
export const ModulesSchema = z.array(ModuleSchema.nullable());

/** Modules in a slot from here on are `item_requests`, so that a wrong slot does not make a list of any length */
export const MODULE_SLOT_LIMIT = 256;

/** The requested item, `id` in the blueprint */
export const REQUESTED_ITEM = object({ name: value(z.string()) }, { quality: value(z.string()) });

/**
 * One slot of a request, or a request that names no slot. Its `blueprint_rest` has the shape of the request in the
 * blueprint: `items.in_inventory` there holds the unread keys of this slot.
 */
const ITEM_REQUEST = object({ item: REQUESTED_ITEM }, { inventory: value(z.number().int()), slot: value(z.number().int()), count: value(z.number()) });
export type ItemRequest = FieldValue<typeof ITEM_REQUEST>;

export const ItemRequestsSchema = z.array(ITEM_REQUEST.schema.refine(({ inventory, slot, count }) =>
    slot === undefined ? inventory === undefined && count === undefined : inventory !== undefined));

/** The two fields as a record has them */
export interface StoredItems { modules?: (StoredModule | null)[]; item_requests?: ItemRequest[] }
