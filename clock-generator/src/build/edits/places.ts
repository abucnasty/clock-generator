/** Where a record has what the user states, by the names that the page and the import have for it */
import type { EnableControlOverrideConfig } from "../../config/schema-entities";
import type { ItemRef, RecipeRef } from "../../data/item-ref";
import type { InserterRecord } from "../../entities/inserter/record";
import type { RocketSiloRecord } from "../../entities/rocket-silo/record";
import type { UndergroundBeltRecord } from "../../entities/underground-belt/record";
import type { VehicleRecord } from "../../entities/vehicle/record";
import type { KindName } from "../../entities/record/kinds";
import type { ImportList } from "../../import/outcome";

/** The list whose rows the entities of a kind can be. The number of any other entity names no row. */
export const LIST_OF: Readonly<Partial<Record<KindName, ImportList>>> = {
    machine: "machines", drill: "drills", inserter: "inserters", chest: "chests", vehicle: "chests", "rocket-silo": "chests",
    belt: "belts", "underground-belt": "belts", splitter: "belts", loader: "belts",
};

/** What the user can state for an entity and the blueprint cannot hold */
export interface StatedOfEntity {
    crafting_speed: number;
    productivity: number;
    energy_consumption_bonus: number;
    speed_bonus: number;
    enable_control: EnableControlOverrideConfig;
    /** Only where a circuit sets it, as `filters` */
    recipe: RecipeRef;
    filters: ItemRef[];
    fuel: ItemRef;
    ore: ItemRef;
    front_end_supply: NonNullable<InserterRecord["front_end_supply"]>;
    /** By slot for a car, tank or cargo wagon, and without slots for a rocket silo */
    contents: NonNullable<VehicleRecord["contents"] | RocketSiloRecord["contents"]>;
    remove_cargo: boolean;
    output_end: NonNullable<UndergroundBeltRecord["output_end"]>;
}

/** A field of its own, or one inside another field */
export const PLACES: Readonly<Record<keyof StatedOfEntity, readonly [string, string?]>> = {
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

/** The one field of a lane that a record has another name for */
export const SECONDARY_SETPOINT = { stated: "export_rate", record: "secondary_setpoint" } as const;

/** What the user can state for one lane of a belt, by the names that the page has for it */
export interface StatedOfLane {
    item: ItemRef | null;
    supply_rate: number;
    lane_end: "dead_end" | "infinite" | "unknown";
    sharing: "shared" | "per_copy";
    stack_size: number;
    export_rate: number;
}

/** What the user can state for a belt: its flow direction and the fields of each lane */
export interface StatedOfBelt {
    flow_direction: 0 | 4 | 8 | 12;
    lane_1: { [Key in keyof StatedOfLane]?: StatedOfLane[Key] | undefined };
    lane_2: { [Key in keyof StatedOfLane]?: StatedOfLane[Key] | undefined };
}
