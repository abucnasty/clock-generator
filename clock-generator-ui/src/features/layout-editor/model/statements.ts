import {
    decodedItemRef,
    editInOneStep,
    inserterFilterRowStanding,
    isItemQuality,
    requestRowStanding,
    sameItem,
    setEntityAdditions,
    setModules,
    setValues,
    slotFilterRowStanding,
    STATED_PLACES,
    type EntityAdditionPatch,
    type EntityValues,
    type ItemQuality,
    type ItemRef,
    type LayoutEdit,
    type RecipeRef,
    type StatedOfEntity,
} from 'clock-generator/light';
import type { EnableControlOverrideConfig, LayoutBuild } from 'clock-generator/browser';
import { modulesOf, type PicturedRecord } from '@/utils/layoutEntityDetails';
import { entityKindOf } from '@/utils/layoutSizes';
import type { SettingsKind } from './entities';

// What is stated of an entity, and the one edit that states it: the names are those of docs/maintainer/layout-view-model.md.
// Where a build keeps each of them is known in this file alone.

/** A number of one item, as an infinity chest keeps it */
interface Stock { item: ItemRef; count: number }

/**
 * All that can be stated of an entity, by the pasted blueprint or by the user. A field that is absent is not stated. An
 * empty value is one: a list with nothing in it, `false`, or a module slot that is null.
 */
interface EveryStatement {
    recipe: RecipeRef;
    fuel: ItemRef;
    /** By slot, null for an empty one; absent only where the entity has no slot */
    modules: readonly (ItemRef | null)[];
    crafting_speed: number;
    productivity: number;
    energy_consumption_bonus: number;
    speed_bonus: number;
    /** When an inserter or a drill may work */
    enable_control: EnableControlOverrideConfig;
    ore: ItemRef;
    /** Empty where a circuit sets the filters and the user said that there are none; an inserter of the blueprint without one states nothing */
    filters: readonly ItemRef[];
    filter_mode: 'whitelist' | 'blacklist';
    /** The hand size */
    override_stack_size: number;
    front_end_supply: StatedOfEntity['front_end_supply'];
    /** The number of slots that are open */
    slot_limit: number;
    /** Of a car, a tank or a wagon; a slot counts from 1 */
    slot_filters: readonly { slot: number; item: ItemRef }[];
    /** What an infinity chest keeps */
    infinity: { stock: readonly Stock[]; remove_unfiltered_items: boolean };
    /** The items that a logistic chest asks for, in all its sections */
    requests: readonly ItemRef[];
    /** What it holds at the start */
    contents: StatedOfEntity['contents'];
    /** Whether the cargo of a silo is taken out all the time */
    remove_cargo: boolean;
    /** Quality of a rocket silo's fixed rocket-part recipe */
    recipe_quality: ItemQuality;
    /** Whether a rocket silo has automatic requests from space platforms enabled */
    use_transitional_requests: boolean;
    /** Of an underground entrance with no exit */
    output_end: StatedOfEntity['output_end'];
    /** Whether an underground belt or loader is an input or output end */
    belt_type: 'input' | 'output';
}
type Field = keyof EveryStatement;

/**
 * Chest filter list fields edited row-by-row through `model/chestFilters.ts`.
 * `stateEdit` accepts only `undefined` for these, to take the whole field back (for instance on an unused-field card).
 */
type ClearOnlyField = 'requests' | 'infinity' | 'slot_filters';

/** What can be stated of each kind. A chest here is also a vehicle or a rocket silo, and has only what that one has. */
const FIELDS = {
    machine: ['recipe', 'fuel', 'modules', 'crafting_speed', 'productivity', 'energy_consumption_bonus'],
    drill: ['ore', 'modules', 'speed_bonus', 'productivity', 'enable_control'],
    inserter: ['filters', 'filter_mode', 'override_stack_size', 'front_end_supply', 'enable_control'],
    chest: ['slot_limit', 'slot_filters', 'infinity', 'requests', 'contents', 'remove_cargo', 'recipe_quality', 'use_transitional_requests', 'modules', 'crafting_speed', 'productivity'],
    belt: ['output_end', 'belt_type'],
    beacon: ['modules'],
    other: [],
} as const satisfies Record<SettingsKind, readonly Field[]>;

