/**
 * An edit of a saved build is a pure function from the build to a new one, or to a refusal with its reason. It runs on the
 * site's main thread, so nothing in this folder loads game data or zod. The rules are in docs/maintainer/entity-records.md.
 */
import type { PrototypeRow, PrototypeVector, Tile } from "../../import/world";

/** Effective beacon stats at one quality level. */
export interface EditBeaconQuality {
    level: number;
    module_slots: number;
    supply_area_distance: number;
    distribution_effectivity: number;
}

/** Beacon scaling metadata from game data, only on beacon prototypes. */
export interface EditBeaconData {
    supply_area_distance: number;
    distribution_effectivity: number;
    distribution_effectivity_bonus_per_quality_level?: number;
    quality_affects_supply_area_distance?: boolean;
    quality_affects_module_slots?: boolean;
    by_quality: Readonly<Record<string, EditBeaconQuality>>;
}

/** What the edits need of one prototype. `belt_speed` is that of a belt, an underground belt, a splitter or a loader, in tiles a tick. */
export type EditPrototype = PrototypeRow & {
    belt_speed?: number;
    /** The box that collides in the game, facing north, about the entity's position */
    collision_box?: readonly [readonly [number, number], readonly [number, number]];
    /** Where an inserter takes from and drops, facing north */
    pickup_position?: PrototypeVector;
    insert_position?: PrototypeVector;
    /** Where a drill or a recycler places its result, facing north */
    vector_to_place_result?: PrototypeVector;
    /** With `module_inventory` and `modules`, only where the entity has a slot */
    module_slots?: number;
    /** The number of the inventory that its modules are in */
    module_inventory?: number;
    /** The names of the modules that may stand in it */
    modules?: string[];
    /** Supply area, distribution efficiency, and quality scaling for beacons */
    beacon?: EditBeaconData;
    /** Inventory slots of a chest or vehicle at normal quality */
    inventory_size?: number;
    /** Inventory slots by quality where quality scales inventory size (cargo wagon) */
    inventory_size_by_quality?: Readonly<Record<string, number>>;
};

/** The prototypes by name, as plain JSON: `editDataOf` makes it from the game data */
export type EditData = Readonly<Record<string, EditPrototype>>;

/** The fields of a lane that were said about one end of its belt, by the names that the page has for them */
export type EndField = "supply_rate" | "export_rate" | "lane_end";

/** What was said about one end of one belt, and now stands for one more part of it (`repeated`) or no longer for this part (`calculated`) */
export interface BeltNotice { kind: "repeated" | "calculated"; entity_number: number; lane: 1 | 2; field: EndField }

export interface EditedOf<Build> {
    kind: "edited";
    build: Build;
    /** The entity numbers of what is new, in the order given */
    placed: number[];
    belt_notices: BeltNotice[];
    /** The last entity of the chosen section is gone, so the build has no section any more */
    section_lost?: true;
}

/**
 * - `off-grid`: no whole tiles, `bad-direction`: none of the four ways, `not-a-path`: a drag with tiles that are not side by side
 * - `unknown-entity`: the data has no size for the name, `no-entity`: the blueprint has no entity of the number
 * - `other-kind`: a name or an entity of another kind than the edit can use there
 * - `not-a-setting`: the entity does not have it, or has it in the blueprint and not as an addition
 * - `no-number-left`: the build has an entity with the highest number that a build can hold, or close to it
 * - `wrong-value`: the setting exists and cannot have this value
 */
export type EditRefusalCode = "occupied" | "off-grid" | "bad-direction" | "not-a-path" | "unknown-entity" | "no-entity" | "other-kind" | "not-a-setting"
    | "no-number-left" | "wrong-value" | "circuit-sets-it" | "no-module-room" | "module-not-allowed" | "underground-too-far" | "belt-branches";

export interface EditRefusal {
    kind: "refused";
    code: EditRefusalCode;
    /** One plain sentence for a user, without numbers */
    reason: string;
    /** The entities of the given build that it is about: a copy by its original, and none for what is new. For `occupied` also the one that stands there. */
    entities: number[];
    tile?: Tile;
    /** The place of the edit in `editInOneStep` */
    edit?: number;
}

/** `placed`: what the earlier edits of the same step placed (`editInOneStep`), empty for an edit on its own */
export type EditOf<Build> = (build: Build, data: EditData, placed?: readonly number[]) => EditedOf<Build> | EditRefusal;

/** A step in whole tiles */
export type TileStep = { x: number; y: number };
