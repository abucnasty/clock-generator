import { editInOneStep, setEntityAdditions, setModules, setValues, type EntityAdditionPatch, type EntityValues, type ItemQuality, type ItemRef, type LayoutEdit, type RecipeRef } from 'clock-generator/light';
import type { EnableControlOverrideConfig, EntityAddition, LayoutBuild } from 'clock-generator/browser';
import { modulesOf } from '@/utils/layoutEntityDetails';
import type { PlacedEntity } from '@/utils/layoutEntityScene';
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
    front_end_supply: NonNullable<EntityAddition['front_end_supply']>;
    /** The number of slots that are open */
    slot_limit: number;
    /** Of a car, a tank or a wagon; a slot counts from 1 */
    slot_filters: readonly { slot: number; item: ItemRef }[];
    /** What an infinity chest keeps */
    infinity: { stock: readonly Stock[]; remove_unfiltered_items: boolean };
    /** The items that a logistic chest asks for, in all its sections */
    requests: readonly ItemRef[];
    /** What it holds at the start */
    contents: NonNullable<EntityAddition['contents']>;
    /** Whether the cargo of a silo is taken out all the time */
    remove_cargo: boolean;
    /** Of an underground entrance with no exit */
    output_end: NonNullable<EntityAddition['output_end']>;
}
type Field = keyof EveryStatement;

