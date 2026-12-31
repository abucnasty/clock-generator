import { BLOCKED_SLOT_MARKERS, editInOneStep, setEntityAdditions, setModules, setValues, STATED_PLACES, type EntityAdditionPatch, type EntityValues, type ItemQuality, type ItemRef, type LayoutEdit, type RecipeRef, type StatedOfEntity } from 'clock-generator/light';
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
}
type Field = keyof EveryStatement;

/** What can be stated of each kind. A chest here is also a vehicle or a rocket silo, and has only what that one has. */
const FIELDS = {
    machine: ['recipe', 'fuel', 'modules', 'crafting_speed', 'productivity', 'energy_consumption_bonus'],
    drill: ['ore', 'modules', 'speed_bonus', 'productivity', 'enable_control'],
    inserter: ['filters', 'filter_mode', 'override_stack_size', 'front_end_supply', 'enable_control'],
    chest: ['slot_limit', 'slot_filters', 'infinity', 'requests', 'contents', 'remove_cargo', 'recipe_quality', 'use_transitional_requests', 'modules', 'crafting_speed', 'productivity'],
    belt: ['output_end'],
    beacon: ['modules'],
    other: [],
} as const satisfies Record<SettingsKind, readonly Field[]>;

export type StatedOf<Kind extends SettingsKind> = { readonly [Name in typeof FIELDS[Kind][number]]?: EveryStatement[Name] };

/** A change of what is stated: `undefined` takes a statement back, and every other value states it */
export type StatedPatch = { readonly [Name in Field]?: EveryStatement[Name] | undefined } & {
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
}

export const recordsIn = (build: LayoutBuild): readonly StatedRecord[] => build.entities;

/** Enough for any hand; the clock takes a requester chest as always filled */
const REQUEST_COUNT = 100;

const itemOf = ({ name, quality = 'normal' }: ItemRow): ItemRef[] => typeof name === 'string' ? [{ name, quality: quality as ItemQuality }] : [];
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
const inBlueprint = <Name extends 'filter_mode' | 'override_stack_size'>(name: Name) => ({
    read: (record: StatedRecord) => record[name],
    write: (value: unknown): Change => ({ values: { [name]: value } }),
});

/** Whether a logistic request section is active and counts for supply (mirrors `requestsOf` in the engine). */
const isActiveRequestSection = (section: RequestSection): boolean =>
    section.active !== false && (section.multiplier ?? 1) > 0;

/** Whether a single request row counts as an active item request (mirrors `requestsOf` in the engine). */
const isCountedRequestRow = (row: ItemRow): boolean =>
    typeof row.name === 'string' && (row.count ?? 0) > 0 && (row.type ?? 'item') === 'item' && (row.comparator ?? '=') === '=';

/** Whether a vehicle inventory filter row counts as an equality filter or slot block (mirrors `assemble-build.ts`). */
const isCountedSlotFilter = (row: ItemRow): boolean =>
    typeof row.name === 'string' && ((BLOCKED_SLOT_MARKERS as readonly string[]).includes(row.name) || (row.comparator ?? '=') === '=');

/** True when a record holds inactive sections or zero-count/non-equality request rows that are preserved untouched. */
export function hasIgnoredRequests(record: StatedRecord): boolean {
    const sections = record.request_filters?.sections ?? [];
    return sections.some(section =>
        !isActiveRequestSection(section) || (section.filters ?? []).some(row => !isCountedRequestRow(row)),
    );
}

/** Updates only active counted request rows while keeping inactive sections, zero-count rows, and untouched metadata intact. */
function writeRequestFilters(value: readonly ItemRef[] | undefined, record: StatedRecord): Change {
    if (value === undefined) return { values: { request_filters: undefined } };
    const prev_sections = record.request_filters?.sections ?? [];
    let cursor = 0;
    let first_active_at = -1;
    const next_sections: RequestSection[] = prev_sections.map((section, section_index) => {
        if (!isActiveRequestSection(section)) return section;
        if (first_active_at === -1) first_active_at = section_index;
        const next_filters: ItemRow[] = [];
        for (const row of section.filters ?? []) {
            if (!isCountedRequestRow(row)) {
                next_filters.push(row);
                continue;
            }
            if (cursor >= value.length) continue;
            const target = value[cursor++];
            const same = row.name === target.name && (row.quality ?? 'normal') === target.quality;
            next_filters.push(same ? row : { ...row, name: target.name, quality: target.quality, comparator: '=' });
        }
        return { ...section, filters: next_filters };
    });
    const remaining = value.slice(cursor);
    if (remaining.length > 0) {
        if (first_active_at >= 0) {
            const target_section = next_sections[first_active_at];
            const existing = target_section.filters ?? [];
            let next_index = existing.reduce((max, row) => Math.max(max, row.index ?? 0), 0) + 1;
            const appended = remaining.map(item => ({ ...rowOf(item, next_index++), count: REQUEST_COUNT }));
            next_sections[first_active_at] = { ...target_section, filters: [...existing, ...appended] };
        } else {
            const next_section_index = next_sections.reduce((max, section) => Math.max(max, section.index ?? 0), 0) + 1;
            next_sections.push({
                index: next_section_index,
                filters: remaining.map((item, at) => ({ ...rowOf(item, at + 1), count: REQUEST_COUNT })),
            });
        }
    }
    const sections = next_sections.length === 0 ? [{ index: 1, filters: [] }] : next_sections;
    return { values: { request_filters: { ...record.request_filters, sections } } };
}

