/** The settings that a blueprint holds, by the game's own keys */
import type { EntityRecord } from "../../entities/record/all";
import { kindOf } from "../../entities/record/kinds";
import { editedBuild } from "./edited-build";
import { heldModulesProblem, moduleSlotsOfPrototype } from "./modules";
import { fieldOf, recordsByNumber, unchanged, withRecords, withSettings, type LayoutEdit } from "./records";
import { missingEntity, refused } from "./refusals";
import { prototypeOf } from "./standing";
import { gameObject, listOf, anyNumber, oneOf, anyText, wholeFrom, yesOrNo, type Taker } from "./takers";
import type { EditData, EditRefusal } from "./types";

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

const wholeNumber = wholeFrom(0);
const FILTER = { name: anyText, quality: anyText, comparator: anyText };
const filterRows = listOf(gameObject({ index: anyNumber }, FILTER));
const openInventory = gameObject({}, { bar: wholeNumber, filters: filterRows });
const requestRows = listOf(gameObject({ index: anyNumber, count: anyNumber }, { ...FILTER, type: anyText, import_from: anyText, request_from: anyText, max_count: anyNumber, minimum_delivery_count: anyNumber }));
const infinityChest = gameObject({}, { filters: listOf(gameObject({ name: anyText }, { index: anyNumber, quality: anyText, count: anyNumber, mode: anyText })), remove_unfiltered_items: yesOrNo });
const infinityPipe = gameObject({}, { name: anyText, mode: anyText, percentage: value => typeof value === "number" && value < 0 ? undefined : anyNumber(value), temperature: anyNumber });
const splitterSide = oneOf("left", "right", "none");

interface Setting {
    /** The entity types that have it; `null` for every entity */
    types: readonly string[] | null;
    taker: (type: string) => Taker;
    /** What to do about a value that the record cannot have */
    advice?: string;
}
const WHOLE = "Enter a whole number, zero or more.";
const setting = (types: Setting["types"], taker: Taker, advice?: string): Setting => ({ types, taker: () => taker, advice });

const SETTINGS: Readonly<Record<Exclude<keyof EntityValues, "name">, Setting>> = {
    quality: setting(null, anyText),
    recipe: setting(["assembling-machine"], anyText),
    recipe_quality: setting(["assembling-machine", "rocket-silo"], anyText),
    override_stack_size: setting(["inserter"], wholeNumber, WHOLE),
    use_filters: setting(["inserter"], yesOrNo),
    filters: setting(["inserter", ...LOADERS], filterRows),
    filter_mode: setting(["inserter", ...LOADERS], oneOf("whitelist", "blacklist")),
    spoil_priority: setting(["inserter"], oneOf("spoiled-first", "fresh-first")),
    bar: setting(CHESTS, wholeNumber, WHOLE),
    inventory: setting(["cargo-wagon"], openInventory),
    trunk_inventory: setting(["car"], openInventory),
    infinity_settings: { types: ["infinity-container", "infinity-pipe"], taker: type => type === "infinity-pipe" ? infinityPipe : infinityChest },
    request_filters: setting(["logistic-container"], gameObject({}, { sections: listOf(gameObject({ index: anyNumber }, { active: yesOrNo, group: anyText, multiplier: anyNumber, filters: requestRows })), trash_not_requested: yesOrNo })),
    use_transitional_requests: setting(["rocket-silo"], oneOf(true)),
    type: setting(["underground-belt", ...LOADERS], oneOf("input", "output")),
    input_priority: setting(["splitter"], splitterSide),
    output_priority: setting(["splitter"], splitterSide),
    filter: setting(["splitter"], gameObject({}, FILTER)),
    // the import reads it for the lane of an inserter's pickup or drop too
    mirror: setting(["assembling-machine", "furnace", "mining-drill", "inserter"], yesOrNo),
};

/** The game writes no key for these */
const isLeftOut = (key: string, value: unknown): boolean => value === undefined || (key === "use_transitional_requests" && value === false)
    || (value === null && (key === "inventory" || key === "trunk_inventory"));

