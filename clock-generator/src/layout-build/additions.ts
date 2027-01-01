/** What the user stated in the record of an entity, by the names that the import and its rows have for it. The user may have taken a value from the import or typed it over a row. */
import { LIST_OF, PLACES, SECONDARY_SETPOINT, type StatedOfBelt, type StatedOfEntity, type StatedOfLane } from "../build/edits/places";
import type { EntityRecord } from "../entities/record/all";
import { isRecord } from "../entities/record/refusal";
import type { Addition } from "./answers";

export type EntityAddition = Partial<StatedOfEntity>;
export type LaneAddition = Partial<StatedOfLane>;
export interface BeltAddition { flow_direction?: StatedOfBelt["flow_direction"]; lane_1?: LaneAddition; lane_2?: LaneAddition }

type Json = Record<string, unknown>;

const LANE_FIELDS: Readonly<Record<keyof LaneAddition, string>> = {
    item: "item", supply_rate: "supply_rate", lane_end: "lane_end", sharing: "sharing", stack_size: "stack_size", export_rate: SECONDARY_SETPOINT.record,
};
const LANES = [["lane_1", "1"], ["lane_2", "2"]] as const;

const definedIn = (fields: Json): Json => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));

/** The import takes no answer for the filters of a loader */
export const hasUnusedFilters = (record: EntityRecord): boolean => record.kind === "loader" && record.circuit_set?.filters != null;

export function entityAdditionOf(record: EntityRecord): EntityAddition {
    const at = (value: unknown, key: string): unknown => isRecord(value) ? value[key] : undefined;
    return definedIn(Object.fromEntries(Object.entries(PLACES).map(([field, [outer, inner]]) => {
        const value = inner === undefined ? at(record, outer) : at(at(record, outer), inner);
        // null: a circuit sets the recipe or the filters, and the user has not said which
        return [field, value === null || field === "filters" && record.kind === "loader" ? undefined : value];
    })));
}

export function beltAdditionOf(record: EntityRecord): BeltAddition {
    if (!("lanes" in record || "flow_direction" in record)) return {};
    const { lanes, flow_direction } = record;
    return definedIn({ flow_direction, ...Object.fromEntries(LANES.map(([key, lane]) => {
        const stated: Json | undefined = lanes?.[lane];
        return [key, stated && Object.fromEntries(Object.entries(LANE_FIELDS).flatMap(([field, name]) => stated[name] === undefined ? [] : [[field, stated[name]]]))];
    })) });
}

/** The record with these additions, all of them for its entity, and with the number of its row */
export function withAdditionsOn(record: EntityRecord, additions: readonly Addition[], number: number | undefined): EntityRecord {
    const stated = { ...record } as EntityRecord & Json;
    if (number !== undefined && LIST_OF[record.kind] !== undefined) stated.number = number;
    const put = (outer: string, inner: string | undefined, value: unknown) =>
        Object.assign(stated, { [outer]: inner === undefined ? value : { ...stated[outer] as Json | undefined, [inner]: value } });
    for (const addition of additions) {
        if (addition.on === "entity") {
            const [outer, inner] = PLACES[addition.field];
            put(outer, inner, addition.value);
        } else if (addition.on === "belt") put(addition.field, undefined, addition.value);
        else put("lanes", String(addition.lane), { ...(stated.lanes as Json | undefined)?.[addition.lane] as Json | undefined, [LANE_FIELDS[addition.field]]: addition.value });
    }
    return stated;
}
