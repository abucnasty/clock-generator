import { decodedItemRef, inserterFilterRowStanding, isItemRef, type ItemRef } from 'clock-generator/light';
import type { BeltTargetRate, LayoutBuild, LayoutBuildRead } from 'clock-generator/browser';
import type { CraftingMachineData } from '../worker/types';
import type { EntityDetails, EntitySceneInput, PlacedEntity } from './layoutEntityScene';
import type { BeltSceneRate, RoutePiece, SceneBox, SceneLine } from './layoutRouteScene';
import { entityKindOf, moduleSlotsOf } from './layoutSizes';
import { burnsFuel } from './machinePrototype';

interface NamedItem { name?: string; quality?: string }
interface FilterRow extends NamedItem { index?: number; comparator?: string }
/** The record of an entity: what the picture shows of it. A part that a mod wrote otherwise is not here */
export interface PicturedRecord extends Omit<PlacedEntity, 'name'> {
    prototype: string;
    /** The number it is called by */
    number?: number;
    quality?: string;
    recipe?: string;
    recipe_quality?: string;
    /** By slot, null for an empty one, up to the last module */
    modules?: readonly (NamedItem | null)[];
    use_filters?: boolean;
    filters?: readonly FilterRow[];
    filter_mode?: 'whitelist' | 'blacklist';
    /** Of a chest, or of a pipe, which has the name of a fluid */
    infinity_settings?: { filters?: readonly NamedItem[]; name?: string };
    override_stack_size?: number;
    /** What the user set in place of a calculated value */
    overrides?: { crafting_speed?: number; productivity?: number; [name: string]: unknown };
    /** What a circuit sets; the recipe and the filters are null until the user says what to calculate with */
    circuit_set?: { recipe?: ItemRef | null; filters?: readonly ItemRef[] | null; [name: string]: unknown };
}

const placed = new WeakMap<PicturedRecord, PlacedEntity>();
/** The entity as the picture places it: the same object for the same record */
export function placedOf(record: PicturedRecord): PlacedEntity {
    const known = placed.get(record) ?? { ...record, name: record.prototype };
    placed.set(record, known);
    return known;
}

const itemOf = ({ name, quality }: NamedItem): ItemRef[] => {
    const decoded = decodedItemRef(name, quality);
    return decoded === undefined ? [] : [decoded];
};
const listOf = <T>(value: readonly T[] | undefined): readonly T[] => Array.isArray(value) ? value : [];

/** The module slots of an entity in their order; none where it has no slot */
export function modulesOf({ prototype, modules = [] }: Pick<PicturedRecord, 'prototype' | 'modules'>): SceneBox['modules'] {
    const slots = moduleSlotsOf(prototype);
    return slots === 0 ? undefined : Array.from({ length: slots }, (_, slot) => itemOf(modules[slot] ?? {})[0] ?? null);
}

/** What a record says of its entity, before anything is read of the build. The filters that are chosen for a circuit stand in place of its own items: whether they are let through or kept out stays the blueprint's */
function ownDetailsOf(entity: PicturedRecord): EntityDetails {
    const { prototype, quality, recipe, recipe_quality, use_filters, filter_mode, override_stack_size } = entity;
    const kind = entityKindOf(prototype);
    if (kind === 'inserter') {
        const rows = use_filters === true
            ? [...listOf(entity.filters)].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).map(row => inserterFilterRowStanding({ item: row.name, quality: row.quality, comparator: row.comparator }))
            : [];
        const set = entity.circuit_set?.filters;
        const items = set ?? rows.flatMap(row => row.kind === 'counts' ? [row.item] : []);
        const not_known = set === null || (set === undefined && rows.some(row => row.kind === 'blocks'));
        return { ...((items.length > 0 || not_known) && { filters: { items, ...(filter_mode === 'blacklist' && { excludes: true }), ...(not_known && { not_known }) } }), ...(override_stack_size !== undefined && { hand: override_stack_size }) };
    }
    const [held] = kind === 'chest' ? listOf(entity.infinity_settings?.filters).flatMap(itemOf) : [];
    const modules = modulesOf(entity);
    const circuit_recipe = entity.circuit_set?.recipe;
    const corner = circuit_recipe !== undefined
        ? (circuit_recipe === null ? undefined : { ...circuit_recipe, recipe: true })
        : typeof recipe === 'string'
            ? { name: recipe, recipe: true, ...(recipe_quality !== undefined && { quality: recipe_quality }) }
            : held !== undefined ? { ...held, recipe: false } : undefined;
    return {
        ...(quality !== undefined && { quality }), ...(modules !== undefined && { modules }),
        ...(corner !== undefined && { corner }),
    };
}

