import { entityKindOf, tileSizeOf } from './layoutSizes';
import { footprintOf, sceneOfItems, type RoutePiece, type RouteScene, type SceneBox, type SceneInserter, type SceneItem, type SceneLine, type SceneMarks } from './layoutRouteScene';

/** An entity as a blueprint holds it: only what the picture reads */
export interface PlacedEntity {
    /** 0 while it is in the hand and not in the blueprint yet */
    entity_number: number;
    name: string;
    /** The centre */
    position: { x: number; y: number };
    /** 0 north, 4 east, 8 south, 12 west; north when left out */
    direction?: number;
    /** How a vehicle stands: a part of a whole turn, 0 for north */
    orientation?: number;
    /** The side of a splitter that goes first, looking the way it runs */
    input_priority?: string;
    output_priority?: string;
    /** Which end of an underground belt or a loader it is, `input` when left out */
    type?: string;
}

/** What the picture shows of an entity beyond its place. Each part may be left out and come later, once the build was read */
export interface EntityDetails extends SceneMarks, Pick<SceneBox, 'quality' | 'modules' | 'rate' | 'speed' | 'productivity'>, Pick<SceneInserter, 'filters' | 'hand'>, Pick<RoutePiece, 'lanes'> {
    /** The number it is called by; its entity number when left out */
    number?: number;
    /** What it makes, mines or holds, drawn in place of the entity itself */
    corner?: SceneBox['corner'];
    /** A beacon: the entity numbers in its supply area */
    reaches?: readonly number[];
    /** The number of the section or region whose tint fills it */
    tint?: number;
}

export interface EntitySceneInput {
    entities: readonly PlacedEntity[];
    details?: ReadonlyMap<number, EntityDetails>;
    /** How the belts join: the line, shape and partner of each piece. A piece that is not here is drawn straight and by itself */
    pieces?: ReadonlyMap<number, Pick<RoutePiece, 'line' | 'shape' | 'partner'>>;
    /** The number the picture prints for each line, by its first piece */
    lines?: readonly SceneLine[];
}

/** The key of an entity in the scene of a blueprint: it holds as long as the entity keeps its number, whatever is read of it */
export const entityKey = (entity_number: number): string => `entity:${entity_number}`;

const CARDINAL = [0, 4, 8, 12] as const;
const cardinalOf = (direction: number) => CARDINAL.find(it => it === direction) ?? null;

/** Its size as it stands: one that faces east or west has its sides turned; one tile where no size is known */
function standingSizeOf({ name, direction = 0, orientation }: Pick<PlacedEntity, 'name' | 'direction' | 'orientation'>): { width: number; height: number } {
    const [width, height] = tileSizeOf(name) ?? [1, 1];
    const turned = orientation === undefined ? direction === 4 || direction === 12 : Math.round(orientation * 4) % 2 === 1;
    return turned ? { width: height, height: width } : { width, height };
}

const BOX_KINDS = { machine: 'machine', drill: 'drill', silo: 'chest', chest: 'chest', vehicle: 'chest', beacon: 'beacon', other: 'other' } as const;

const INSERTER_DETAILS = ['filters', 'hand'] as const;
const BOX_DETAILS = ['corner', 'quality', 'modules', 'rate', 'speed', 'productivity'] as const;
/** Those of these details that there are */
const given = <Key extends keyof EntityDetails>(details: EntityDetails, keys: readonly Key[]) =>
    Object.fromEntries(keys.flatMap(key => details[key] === undefined ? [] : [[key, details[key]]])) as Pick<EntityDetails, Key>;

function priorityOf({ input_priority, output_priority }: PlacedEntity): Pick<RoutePiece, 'priority'> {
    const sideOf = (side: string | undefined) => side === 'left' || side === 'right' ? side : undefined;
    const input = sideOf(input_priority), output = sideOf(output_priority);
    return input === undefined && output === undefined ? {} : { priority: { ...(input && { input }), ...(output && { output }) } };
}

/** One entity as an item of a scene, such as the one a tool holds before it stands anywhere */
export function sceneItemOf(entity: PlacedEntity, details: EntityDetails = {}, joined?: Pick<RoutePiece, 'line' | 'shape' | 'partner'>): SceneItem {
    const { entity_number, name, position: { x, y }, direction = 0 } = entity;
    const key = entityKey(entity_number);
    const size = standingSizeOf(entity);
    const rect = footprintOf({ x, y, ...size });
    const number = details.number ?? entity_number;
    const tint = details.tint === undefined ? {} : { tint: details.tint };
    const marks: SceneMarks = { ...(details.overridden?.length ? { overridden: details.overridden } : {}), ...(details.sign === undefined ? {} : { sign: details.sign }) };
    const kind = entityKindOf(name);
    if (kind === 'inserter') return { kind, key, rect, inserter: { number, id: entity_number, x, y, direction: cardinalOf(direction), ends: [], same_place: [], name, ...given(details, INSERTER_DETAILS) }, ...tint, ...marks };
    if (kind === 'belt' || kind === 'underground' || kind === 'splitter' || kind === 'loader') {
        return { kind: 'piece', key, rect, ...marks, piece: {
            entity_number, name, kind, x, y, ...size, direction, line: entity_number, ...joined, ...given(details, ['lanes']),
            ...(kind === 'splitter' ? priorityOf(entity) : {}),
            ...(kind === 'underground' || kind === 'loader' ? { end: entity.type === 'output' ? 'output' : 'input' } : {}),
        } };
    }
    return { kind: 'box', key, rect, ...marks, box: {
        key, kind: BOX_KINDS[kind], id: number, name, x, y, ...size, icon: name, ...given(details, BOX_DETAILS), ...(details.reaches === undefined ? {} : { reaches: details.reaches.map(entityKey) }), ...tint,
    } };
}

const LAYER_OF: Record<SceneItem['kind'], number> = { box: 0, piece: 1, inserter: 2, ground: 3 };

/**
 * The scene of a blueprint's own entities, each by its entity number. All of them are drawn, also those the import does
 * not read, and nothing has to be read of the build first: what a read adds comes as `details`, `pieces` and `lines`.
 */
export function entitySceneOf({ entities, details, pieces, lines = [] }: EntitySceneInput): RouteScene {
    const items = entities.filter(({ position }) => Number.isFinite(position.x) && Number.isFinite(position.y))
        .map(entity => sceneItemOf(entity, details?.get(entity.entity_number), pieces?.get(entity.entity_number)));
    return sceneOfItems(items.sort((a, b) => LAYER_OF[a.kind] - LAYER_OF[b.kind]), { lines });
}