export type StatedOf<Kind extends SettingsKind> = { readonly [Name in typeof FIELDS[Kind][number]]?: EveryStatement[Name] };

/**
 * A change of what is stated: `undefined` takes a statement back, and every other value states it.
 * `requests`, `infinity`, and `slot_filters` accept only `undefined` here; row edits go through `model/chestFilters.ts`.
 */
export type StatedPatch = { readonly [Name in Exclude<Field, ClearOnlyField>]?: EveryStatement[Name] | undefined } & {
    readonly [Name in ClearOnlyField]?: undefined;
} & {
    readonly prototype?: string;
    /** `undefined` for a normal one */
    readonly quality?: ItemQuality | undefined;
};

type ItemRow = { index?: number; name?: string; quality?: string; count?: number; comparator?: string; type?: string; [key: string]: unknown };
type RequestSection = { index?: number; active?: boolean; group?: string; multiplier?: number; filters?: readonly ItemRow[]; [key: string]: unknown };
type Inventory = { bar?: number; filters?: readonly ItemRow[]; [key: string]: unknown };
/** The record of an entity: all that a build holds of it. What is stated there has the name and the form that the game gives it, and each kind has only some of these fields. */
export interface StatedRecord extends PicturedRecord {
    filters?: readonly ItemRow[];
    filter_mode?: 'whitelist' | 'blacklist';
    bar?: number;
    inventory?: Inventory;
    trunk_inventory?: Inventory;
    infinity_settings?: { filters?: readonly ItemRow[]; remove_unfiltered_items?: boolean; [key: string]: unknown };
    request_filters?: { sections?: readonly RequestSection[]; trash_not_requested?: boolean; [key: string]: unknown };
    use_transitional_requests?: true;
    type?: 'input' | 'output';
}

export const recordsIn = (build: LayoutBuild): readonly StatedRecord[] => build.entities;

const itemOf = ({ name, quality }: ItemRow): ItemRef[] => {
    const decoded = decodedItemRef(name, quality);
    return decoded === undefined ? [] : [decoded];
};
/** As the game writes a quality: it leaves the normal one out */
const qualityOf = (quality: ItemQuality | undefined) => quality === 'normal' ? undefined : quality;
const rowOf = ({ name, quality }: ItemRef, index: number): ItemRow => ({ index, name, quality, comparator: '=' });

interface Change { values?: EntityValues; additions?: EntityAdditionPatch; modules?: EveryStatement['modules'] }
type FieldRule<Name extends Field> = {
    read: (record: StatedRecord) => EveryStatement[Name] | undefined;
    write: (value: EveryStatement[Name] | undefined, record: StatedRecord) => Change;
};

/** What the blueprint cannot hold, where the engine has it. One that waits for an answer is null there. */
const beside = <Name extends Field & keyof StatedOfEntity>(name: Name) => ({
    read: (record: StatedRecord) => {
        const [field, part] = STATED_PLACES[name];
        const held = record[field as keyof StatedRecord] as Record<string, unknown> | undefined;
        return ((part === undefined ? held : held?.[part]) ?? undefined) as EveryStatement[Name] | undefined;
    },
    write: (value: unknown): Change => ({ additions: { [name]: value } }),
});
const besideItem = <Name extends 'fuel' | 'ore'>(name: Name): FieldRule<Name> => {
    const base = beside(name);
    return {
        read: record => {
            const raw = base.read(record) as { name?: string; quality?: string } | undefined;
            return raw === undefined ? undefined : decodedItemRef(raw.name, raw.quality);
        },
        write: base.write,
    };
};
const inBlueprint = <Name extends 'filter_mode' | 'override_stack_size'>(name: Name) => ({
    read: (record: StatedRecord) => record[name],
    write: (value: unknown): Change => ({ values: { [name]: value } }),
});