/** Beside the speed and the productivity, what the user sets over a value that is calculated; a recipe or an ore answers a question */
const OTHER_OVERRIDES = ['energy_consumption_bonus', 'speed_bonus', 'enable_control'] as const;

interface BuildPictureInput {
    build: LayoutBuild;
    /** The last read of it: null before the first, and an older one while an edit is being read */
    read: LayoutBuildRead | null;
    /** The build that `read` is of, where that can be an older one than `build` */
    read_build?: LayoutBuild;
    /** Items per second of the product of each machine, by entity number */
    rates?: ReadonlyMap<number, NonNullable<SceneBox['rate']>>;
    /** At-target belt lane rates by `config.belts` ID; `null` or `undefined` while off, reading, or unsettled */
    belt_rates?: ReadonlyMap<number, BeltTargetRate> | null;
    /** Machine prototypes so unused burner-only overrides on electric machines are not marked as active */
    crafting_machines?: CraftingMachineData;
}

/** The belts of the last read without the pieces whose type changed since. A line that lost its first piece goes by the first of those left. */
function unchangedBeltsOf(pieces: ReadonlyMap<number, RoutePiece>, lines: readonly SceneLine[], changed: ReadonlySet<number>): Pick<Required<EntitySceneInput>, 'lines'> & { pieces: Map<number, RoutePiece> } {
    const left = [...pieces.values()].filter(({ entity_number }) => !changed.has(entity_number));
    const first_of = new Map<number, number>();
    for (const { line, entity_number } of left) if (changed.has(line) && !first_of.has(line)) first_of.set(line, entity_number);
    const firstOf = (line: number) => first_of.get(line) ?? line;
    return {
        pieces: new Map(left.map(piece => [piece.entity_number, { ...piece, line: firstOf(piece.line) }])),
        lines: lines.map(line => ({ ...line, first: firstOf(line.first) })).filter(({ first }) => !changed.has(first)),
    };
}

/**
 * What `entitySceneOf` draws of a layout build: which entities there are, where, their types, quality, modules and marks as
 * they are now, so that an edit shows at once, and all else as in the last read: numbers, recipes, filters, speeds, the
 * reach of the beacons, the belts and what can be on their lanes. An entity whose type changed since that read shows only
 * what its own record says.
 */
