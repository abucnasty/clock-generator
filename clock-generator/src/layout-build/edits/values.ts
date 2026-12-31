/** The settings that the blueprint holds, by the game's own keys */
import { missingEntity, refused } from "../../build/edits/refusals";
import { prototypeOf, withFields } from "../../build/edits/standing";
import type { EditData, EditRefusal } from "../../build/edits/types";
import type { CircuitKind } from "../schema";
import { entitiesByNumber, entitiesOf, unchanged, type RawEntity } from "./blueprint";
import { editedBuild } from "./edited-build";
import { heldModulesProblem } from "./modules";
import type { LayoutEdit } from "./types";

type Rows = readonly Record<string, unknown>[];

/** The settings of an entity as the game writes them. `undefined` removes one. */
export interface EntityValues {
    name?: string;
    quality?: string;
    recipe?: string;
    recipe_quality?: string;
    override_stack_size?: number;
    use_filters?: boolean;
    filters?: Rows;
    filter_mode?: "whitelist" | "blacklist";
    spoil_priority?: "spoiled-first" | "fresh-first";
    bar?: number;
    inventory?: { filters?: Rows; bar?: number } | null;
    trunk_inventory?: { filters?: Rows; bar?: number } | null;
    infinity_settings?: Readonly<Record<string, unknown>>;
    request_filters?: Readonly<Record<string, unknown>>;
    use_transitional_requests?: boolean;
    type?: "input" | "output";
    input_priority?: "left" | "right" | "none";
    output_priority?: "left" | "right" | "none";
    filter?: Readonly<Record<string, unknown>>;
    mirror?: boolean;
}

const CHESTS = ["container", "logistic-container", "infinity-container", "linked-container"];
const LOADERS = ["loader", "loader-1x1"];

/** The entity types that have each setting; `null` for every entity */
const TYPES_WITH: Readonly<Record<keyof EntityValues, readonly string[] | null>> = {
    name: null,
    quality: null,
    recipe: ["assembling-machine"],
    recipe_quality: ["assembling-machine"],
    override_stack_size: ["inserter"],
    use_filters: ["inserter"],
    filters: ["inserter", ...LOADERS],
    filter_mode: ["inserter", ...LOADERS],
    spoil_priority: ["inserter"],
    bar: CHESTS,
    inventory: ["cargo-wagon"],
    trunk_inventory: ["car"],
    infinity_settings: ["infinity-container", "infinity-pipe"],
    request_filters: ["logistic-container"],
    use_transitional_requests: ["rocket-silo"],
    type: ["underground-belt", ...LOADERS],
    input_priority: ["splitter"],
    output_priority: ["splitter"],
    filter: ["splitter"],
    // the import reads it for the lane of an inserter's pickup or drop too
    mirror: ["assembling-machine", "furnace", "mining-drill", "inserter"],
};

/** What a circuit sets in place of the blueprint. The mode of a filter stays a setting of the blueprint. */
const SET_BY_CIRCUIT: Readonly<Partial<Record<string, CircuitKind>>> = {
    recipe: "recipe", recipe_quality: "recipe", filters: "filters", use_filters: "filters", request_filters: "requests",
};

/** The types of which one entity can take the place of another */
const LIKE_TYPES: readonly (readonly string[])[] = [CHESTS, ["assembling-machine", "furnace"]];

function nameProblem(entity: RawEntity, name: string | undefined, data: EditData): EditRefusal | undefined {
    const [from, to] = [entity.name, name ?? ""].map(one => prototypeOf(data, one)?.type);
    if (to === undefined) return refused("unknown-entity", [entity.entity_number]);
    if (from !== to && !LIKE_TYPES.some(types => from !== undefined && types.includes(from) && types.includes(to))) return refused("other-kind", [entity.entity_number]);
    const problem = heldModulesProblem(entity, data, name!);
    return problem && refused(problem, [entity.entity_number]);
}

/** Changes settings of entities that the blueprint holds */
export function setValues(numbers: readonly number[], values: EntityValues): LayoutEdit {
    return (build, data) => {
        if (numbers.length === 0) return unchanged(build);
        const present = entitiesByNumber(build);
        const missing = missingEntity(present, numbers);
        if (missing !== undefined) return missing;
        const changed = new Map<number, RawEntity>();
        for (const number of numbers) {
            const entity = present.get(number)!;
            const renamed = "name" in values && values.name !== entity.name;
            const problem = renamed ? nameProblem(entity, values.name, data) : undefined;
            if (problem !== undefined) return problem;
            const type = prototypeOf(data, values.name ?? entity.name)?.type;
            for (const key of Object.keys(values)) {
                const types = Object.prototype.hasOwnProperty.call(TYPES_WITH, key) ? TYPES_WITH[key as keyof EntityValues] : [];
                if (types !== null && (type === undefined || !types.includes(type))) return refused("not-a-setting", [number]);
                const kind = SET_BY_CIRCUIT[key];
                if (kind !== undefined && build.circuit_set?.[number]?.includes(kind)) return refused("circuit-sets-it", [number]);
            }
            changed.set(number, withFields(entity, values));
        }
        return editedBuild(build, data, {
            entities: entitiesOf(build).map(entity => changed.get(entity.entity_number) ?? entity),
            checked: [...changed].filter(([number, { name }]) => name !== present.get(number)!.name).map(([number]) => number),
        });
    };
}