/** The inventory of a vehicle by its key; null for what is none */
const inventoryKeyOf = ({ prototype }: StatedRecord): 'inventory' | 'trunk_inventory' | null =>
    entityKindOf(prototype) !== 'vehicle' ? null : prototype === 'cargo-wagon' ? 'inventory' : 'trunk_inventory';
function withInventory(record: StatedRecord, part: Partial<Inventory>): Change {
    const key = inventoryKeyOf(record) ?? 'inventory';
    const held = Object.fromEntries(Object.entries({ ...record[key], ...part }).filter(([, value]) => value !== undefined));
    return { values: { [key]: Object.keys(held).length === 0 ? undefined : held } };
}

const RULES: { readonly [Name in Field]: FieldRule<Name> } = {
    recipe: {
        read: record => {
            if (record.circuit_set?.recipe !== undefined) return beside('recipe').read(record);
            if (record.recipe === undefined) return undefined;
            const quality = record.recipe_quality ?? 'normal';
            return isItemQuality(quality) ? { name: record.recipe, quality } : undefined;
        },
        write: (value, { circuit_set }) => circuit_set?.recipe !== undefined ? { additions: { recipe: value } }
            : { values: { recipe: value?.name, recipe_quality: qualityOf(value?.quality) } },
    },
    fuel: besideItem('fuel'),
    modules: {
        read: modulesOf,
        write: (value = []) => ({ modules: value }),
    },
    crafting_speed: beside('crafting_speed'),
    productivity: beside('productivity'),
    energy_consumption_bonus: beside('energy_consumption_bonus'),
    speed_bonus: beside('speed_bonus'),
    enable_control: beside('enable_control'),
    ore: besideItem('ore'),
    filters: {
        read: ({ use_filters, filters = [], circuit_set }) => {
            const held = use_filters === true
                ? [...filters].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).flatMap(row => {
                    const standing = inserterFilterRowStanding({ item: row.name, quality: row.quality, comparator: row.comparator });
                    return standing.kind === 'counts' ? [standing.item] : [];
                })
                : [];
            return circuit_set?.filters ?? (held.length === 0 ? undefined : held);
        },
        write: (value, { circuit_set }) => circuit_set?.filters !== undefined ? { additions: { filters: value && [...value] } }
            : { values: value === undefined || value.length === 0 ? { use_filters: undefined, filters: undefined } : { use_filters: true, filters: value.map((item, at) => rowOf(item, at + 1)) } },
    },
    filter_mode: inBlueprint('filter_mode'),
    override_stack_size: inBlueprint('override_stack_size'),
    front_end_supply: beside('front_end_supply'),
    slot_limit: {
        read: record => { const key = inventoryKeyOf(record); return key === null ? record.bar : record[key]?.bar; },
        write: (value, record) => inventoryKeyOf(record) === null ? { values: { bar: value } } : withInventory(record, { bar: value }),
    },
    slot_filters: {
        read: record => {
            const key = inventoryKeyOf(record);
            if (key === null) return undefined;
            const filters = record[key]?.filters;
            if (filters === undefined) return undefined;
            return filters.flatMap(row => {
                const standing = slotFilterRowStanding({ item: row.name, quality: row.quality, comparator: row.comparator });
                if (standing.kind === 'ignored') return [];
                const item = standing.kind === 'blocks' ? decodedItemRef(row.name) : standing.item;
                return item === undefined ? [] : [{ slot: row.index ?? 0, item }];
            });
        },
        write: (_value, record) => withInventory(record, { filters: undefined }),
    },
    infinity: {
        read: ({ infinity_settings: held }) => held === undefined ? undefined
            : { stock: (held.filters ?? []).flatMap(row => itemOf(row).map(item => ({ item, count: row.count ?? 0 }))), remove_unfiltered_items: held.remove_unfiltered_items === true },
        write: () => ({ values: { infinity_settings: undefined } }),
    },
    requests: {
        read: ({ request_filters }) => request_filters === undefined ? undefined
            : (request_filters.sections ?? []).flatMap(section =>
                (section.filters ?? []).flatMap(row => {
                    const standing = requestRowStanding({ item: row.name, type: row.type, quality: row.quality, comparator: row.comparator, count: row.count }, section);
                    if (standing.kind === 'counts') return [standing.item];
                    if (standing.kind === 'blocks' && standing.reason === 'quality') {
                        const decoded = decodedItemRef(standing.item, standing.quality);
                        return decoded === undefined ? [] : [decoded];
                    }
                    return [];
                }),
            ),
        write: () => ({ values: { request_filters: undefined } }),
    },
    contents: {
        read: record => {
            const raw = beside('contents').read(record);
            if (raw === undefined) return undefined;
            return raw.flatMap(entry => {
                const item = decodedItemRef((entry as { item?: { name?: string; quality?: string } }).item?.name, (entry as { item?: { name?: string; quality?: string } }).item?.quality);
                return item === undefined ? [] : [{ ...entry, item }];
            }) as StatedOfEntity['contents'];
        },
        write: beside('contents').write,
    },
    remove_cargo: beside('remove_cargo'),
    recipe_quality: {
        read: ({ recipe_quality }) => recipe_quality !== undefined && isItemQuality(recipe_quality) ? recipe_quality : undefined,
        write: value => ({ values: { recipe_quality: qualityOf(value) } }),
    },
    use_transitional_requests: {
        read: ({ use_transitional_requests }) => use_transitional_requests === true ? true : undefined,
        write: value => ({ values: { use_transitional_requests: value === true ? true : undefined } }),
    },
    output_end: beside('output_end'),
    belt_type: {
        read: record => record.type,
        write: value => ({ values: { type: value } }),
    },
};