export function entitySceneInputOf({ build, read, read_build = build, rates, belt_rates, crafting_machines }: BuildPictureInput): Required<EntitySceneInput> {
    const records: readonly PicturedRecord[] = build.entities;
    const entities = records.map(placedOf);
    const read_records = new Map((read_build.entities as readonly PicturedRecord[]).map(record => [record.entity_number, record]));
    const changed = new Set<number>();
    const details = new Map(records.map((record): [number, EntityDetails] => {
        const own = ownDetailsOf(record);
        const before = read_records.get(record.entity_number);
        if (read === null || before === undefined || before === record) return [record.entity_number, own];
        if (before.prototype !== record.prototype) {
            changed.add(record.entity_number);
            return [record.entity_number, own];
        }
        const { quality: _quality, modules: _modules, ...of_read } = ownDetailsOf(before);
        void [_quality, _modules];
        return [record.entity_number, { ...of_read, ...(own.quality !== undefined && { quality: own.quality }), ...(own.modules !== undefined && { modules: own.modules }) }];
    }));
    const add = (entity_number: number, more: EntityDetails) => {
        const known = details.get(entity_number);
        if (known !== undefined && !changed.has(entity_number)) details.set(entity_number, { ...known, ...more });
    };
    for (const [entity_number, rate] of rates ?? []) add(entity_number, { rate });
    if (read === null) for (const { entity_number, number } of records) if (number !== undefined) add(entity_number, { number });
    for (const table of Object.values(read?.numbers ?? {})) for (const [entity_number, number] of Object.entries(table)) add(Number(entity_number), { number });
    if (read === null) return { entities, details, pieces: new Map(), lines: [] };

    const rowsById = <Row extends { id?: number }>(rows: readonly Row[]) => new Map(rows.map(row => [row.id, row]));
    const machines = rowsById(read.build.machines), drills = rowsById(read.build.drills), inserters = rowsById(read.build.inserters), belts = rowsById(read.build.belts);
    for (const { entity_number, row } of read.build.entities) {
        if (row?.list === 'machines') {
            const machine = machines.get(row.id);
            const made = machine?.recipe;
            if (machine !== undefined) add(entity_number, { speed: machine.crafting_speed, productivity: machine.productivity, ...(made && { corner: { ...(isItemRef(made) ? made : { name: String(made) }), recipe: true } }) });
        } else if (row?.list === 'drills') {
            const drill = drills.get(row.id);
            const ore = drill?.mined_item_name;
            if (drill !== undefined) add(entity_number, { productivity: drill.productivity, ...(ore && { corner: { ...ore, recipe: false } }) });
        } else if (row?.list === 'inserters') {
            const hand = inserters.get(row.id)?.stack_size;
            if (hand !== undefined) add(entity_number, { hand });
        }
    }
    for (const { entity_number, prototype, overrides: { crafting_speed: speed, productivity, ...others } = {} } of records) {
        const has_other = OTHER_OVERRIDES.some(field => others[field] !== undefined && (field !== 'energy_consumption_bonus'
            || crafting_machines === undefined || crafting_machines.machines.length === 0 || burnsFuel({ prototype }, crafting_machines)));
        const overridden = [...(speed === undefined ? [] : ['speed' as const]), ...(productivity === undefined ? [] : ['productivity' as const]), ...(has_other ? ['other' as const] : [])];
        if (overridden.length > 0) add(entity_number, { overridden, ...(speed !== undefined && { speed }), ...(productivity !== undefined && { productivity }) });
    }
    for (const { entity_number, reaches } of read.beacons) add(entity_number, { reaches });
    for (const { entity_number, lanes } of read.belt_tiles) add(entity_number, { lanes });

    const beltRateOf = (belt: number | null, lane_lines: (1 | 2)[] | null): BeltSceneRate | null | undefined => {
        if (belt_rates === undefined || belt_rates === null) return undefined;
        const found = belt === null ? undefined : belt_rates.get(belt);
        if (found === undefined) return null;
        if (lane_lines === null) {
            const sum = found.total !== null
                ? found.total
                : found.lanes[0] !== null && found.lanes[1] !== null && found.lane_scopes[0] === found.lane_scopes[1]
                    ? found.lanes[0] + found.lanes[1]
                    : null;
            return sum === null ? null : { lanes: [null, null], total: sum, scope: found.scope, lane_scopes: found.lane_scopes };
        }
        const at = (lane: 1 | 2) => lane_lines.indexOf(lane);
        const l1 = at(1) >= 0 ? found.lanes[at(1)] ?? null : null;
        const l2 = at(2) >= 0 ? found.lanes[at(2)] ?? null : null;
        const s1 = at(1) >= 0 ? found.lane_scopes[at(1)] ?? found.scope : found.scope;
        const s2 = at(2) >= 0 ? found.lane_scopes[at(2)] ?? found.scope : found.scope;
        if (l1 === null && l2 === null && found.total === null) return null;
        return { lanes: [l1, l2], total: found.total, scope: found.scope, lane_scopes: [s1, s2] };
    };
    const pieces = new Map((read.build.layout.route_pieces ?? []).map((piece): [number, RoutePiece] => [piece.entity_number, piece]));
    const lines = read.build.layout.lines.map(({ first, place, belt, lane_lines }): SceneLine => {
        const lanes = belt === null ? undefined : belts.get(belt)?.lanes;
        const stackOf = (lane: 1 | 2) => lanes?.[(lane_lines ?? [1, 2]).indexOf(lane)]?.stack_size ?? null;
        const belt_rate = beltRateOf(belt, lane_lines);
        return {
            first,
            place: read.numbers.belts[first] ?? place,
            ...(lanes !== undefined && { stacks: [stackOf(1), stackOf(2)] as const }),
            ...(belt_rate !== undefined && { rates: belt_rate }),
        };
    });
    return { entities, details, ...(changed.size === 0 ? { pieces, lines } : unchangedBeltsOf(pieces, lines, changed)) };
}