/** Updates counted vehicle slot filters while preserving untouched non-equality blueprint filters. */
function writeSlotFilters(value: readonly { slot: number; item: ItemRef }[] | undefined, record: StatedRecord): Change {
    if (value === undefined) return withInventory(record, { filters: undefined });
    const key = inventoryKeyOf(record) ?? 'inventory';
    const existing = record[key]?.filters ?? [];
    const replaced_slots = new Set(value.map(({ slot }) => slot));
    const preserved_ignored = existing.filter(row => !isCountedSlotFilter(row) && !replaced_slots.has(row.index ?? 0));
    const existing_counted = new Map(existing.filter(isCountedSlotFilter).map(row => [row.index ?? 0, row]));
    const next_counted = value.map(({ slot, item }) => {
        const prev = existing_counted.get(slot);
        return prev !== undefined && prev.name === item.name && (prev.quality ?? 'normal') === item.quality ? prev : rowOf(item, slot);
    });
    return withInventory(record, { filters: [...preserved_ignored, ...next_counted] });
}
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
        read: record => record.recipe === undefined ? beside('recipe').read(record) : { name: record.recipe, quality: (record.recipe_quality ?? 'normal') as ItemQuality },
        // beside a recipe of the blueprint a circuit's cannot be chosen: the edit of the blueprint says so
        write: (value, { recipe, circuit_set }) => circuit_set?.recipe !== undefined && (recipe === undefined || value === undefined) ? { additions: { recipe: value } }
            : { values: { recipe: value?.name, recipe_quality: qualityOf(value?.quality) } },
    },
    fuel: beside('fuel'),
    modules: {
        read: modulesOf,
        write: (value = []) => ({ modules: value }),
    },
    crafting_speed: beside('crafting_speed'),
    productivity: beside('productivity'),
    energy_consumption_bonus: beside('energy_consumption_bonus'),
    speed_bonus: beside('speed_bonus'),
    enable_control: beside('enable_control'),
    ore: beside('ore'),
    filters: {
        read: ({ use_filters, filters = [], circuit_set }) => {
            const held = use_filters === true ? filters.flatMap(itemOf) : [];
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
            return filters.filter(isCountedSlotFilter).flatMap(row => itemOf(row).map(item => ({ slot: row.index ?? 0, item })));
        },
        write: writeSlotFilters,
    },
    infinity: {
        read: ({ infinity_settings: held }) => held === undefined ? undefined
            : { stock: (held.filters ?? []).flatMap(row => itemOf(row).map(item => ({ item, count: row.count ?? 0 }))), remove_unfiltered_items: held.remove_unfiltered_items === true },
        write: (value, { infinity_settings: held }) => ({ values: { infinity_settings: value && {
            ...held, remove_unfiltered_items: value.remove_unfiltered_items,
            // how the chest keeps the number of an item is no part of the contract, and stays as it was
            filters: value.stock.map(({ item, count }, at) => ({ mode: 'at-least', ...held?.filters?.find(row => row.name === item.name && (row.quality ?? 'normal') === item.quality), index: at + 1, name: item.name, quality: item.quality, count })),
        } } }),
    },
    requests: {
        read: ({ request_filters }) => request_filters === undefined ? undefined
            : (request_filters.sections ?? []).filter(isActiveRequestSection).flatMap(({ filters }) => (filters ?? []).filter(isCountedRequestRow)).flatMap(itemOf),
        write: writeRequestFilters,
    },
    contents: beside('contents'),
    remove_cargo: beside('remove_cargo'),
    recipe_quality: {
        read: ({ recipe_quality }) => recipe_quality as ItemQuality | undefined,
        write: value => ({ values: { recipe_quality: qualityOf(value) } }),
    },
    use_transitional_requests: {
        read: ({ use_transitional_requests }) => use_transitional_requests === true ? true : undefined,
        write: value => ({ values: { use_transitional_requests: value === true ? true : undefined } }),
    },
    output_end: beside('output_end'),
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
 * what the recipe gives. It is refused where a circuit sets the recipe, and `stateEdit` states the choice for that one.
 */
export function recipeEdit(entity_number: number, recipe: RecipeRef | null, makes: ItemRef | null): LayoutEdit {
    const set = setValues([entity_number], { recipe: recipe?.name, recipe_quality: qualityOf(recipe?.quality) });
    return (build, data, placed) => {
        const outcome = set(build, data, placed);
        if (outcome.kind !== 'edited' || outcome.build.setpoint.item !== null || makes === null) return outcome;
        return { ...outcome, build: { ...outcome.build, setpoint: { ...outcome.build.setpoint, item: makes } } };
    };
}