/** What is stated of an entity of this kind, with no key for what is not */
export function statedOf<Kind extends SettingsKind>(kind: Kind, record: StatedRecord): StatedOf<Kind> {
    return Object.fromEntries((FIELDS[kind] as readonly Field[]).flatMap(name => {
        const value = RULES[name].read(record);
        return value === undefined ? [] : [[name, value]];
    })) as StatedOf<Kind>;
}

/** The change of one entity, each field on top of those before it */
function changeOf({ prototype, quality, ...fields }: StatedPatch, given: StatedRecord, sets_quality: boolean): Change {
    let record = given;
    const change: Change = { values: { ...(prototype !== undefined && { name: prototype }), ...(sets_quality && { quality: qualityOf(quality) }) } };
    for (const [name, value] of Object.entries(fields)) {
        const { values, additions, modules } = (RULES[name as Field] as FieldRule<Field>).write(value as never, record);
        if (values !== undefined) {
            record = { ...record, ...values } as StatedRecord;
            change.values = { ...change.values, ...values };
        }
        if (additions !== undefined) change.additions = { ...change.additions, ...additions };
        if (modules !== undefined) change.modules = modules;
    }
    return change;
}

/**
 * States values of entities, or takes them back, in one step. It is refused as a whole, with the reason of the engine, where
 * one of the entities cannot have one of the values.
 */