/** What can be stated of each kind. A chest here is also a vehicle or a rocket silo, and has only what that one has. */
const FIELDS = {
    machine: ['recipe', 'fuel', 'modules', 'crafting_speed', 'productivity', 'energy_consumption_bonus'],
    drill: ['ore', 'modules', 'speed_bonus', 'productivity', 'enable_control'],
    inserter: ['filters', 'filter_mode', 'override_stack_size', 'front_end_supply', 'enable_control'],
    chest: ['slot_limit', 'slot_filters', 'infinity', 'requests', 'contents', 'remove_cargo', 'modules', 'crafting_speed', 'productivity'],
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

type ItemRow = { index?: number; name?: string; quality?: string; count?: number; [key: string]: unknown };
type Inventory = { bar?: number; filters?: readonly ItemRow[]; [key: string]: unknown };
/** An entity as the game writes it into a blueprint */
export interface BlueprintEntity extends PlacedEntity {
    quality?: string;
    recipe?: string;
    recipe_quality?: string;
    override_stack_size?: number;
    use_filters?: boolean;
    filters?: readonly ItemRow[];
    filter_mode?: 'whitelist' | 'blacklist';
    bar?: number;
    inventory?: Inventory;
    trunk_inventory?: Inventory;
    infinity_settings?: { filters?: readonly ItemRow[]; remove_unfiltered_items?: boolean; [key: string]: unknown };
    request_filters?: { sections?: readonly { filters?: readonly ItemRow[] }[] };
}

/** All that a build holds of one entity */
export interface Holding { raw: BlueprintEntity; addition: EntityAddition | undefined; circuit_set: readonly string[] | undefined }

export const entitiesIn = (build: LayoutBuild): readonly BlueprintEntity[] => (build.blueprint.entities ?? []) as unknown as BlueprintEntity[];
export const holdingOf = ({ additions, circuit_set }: LayoutBuild, raw: BlueprintEntity): Holding =>
    ({ raw, addition: additions?.entities?.[raw.entity_number], circuit_set: circuit_set?.[raw.entity_number] });

/** Enough for any hand; the clock takes a requester chest as always filled */
const REQUEST_COUNT = 100;

const itemOf = ({ name, quality = 'normal' }: ItemRow): ItemRef[] => typeof name === 'string' ? [{ name, quality: quality as ItemQuality }] : [];
/** As the game writes a quality: it leaves the normal one out */
const qualityOf = (quality: ItemQuality | undefined) => quality === 'normal' ? undefined : quality;
const rowOf = ({ name, quality }: ItemRef, index: number): ItemRow => ({ index, name, quality, comparator: '=' });

interface Change { values?: EntityValues; additions?: EntityAdditionPatch; modules?: EveryStatement['modules'] }
type FieldRule<Name extends Field> = {
    read: (holding: Holding) => EveryStatement[Name] | undefined;
    write: (value: EveryStatement[Name] | undefined, holding: Holding) => Change;
};

const inAdditions = <Name extends Field & keyof EntityAddition>(name: Name) => ({
    read: ({ addition }: Holding) => addition?.[name],
    write: (value: unknown): Change => ({ additions: { [name]: value } }),
});
const inBlueprint = <Name extends 'filter_mode' | 'override_stack_size'>(name: Name) => ({
    read: ({ raw }: Holding) => raw[name],
    write: (value: unknown): Change => ({ values: { [name]: value } }),
});

/** The inventory of a vehicle by its key; null for what is none */
const inventoryKeyOf = ({ name }: BlueprintEntity): 'inventory' | 'trunk_inventory' | null =>
    entityKindOf(name) !== 'vehicle' ? null : name === 'cargo-wagon' ? 'inventory' : 'trunk_inventory';
function withInventory({ raw }: Holding, part: Partial<Inventory>): Change {
    const key = inventoryKeyOf(raw) ?? 'inventory';
    const held = Object.fromEntries(Object.entries({ ...raw[key], ...part }).filter(([, value]) => value !== undefined));
    return { values: { [key]: Object.keys(held).length === 0 ? undefined : held } };
}

const RULES: { readonly [Name in Field]: FieldRule<Name> } = {
    recipe: {
        read: ({ raw, addition }) => raw.recipe === undefined ? addition?.recipe : { name: raw.recipe, quality: (raw.recipe_quality ?? 'normal') as ItemQuality },
        // beside a recipe of the blueprint a circuit's cannot be chosen: the edit of the blueprint says so
        write: (value, { raw, circuit_set }) => circuit_set?.includes('recipe') === true && raw.recipe === undefined ? { additions: { recipe: value } }
            : { values: { recipe: value?.name, recipe_quality: qualityOf(value?.quality) } },
    },
    fuel: inAdditions('fuel'),
    modules: {
        read: ({ raw }) => modulesOf(raw),
        write: (value = []) => ({ modules: value }),
    },
    crafting_speed: inAdditions('crafting_speed'),
    productivity: inAdditions('productivity'),
    energy_consumption_bonus: inAdditions('energy_consumption_bonus'),
    speed_bonus: inAdditions('speed_bonus'),
    enable_control: inAdditions('enable_control'),
    ore: inAdditions('ore'),
    filters: {
        read: ({ raw, addition }) => {
            const held = raw.use_filters === true ? (raw.filters ?? []).flatMap(itemOf) : [];
            return addition?.filters ?? (held.length === 0 ? undefined : held);
        },
        write: (value, { circuit_set }) => circuit_set?.includes('filters') === true ? { additions: { filters: value && [...value] } }
            : { values: value === undefined || value.length === 0 ? { use_filters: undefined, filters: undefined } : { use_filters: true, filters: value.map((item, at) => rowOf(item, at + 1)) } },
    },
    filter_mode: inBlueprint('filter_mode'),
    override_stack_size: inBlueprint('override_stack_size'),
    front_end_supply: inAdditions('front_end_supply'),
    slot_limit: {
        read: ({ raw }) => { const key = inventoryKeyOf(raw); return key === null ? raw.bar : raw[key]?.bar; },
        write: (value, holding) => inventoryKeyOf(holding.raw) === null ? { values: { bar: value } } : withInventory(holding, { bar: value }),
    },
    slot_filters: {
        read: ({ raw }) => { const key = inventoryKeyOf(raw); return key === null ? undefined : raw[key]?.filters?.flatMap(row => itemOf(row).map(item => ({ slot: row.index ?? 0, item }))); },
        write: (value, holding) => withInventory(holding, { filters: value?.map(({ slot, item }) => rowOf(item, slot)) }),
    },
    infinity: {
        read: ({ raw: { infinity_settings: held } }) => held === undefined ? undefined
            : { stock: (held.filters ?? []).flatMap(row => itemOf(row).map(item => ({ item, count: row.count ?? 0 }))), remove_unfiltered_items: held.remove_unfiltered_items === true },
        write: (value, { raw: { infinity_settings: held } }) => ({ values: { infinity_settings: value && {
            ...held, remove_unfiltered_items: value.remove_unfiltered_items,
            // how the chest keeps the number of an item is no part of the contract, and stays as it was
            filters: value.stock.map(({ item, count }, at) => ({ mode: 'at-least', ...held?.filters?.find(row => row.name === item.name && (row.quality ?? 'normal') === item.quality), index: at + 1, name: item.name, quality: item.quality, count })),
        } } }),
    },
    requests: {
        read: ({ raw }) => raw.request_filters === undefined ? undefined : (raw.request_filters.sections ?? []).flatMap(({ filters }) => filters ?? []).flatMap(itemOf),
        write: value => ({ values: { request_filters: value && { sections: [{ index: 1, filters: value.map((item, at) => ({ ...rowOf(item, at + 1), count: REQUEST_COUNT })) }] } } }),
    },
    contents: inAdditions('contents'),
    remove_cargo: inAdditions('remove_cargo'),
    output_end: inAdditions('output_end'),
};

/** What is stated of an entity of this kind, with no key for what is not */
export function statedOf<Kind extends SettingsKind>(kind: Kind, holding: Holding): StatedOf<Kind> {
    return Object.fromEntries((FIELDS[kind] as readonly Field[]).flatMap(name => {
        const value = RULES[name].read(holding);
        return value === undefined ? [] : [[name, value]];
    })) as StatedOf<Kind>;
}

/** The change of one entity, each field on top of those before it */
function changeOf({ prototype, quality, ...fields }: StatedPatch, given: Holding, sets_quality: boolean): Change {
    let holding = given;
    const change: Change = { values: { ...(prototype !== undefined && { name: prototype }), ...(sets_quality && { quality: qualityOf(quality) }) } };
    for (const [name, value] of Object.entries(fields)) {
        const { values, additions, modules } = (RULES[name as Field] as FieldRule<Field>).write(value as never, holding);
        if (values !== undefined) {
            holding = { ...holding, raw: { ...holding.raw, ...values } as BlueprintEntity };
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
        const by_number = new Map(entitiesIn(build).map(raw => [raw.entity_number, raw]));
        const groups = new Map<string, { numbers: number[]; change: Change }>();
        for (const number of entity_numbers) {
            // one that is gone is for the edit to refuse
            const raw = by_number.get(number) ?? { entity_number: number, name: '', position: { x: 0, y: 0 } };
            const change = changeOf(patch, holdingOf(build, raw), 'quality' in patch);
            // the text of a change leaves out what is `undefined`, which is the same for all of them but for where it is kept
            const key = JSON.stringify(change, (_, value: unknown) => value === undefined ? null : value);
            const group = groups.get(key) ?? { numbers: [], change };
            groups.set(key, group);
            group.numbers.push(number);
        }
        const edits = [...groups.values()].flatMap(({ numbers, change: { values = {}, additions, modules } }) => [
            ...(Object.keys(values).length > 0 ? [setValues(numbers, values)] : []),
            ...(additions === undefined ? [] : [setEntityAdditions(numbers, additions)]),
            ...(modules === undefined ? [] : [setModules(numbers, modules)]),
        ]);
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
