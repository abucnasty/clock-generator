import { entityLabel, type ImportList, type ItemRef, type LabelKind } from 'clock-generator/light';
import type { LayoutBuild, LayoutBuildRead } from 'clock-generator/browser';
import type { BeltFormData, ChestFormData, ConfigFormData, DrillFormData, InserterFormData, MachineFormData } from '@/utils/configForm/formData';
import { entityKey, type PlacedEntity } from '@/utils/layoutEntityScene';
import { entityKindOf, type EntityKind } from '@/utils/layoutSizes';

/** An entity of the blueprint as the game writes it, with the settings that the editor reads */
export interface BlueprintEntity extends PlacedEntity {
    quality?: string;
    recipe?: string;
    override_stack_size?: number;
    request_filters?: { sections?: readonly { filters?: readonly { name?: string; quality?: string }[] }[] };
}

/** What a requester chest asks for, in all its sections */
export const requestsOf = ({ request_filters }: BlueprintEntity): ItemRef[] => (request_filters?.sections ?? []).flatMap(({ filters }) => filters ?? [])
    .flatMap(({ name, quality = 'normal' }) => name === undefined ? [] : [{ name, quality } as ItemRef]);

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
    entity: BlueprintEntity;
}
interface RowOf { machine: MachineFormData; drill: DrillFormData; inserter: InserterFormData; belt: BeltFormData; chest: ChestFormData; beacon: never; other: never }

/**
 * An entity of the blueprint with what the last read says of it. `row` is null where the read gave it none: it was just
 * placed, it has no recipe, or it is left out of the clock.
 */
export type EditorEntity = { [Kind in SettingsKind]: EntityBase & { kind: Kind; row: RowOf[Kind] | null } }[SettingsKind];
export type EntityOf<Kind extends SettingsKind> = Extract<EditorEntity, { kind: Kind }>;

const KIND_OF: Readonly<Record<EntityKind | 'other', SettingsKind>> = {
    machine: 'machine', drill: 'drill', inserter: 'inserter', beacon: 'beacon', other: 'other',
    chest: 'chest', vehicle: 'chest', silo: 'chest',
    belt: 'belt', underground: 'belt', splitter: 'belt', loader: 'belt',
};
const LIST_OF: Readonly<Partial<Record<SettingsKind, ImportList>>> = { machine: 'machines', drill: 'drills', inserter: 'inserters', belt: 'belts', chest: 'chests' };

export const settingsKindOf = (name: string): SettingsKind => KIND_OF[entityKindOf(name)];

export const blueprintEntitiesOf = (build: LayoutBuild): readonly BlueprintEntity[] => (build.blueprint.entities ?? []) as unknown as BlueprintEntity[];

type Rows = Pick<ConfigFormData, 'machines' | 'inserters' | 'belts' | 'chests' | 'drills'>;

/** Every entity of the blueprint, in its order, with its number and its row */
export function editorEntitiesOf(build: LayoutBuild, rows: Rows): EditorEntity[] {
    const tables = { machines: rows.machines, drills: rows.drills?.configs ?? [], inserters: rows.inserters, belts: rows.belts, chests: rows.chests };
    const by_id = new Map(Object.entries(tables).map(([list, entries]) => [list, new Map<number, unknown>(entries.map(row => [row.id, row]))]));
    return blueprintEntitiesOf(build).map(entity => {
        const { entity_number, name } = entity;
        const kind = settingsKindOf(name);
        const list = LIST_OF[kind];
        const id = list === undefined ? undefined : build.numbers?.[list]?.[entity_number];
        return {
            entity_number, key: entityKey(entity_number), kind, entity, id: id ?? null,
            label: id === undefined ? null : entityLabel(kind as LabelKind, id),
            row: id === undefined ? null : by_id.get(list!)?.get(id) ?? null,
        } as EditorEntity;
    });
}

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

/** What an inserter or a drill names at one of its ends */
export interface RowRef { type: string; id: number }
export const isRow = (entity: EditorEntity, { type, id }: RowRef): boolean => entity.kind === type && entity.id === id;

/** How the belts of the last read join, for the picture */
export function beltPiecesOf(read: LayoutBuildRead | null) {
    const pieces = new Map((read?.build.layout.route_pieces ?? []).map(piece => [piece.entity_number, piece]));
    const lines = (read?.build.layout.lines ?? []).map(({ first, place }) => ({ first, place }));
    return { pieces, lines };
}