export function stateEdit(entity_numbers: readonly number[], patch: StatedPatch): LayoutEdit {
    return (build, data, placed) => {
        const by_number = new Map(recordsIn(build).map(record => [record.entity_number, record]));
        const groups = new Map<string, { numbers: number[]; change: Change }>();
        for (const number of entity_numbers) {
            // one that is gone is for the edit to refuse
            const record = by_number.get(number) ?? { entity_number: number, prototype: '', position: { x: 0, y: 0 } };
            const change = changeOf(patch, record, 'quality' in patch);
            // the text of a change leaves out what is `undefined`, which is the same for all of them but for where it is kept
            const key = JSON.stringify(change, (_, value: unknown) => value === undefined ? null : value);
            const group = groups.get(key) ?? { numbers: [], change };
            groups.set(key, group);
            group.numbers.push(number);
        }
        const edits = [...groups.values()].flatMap(({ numbers, change: { values = {}, additions, modules } }) => {
            const clear_recipe_first = values.name !== undefined && 'recipe' in values && values.recipe === undefined;
            const after_clear = Object.fromEntries(Object.entries(values).filter(([key]) => key !== 'recipe' && key !== 'recipe_quality'));
            const value_edits = clear_recipe_first
                ? [
                    setValues(numbers, { recipe: undefined, ...('recipe_quality' in values && { recipe_quality: undefined }) }),
                    ...(Object.keys(after_clear).length > 0 ? [setValues(numbers, after_clear)] : []),
                ]
                : Object.keys(values).length > 0 ? [setValues(numbers, values)] : [];
            return [
                ...value_edits,
                ...(additions === undefined ? [] : [setEntityAdditions(numbers, additions)]),
                ...(modules === undefined ? [] : [setModules(numbers, modules)]),
            ];
        });
        return (edits.length === 1 ? edits[0] : editInOneStep(edits))(build, data, placed);
    };
}

/**
 * States the recipe of a machine in its blueprint, and in the same step the item of a setpoint that has none yet: `makes` is
 * what the recipe gives. It is refused where a circuit sets the recipe, and `circuitRecipeAnswerEdit` states the choice for that one.
 */
export function recipeEdit(entity_number: number, recipe: RecipeRef | null, makes: ItemRef | null): LayoutEdit {
    const set = setValues([entity_number], { recipe: recipe?.name, recipe_quality: qualityOf(recipe?.quality) });
    return (build, data, placed) => {
        const outcome = set(build, data, placed);
        if (outcome.kind !== 'edited' || outcome.build.setpoint.item !== null || makes === null) return outcome;
        return { ...outcome, build: { ...outcome.build, setpoint: { ...outcome.build.setpoint, item: makes } } };
    };
}

/**
 * States the recipe chosen for a circuit-set machine. When it is the last unanswered recipe in a build with a dual-recipe
 * machine and every machine in the build makes the same single product, also fills an empty setpoint item in the same step.
 */
export function circuitRecipeAnswerEdit({
    entity_number,
    recipe,
    has_dual_recipe,
    entities,
    missing_circuit_recipes,
    getRecipeInfo,
}: {
    entity_number: number;
    recipe: RecipeRef | null;
    has_dual_recipe: boolean;
    entities: readonly (
        | { kind: 'machine'; entity_number: number; row: { recipe: RecipeRef | null } | null; stated: { recipe?: RecipeRef } }
        | { kind: Exclude<SettingsKind, 'machine'>; entity_number: number }
    )[];
    missing_circuit_recipes: readonly number[];
    getRecipeInfo: (recipe: RecipeRef) => { output?: { kind: 'output'; item: ItemRef } | { kind: string } } | null | undefined;
}): LayoutEdit {
    const set = stateEdit([entity_number], { recipe: recipe ?? undefined });
    if (recipe === null || !has_dual_recipe) return set;
    if (missing_circuit_recipes.some(number => number !== entity_number)) return set;
    const output = getRecipeInfo(recipe)?.output;
    if (output?.kind !== 'output' || !('item' in output)) return set;
    const target = output.item;
    for (const entity of entities) {
        if (entity.kind !== 'machine' || entity.entity_number === entity_number) continue;
        const other_recipe = entity.row?.recipe ?? entity.stated.recipe ?? null;
        if (other_recipe === null) return set;
        const other_output = getRecipeInfo(other_recipe)?.output;
        if (other_output?.kind !== 'output' || !('item' in other_output) || !sameItem(other_output.item, target)) return set;
    }
    return (build, data, placed) => {
        const outcome = set(build, data, placed);
        if (outcome.kind !== 'edited' || outcome.build.setpoint.item !== null) return outcome;
        return { ...outcome, build: { ...outcome.build, setpoint: { ...outcome.build.setpoint, item: target } } };
    };
}
