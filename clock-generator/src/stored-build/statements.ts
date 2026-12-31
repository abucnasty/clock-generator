/** What the user stated in the records of a build, from and to the additions and the row numbers that the import of today reads */
import type { EntityRecord } from "../entities/record/all";
import type { KindName } from "../entities/record/kinds";
import { isRecord } from "../entities/record/refusal";
import type { ImportList } from "../import/outcome";
import type { BuildStatements } from "../layout-build/read";
import type { BeltAddition, EntityAddition, LaneAddition } from "../layout-build/schema";

type Json = Record<string, unknown>;
type Additions = NonNullable<BuildStatements["additions"]>;
type Statements = Pick<BuildStatements, "additions" | "numbers">;

/** Where a record has each addition of an entity: a field of its own, or one inside another field */
const PLACES: Readonly<Record<keyof EntityAddition, readonly [string, string?]>> = {
    crafting_speed: ["overrides", "crafting_speed"],
    productivity: ["overrides", "productivity"],
    energy_consumption_bonus: ["overrides", "energy_consumption_bonus"],
    speed_bonus: ["overrides", "speed_bonus"],
    enable_control: ["overrides", "enable_control"],
    recipe: ["circuit_set", "recipe"],
    filters: ["circuit_set", "filters"],
    fuel: ["fuel"],
    ore: ["ore"],
    front_end_supply: ["front_end_supply"],
    contents: ["contents"],
    remove_cargo: ["remove_cargo"],
    output_end: ["output_end"],
};
const LANE_FIELDS: Readonly<Record<keyof LaneAddition, string>> = {
    item: "item", supply_rate: "supply_rate", lane_end: "lane_end", sharing: "sharing", stack_size: "stack_size", export_rate: "secondary_setpoint",
};
const LANES = [["lane_1", "1"], ["lane_2", "2"]] as const;

/** The list whose rows the entities of a kind can be. The number of any other entity names no row. */
const LIST_OF: Readonly<Partial<Record<KindName, ImportList>>> = {
    machine: "machines", drill: "drills", inserter: "inserters", chest: "chests", vehicle: "chests", "rocket-silo": "chests",
    belt: "belts", "underground-belt": "belts", splitter: "belts", loader: "belts",
};

const definedIn = (fields: Json): Json => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
const isEmpty = (fields: object): boolean => Object.keys(fields).length === 0;

/** The import takes no answer for the filters of a loader */
export const hasUnusedFilters = (record: EntityRecord): boolean => record.kind === "loader" && record.circuit_set?.filters != null;

function entityAdditionOf(record: EntityRecord): Json {
    const at = (value: unknown, key: string): unknown => isRecord(value) ? value[key] : undefined;
    return definedIn(Object.fromEntries(Object.entries(PLACES).map(([field, [outer, inner]]) => {
        const value = inner === undefined ? at(record, outer) : at(at(record, outer), inner);
        // null: a circuit sets the recipe or the filters, and the user has not said which
        return [field, value === null || field === "filters" && record.kind === "loader" ? undefined : value];
    })));
}

function beltAdditionOf(record: EntityRecord): Json {
    if (!("lanes" in record || "flow_direction" in record)) return {};
    const { lanes, flow_direction } = record;
    return definedIn({ flow_direction, ...Object.fromEntries(LANES.map(([key, lane]) => {
        const stated: Json | undefined = lanes?.[lane];
        return [key, stated && Object.fromEntries(Object.entries(LANE_FIELDS).flatMap(([field, name]) => stated[name] === undefined ? [] : [[field, stated[name]]]))];
    })) });
}

export function statementsOf(records: readonly EntityRecord[]): Statements {
    const tableOf = (additionOf: (record: EntityRecord) => Json) => Object.fromEntries(records.map(record => [record.entity_number, additionOf(record)] as const).filter(([, addition]) => !isEmpty(addition)));
    const numbers: Partial<Record<ImportList, Record<number, number>>> = {};
    for (const { kind, entity_number, number } of records) {
        const list = LIST_OF[kind];
        if (list !== undefined && number !== undefined) (numbers[list] ??= {})[entity_number] = number;
    }
    return { additions: { entities: tableOf(entityAdditionOf), belts: tableOf(beltAdditionOf) } as Additions, numbers };
}

/** The record with what these tables state for it */
export function withStatements(record: EntityRecord, { additions, numbers }: Statements): EntityRecord {
    const { entity_number } = record, list = LIST_OF[record.kind];
    const stated = { ...record } as EntityRecord & Json;
    const number = list && numbers?.[list]?.[entity_number];
    if (number !== undefined) stated.number = number;
    for (const [field, value] of Object.entries(additions?.entities?.[entity_number] ?? {})) {
        const [outer, inner] = PLACES[field as keyof EntityAddition];
        Object.assign(stated, { [outer]: inner === undefined ? value : { ...stated[outer] as Json | undefined, [inner]: value } });
    }
    const { flow_direction, ...of_lanes }: BeltAddition = additions?.belts?.[entity_number] ?? {};
    const lanes = Object.fromEntries(LANES.flatMap(([key, lane]) => {
        const addition = of_lanes[key];
        return addition === undefined ? [] : [[lane, Object.fromEntries(Object.entries(addition).map(([field, value]) => [LANE_FIELDS[field as keyof LaneAddition], value]))]];
    }));
    return Object.assign(stated, { ...(flow_direction !== undefined && { flow_direction }), ...(!isEmpty(lanes) && { lanes }) });
}