/** What a circuit sets in place of the blueprint. The mode of a filter stays a setting of the blueprint. */
const SET_BY_CIRCUIT: Readonly<Partial<Record<string, string>>> = {
    recipe: "recipe", recipe_quality: "recipe", filters: "filters", use_filters: "filters", request_filters: "requests",
};

/** The record with these settings, each as the record has it */
export function withValues(record: EntityRecord, values: Readonly<Record<string, unknown>>, data: EditData): EntityRecord | EditRefusal {
    const { entity_number, prototype } = record;
    const type = prototypeOf(data, prototype)?.type;
    // a record of another kind does not own the setting: the game data was changed after the build was read
    const is_known = type !== undefined && kindOf(prototype, type) === record.kind;
    const settings: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(values)) {
        const known = Object.hasOwn(SETTINGS, key) ? SETTINGS[key as keyof typeof SETTINGS] : undefined;
        const clearing_held = value === undefined && fieldOf(record, key as never) !== undefined;
        if (known === undefined || (!clearing_held && known.types !== null && !(is_known && known.types.includes(type)))) return refused("not-a-setting", [entity_number]);
        const by_circuit = SET_BY_CIRCUIT[key];
        const belongs_to_type = known.types === null || (is_known && known.types.includes(type));
        if (by_circuit !== undefined && belongs_to_type && fieldOf(record, "circuit_set")?.[by_circuit] !== undefined) return refused("circuit-sets-it", [entity_number]);
        settings[key] = isLeftOut(key, value) ? undefined : known.taker(type ?? "")(value);
        if (settings[key] === undefined && !isLeftOut(key, value)) return refused("wrong-value", [entity_number], known.advice === undefined ? {} : { reason: known.advice });
    }
    return withSettings(record, settings);
}

/** The types of which one entity can take the place of another. They are of one kind, so the record stays right. */
const LIKE_TYPES: readonly (readonly string[])[] = [CHESTS, ["assembling-machine", "furnace"]];

function nameProblem(record: EntityRecord, name: string | undefined, data: EditData, quality: string | undefined): EditRefusal | undefined {
    const [from, to] = [record.prototype, name ?? ""].map(one => prototypeOf(data, one)?.type);
    if (to === undefined) return refused("unknown-entity", [record.entity_number]);
    if (from !== to && !LIKE_TYPES.some(types => from !== undefined && types.includes(from) && types.includes(to))) return refused("other-kind", [record.entity_number]);
    const problem = heldModulesProblem(record, data, name!, quality);
    return problem && refused(problem, [record.entity_number]);
}

function qualityShrinksModuleRoom(record: EntityRecord, data: EditData, next_quality: string | undefined): boolean {
    const row = prototypeOf(data, record.prototype);
    if (row === undefined) return false;
    return moduleSlotsOfPrototype(row, next_quality) < moduleSlotsOfPrototype(row, record.quality);
}

/** Changes settings of entities that the blueprint holds */
export function setValues(numbers: readonly number[], values: EntityValues): LayoutEdit {
    return (build, data) => {
        if (numbers.length === 0) return unchanged(build);
        const present = recordsByNumber(build);
        const missing = missingEntity(present, numbers);
        if (missing !== undefined) return missing;
        const { name, ...settings } = values;
        const isRenamed = (record: EntityRecord) => "name" in values && name !== record.prototype;
        const changed = withRecords(build, numbers, record => {
            const next_quality = "quality" in settings ? (settings.quality as string | undefined) : record.quality;
            const problem = isRenamed(record)
                ? nameProblem(record, name, data, next_quality)
                : ("quality" in settings && (next_quality === undefined || typeof next_quality === "string") && next_quality !== record.quality && qualityShrinksModuleRoom(record, data, next_quality)
                    ? (() => {
                        const code = heldModulesProblem(record, data, record.prototype, next_quality, false);
                        return code && refused(code, [record.entity_number]);
                    })()
                    : undefined);
            return problem ?? withValues(isRenamed(record) ? { ...record, prototype: name! } : record, { ...settings }, data);
        });
        if ("kind" in changed) return changed;
        return editedBuild(build, data, { entities: changed.entities, checked: numbers.filter(number => isRenamed(present.get(number)!)) });
    };
}
