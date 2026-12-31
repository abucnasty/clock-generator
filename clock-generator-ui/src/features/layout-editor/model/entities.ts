import { entityLabel, type ImportList, type LabelKind } from 'clock-generator/light';
import type { LayoutBuild } from 'clock-generator/browser';
import type { BeltFormData, ChestFormData, ConfigFormData, DrillFormData, InserterFormData, MachineFormData } from '@/utils/configForm/formData';
import { entityKey, type PlacedEntity } from '@/utils/layoutEntityScene';
import { entityKindOf, type EntityKind } from '@/utils/layoutSizes';
import { entitiesIn, holdingOf, statedOf, type BlueprintEntity, type StatedOf } from './statements';

/** The kinds of entity that have settings of their own. Vehicles and silos have those of a chest, as they are rows of that list. */
export type SettingsKind = 'machine' | 'drill' | 'inserter' | 'belt' | 'chest' | 'beacon' | 'other';

interface EntityBase {
    entity_number: number;
    /** Its key in the picture */
    key: string;
    /** "Machine 1", also while its row waits for a recipe; the name of its prototype is the caller's to add */
    label: string | null;
    /** The number in its label: that of its row, and of the belt for each piece of it */
    id: number | null;
    /** The name of its prototype */
    prototype: string;
    /** Absent for a normal one */
    quality?: string;
    /** Where it stands, for the picture */
    placed: PlacedEntity;
}
interface RowOf { machine: MachineFormData; drill: DrillFormData; inserter: InserterFormData; belt: BeltFormData; chest: ChestFormData; beacon: never; other: never }

/**
 * An entity of the build. `row` has the values that count: those that the last read calculated, with what is stated in their
 * place. It is null where the read gave none: the entity was just placed, it has no recipe, or it is left out of the clock.
 * `stated` has what the pasted blueprint or the user says of it, of the build as it is now.
 */
export type EditorEntity = { [Kind in SettingsKind]: EntityBase & { kind: Kind; row: RowOf[Kind] | null; stated: StatedOf<Kind> } }[SettingsKind];
export type EntityOf<Kind extends SettingsKind> = Extract<EditorEntity, { kind: Kind }>;

const KIND_OF: Readonly<Record<EntityKind | 'other', SettingsKind>> = {
    machine: 'machine', drill: 'drill', inserter: 'inserter', beacon: 'beacon', other: 'other',
    chest: 'chest', vehicle: 'chest', silo: 'chest',
    belt: 'belt', underground: 'belt', splitter: 'belt', loader: 'belt',
};
const settingsKindOf = (prototype: string): SettingsKind => KIND_OF[entityKindOf(prototype)];
const LIST_OF: Readonly<Partial<Record<SettingsKind, ImportList>>> = { machine: 'machines', drill: 'drills', inserter: 'inserters', belt: 'belts', chest: 'chests' };

type Rows = Pick<ConfigFormData, 'machines' | 'inserters' | 'belts' | 'chests' | 'drills'>;

/** The last entity made of each one of a blueprint. An edit and a read leave most of them as they were, and those stay the same object. */
const made = new WeakMap<BlueprintEntity, { holding: ReturnType<typeof holdingOf>; entity: EditorEntity }>();

/** Every entity of the build, in its order, with its number and its row */
export function editorEntitiesOf(build: LayoutBuild, rows: Rows): EditorEntity[] {
    const tables = { machines: rows.machines, drills: rows.drills?.configs ?? [], inserters: rows.inserters, belts: rows.belts, chests: rows.chests };
    const by_id = new Map(Object.entries(tables).map(([list, entries]) => [list, new Map<number, unknown>(entries.map(row => [row.id, row]))]));
    return entitiesIn(build).map(raw => {
        const { entity_number, name, quality } = raw;
        const before = made.get(raw);
        const kind = settingsKindOf(name);
        const list = LIST_OF[kind];
        const id = (list === undefined ? undefined : build.numbers?.[list]?.[entity_number]) ?? null;
        const row = id === null ? null : by_id.get(list!)?.get(id) ?? null;
        const holding = holdingOf(build, raw);
        const same = before !== undefined && before.holding.addition === holding.addition && before.holding.circuit_set === holding.circuit_set;
        if (same && before.entity.id === id && before.entity.row === row) return before.entity;
        const entity = {
            entity_number, key: entityKey(entity_number), kind, prototype: name, ...(quality !== undefined && { quality }), placed: raw, id, row,
            label: id === null ? null : entityLabel(kind as LabelKind, id),
            stated: same ? before.entity.stated : statedOf(kind, holding),
        } as EditorEntity;
        made.set(raw, { holding, entity });
        return entity;
    });
}

/** Where each entity of a build stands, by entity number, for a build that is not the open one */
export const placesIn = (build: LayoutBuild): ReadonlyMap<number, PlacedEntity> => new Map(entitiesIn(build).map(raw => [raw.entity_number, raw]));

/** One of each: a belt by its first piece */
export function firstOfEach(entities: readonly EditorEntity[]): EditorEntity[] {
    const seen = new Set<string>();
    return entities.filter(({ kind, id, entity_number }) => {
        const key = id === null ? `entity:${entity_number}` : `${kind}:${id}`;
        return !seen.has(key) && seen.add(key);
    });
}

/** The entities of some kinds as a list has them: one of each, by number */
export const listedOf = (entities: readonly EditorEntity[], kinds: readonly SettingsKind[]): EditorEntity[] =>
    firstOfEach(entities.filter(({ kind }) => kinds.includes(kind))).sort((a, b) => (a.id ?? Infinity) - (b.id ?? Infinity));

/** The entity as a list has it, by entity number: a belt with all its pieces */
export const piecesOf = (entities: readonly EditorEntity[], { kind, id, entity_number }: EditorEntity): number[] =>
    kind === 'belt' && id !== null ? entities.filter(it => it.kind === kind && it.id === id).map(it => it.entity_number) : [entity_number];

/** What an inserter or a drill names at one of its ends */
export interface RowRef { type: string; id: number }
export const isRow = (entity: EditorEntity, { type, id }: RowRef): boolean => entity.kind === type && entity.id === id;

/** What the last read says of the build: the rows of its entities by kind, each once */
export function rowsOf(entities: readonly EditorEntity[]) {
    const of = <Kind extends SettingsKind>(kind: Kind) => listedOf(entities, [kind]).flatMap(({ row }) => row === null ? [] : [row as NonNullable<EntityOf<Kind>['row']>]);
    return { machines: of('machine'), drills: of('drill'), inserters: of('inserter'), belts: of('belt'), chests: of('chest') };
}

/** The number of inserters that take from or drop into each entity, by its kind and number */
export function inserterCountsOf(entities: readonly EditorEntity[]): (entity: EditorEntity) => number {
    const counts = new Map<string, number>();
    for (const entity of entities) {
        if (entity.kind !== 'inserter' || entity.row === null) continue;
        const { source, sink } = entity.row;
        for (const key of new Set([source, sink].map(({ type, id }) => `${type}:${id}`))) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return ({ kind, id }) => counts.get(`${kind}:${id}`) ?? 0;
}
