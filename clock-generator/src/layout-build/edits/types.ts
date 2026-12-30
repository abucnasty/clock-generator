/**
 * An edit of a saved build is a pure function from the build to a new one, or to a refusal with its reason. It runs on the
 * site's main thread, so nothing in this folder but edit-data.ts loads game data, zod or the blueprint codec. The rules are in
 * docs/maintainer/layout-build-format.md.
 */
import type { PrototypeRow, PrototypeVector, Tile } from "../../import/world";
import type { BeltAddition, LaneAddition, LayoutBuild } from "../schema";

/** What the edits need of one prototype. `belt_speed` is that of a belt, an underground belt, a splitter or a loader, in tiles a tick. */
export type EditPrototype = PrototypeRow & {
    belt_speed?: number;
    /** The box that collides in the game, facing north, about the entity's position */
    collision_box?: readonly [readonly [number, number], readonly [number, number]];
    /** Where an inserter takes from and drops, facing north */
    pickup_position?: PrototypeVector;
    insert_position?: PrototypeVector;
    /** With `module_inventory` and `modules`, only where the entity has a slot */
    module_slots?: number;
    /** The number of the inventory that its modules are in */
    module_inventory?: number;
    /** The names of the modules that may stand in it */
    modules?: string[];
};

/** The prototypes by name, as plain JSON: `editDataOf` makes it from the game data */
export type EditData = Readonly<Record<string, EditPrototype>>;

/** The fields of a lane that were said about one end of its belt */
export type EndField = Extract<keyof LaneAddition, "supply_rate" | "export_rate" | "lane_end">;

/** What was said about one end of one belt, and now stands for one more part of it (`repeated`) or no longer for this part (`calculated`) */
export interface BeltNotice { kind: "repeated" | "calculated"; entity_number: number; lane: 1 | 2; field: EndField }

export interface Edited {
    kind: "edited";
    build: LayoutBuild;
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
 */
export type EditRefusalCode = "occupied" | "off-grid" | "bad-direction" | "not-a-path" | "unknown-entity" | "no-entity" | "other-kind" | "not-a-setting"
    | "circuit-sets-it" | "no-module-room" | "module-not-allowed" | "underground-too-far" | "belt-branches";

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

export type EditOutcome = Edited | EditRefusal;

/** `placed`: what the earlier edits of the same step placed (`editInOneStep`), empty for an edit on its own */
export type LayoutEdit = (build: LayoutBuild, data: EditData, placed?: readonly number[]) => EditOutcome;

/** A step in whole tiles */
export type TileStep = { x: number; y: number };

/** A change of the additions of a belt: a lane's fields one by one, and `undefined` to remove a field or all of a lane */
export type BeltAdditionPatch = { [Key in keyof BeltAddition]?: BeltAddition[Key] | undefined };
