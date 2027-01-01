import type { LayoutBuild } from 'clock-generator/browser';
import type { LayoutRead } from '@/worker/layoutTypes';
import { entitySceneInputOf } from './layoutEntityDetails';
import { entityKey, entitySceneOf } from './layoutEntityScene';
import { sceneOfItems, type RouteScene, type SceneItem, type SceneLine } from './layoutRouteScene';
import type { SelectorEntityType } from './entitySelector';

/** The shape of a kept picture. Give it the next number when `SceneItem` or `SceneLine` changes: a picture of another shape is not shown */
const PICTURE_SHAPE = 1;

/**
 * A build on its layout as a clock was made for it, kept with the clock: what the picture draws, and nothing of how such a
 * build is saved. The build can be edited after that, and the clock still has the picture that it belongs to.
 */
export interface KeptBuildPicture {
    shape: typeof PICTURE_SHAPE;
    items: readonly SceneItem[];
    lines: readonly SceneLine[];
    /** The row that the clock calls each entity by, "inserter:5", by its key in the picture */
    rows: Readonly<Record<string, string>>;
    /** Picture keys of entities left out because another section was clocked; absent on pictures saved before this field existed */
    outside_section?: readonly string[];
}

/** A kept picture, ready to draw */
export interface BuildPicture {
    scene: RouteScene;
    rows: ReadonlyMap<string, string>;
    /** The keys of the entities of a row: one, or each piece of a belt */
    keys: ReadonlyMap<string, readonly string[]>;
    /** Keys outside the clocked section when known (`[]` on a whole build), or `null` for pictures saved without this field */
    outside_section?: ReadonlySet<string> | null;
}

/** The open build as the page has it */
export interface PicturedLayout { build: LayoutBuild; read: LayoutRead | null }

const TABLES = { machines: 'machine', drills: 'drill', inserters: 'inserter', chests: 'chest', belts: 'belt' } as const satisfies Record<string, SelectorEntityType>;

/** The picture of the open build, to keep with the clocks that are made for it; null while its rows are not read. No other place of the results reads such a build. */
export function keptPictureOf({ build, read }: PicturedLayout): KeptBuildPicture | null {
    if (read?.kind !== 'read') return null;
    const { items, lines } = entitySceneOf(entitySceneInputOf({ build, read }));
    const rows = Object.entries(TABLES).flatMap(([table, kind]) => Object.entries(read.numbers[table as keyof typeof TABLES])
        .map(([entity_number, id]) => [entityKey(Number(entity_number)), `${kind}:${id}`]));
    const outside_section = read.build.removed_entities.map(entityKey);
    return { shape: PICTURE_SHAPE, items, lines: [...lines.values()], rows: Object.fromEntries(rows) as Record<string, string>, outside_section };
}

type Unknown = Record<string, unknown>;
const isRecord = (value: unknown): value is Unknown => typeof value === 'object' && value !== null && !Array.isArray(value);
const hasNumbers = (value: unknown, fields: readonly string[]): value is Unknown => isRecord(value) && fields.every(field => Number.isFinite(value[field]));
const listsOnly = (value: Unknown, fields: readonly string[]) => fields.every(field => value[field] === undefined || Array.isArray(value[field]));

/** Whether a kept item has what every paint of it reads */
function isSceneItem(value: unknown): value is SceneItem {
    if (!isRecord(value) || typeof value.key !== 'string' || !hasNumbers(value.rect, ['min_x', 'min_y', 'max_x', 'max_y']) || !listsOnly(value, ['overridden'])) return false;
    const { kind, box, piece, inserter } = value;
    if (kind === 'box') return hasNumbers(box, ['id', 'x', 'y', 'width', 'height']) && typeof box.name === 'string' && listsOnly(box, ['modules', 'reaches']);
    if (kind === 'piece') return hasNumbers(piece, ['entity_number', 'line', 'x', 'y', 'width', 'height', 'direction']) && listsOnly(piece, ['lanes', 'inputs', 'outputs']);
    return kind === 'inserter' && hasNumbers(inserter, ['number', 'id', 'x', 'y']) && Array.isArray(inserter.same_place) && (inserter.filters === undefined || (isRecord(inserter.filters) && Array.isArray(inserter.filters.items)));
}

/** A kept picture ready to draw; null where there is none, or where what the browser kept is damaged or of another shape */
export function buildPictureOf(kept: unknown): BuildPicture | null {
    if (!isRecord(kept) || kept.shape !== PICTURE_SHAPE) return null;
    const { items, lines, rows, outside_section } = kept;
    if (!Array.isArray(items) || !items.every(isSceneItem) || !Array.isArray(lines) || !lines.every((line): line is SceneLine => hasNumbers(line, ['first', 'place'])) || !isRecord(rows)) return null;
    if (outside_section !== undefined && (!Array.isArray(outside_section) || !outside_section.every((key): key is string => typeof key === 'string'))) return null;
    const by_key = new Map(Object.entries(rows).filter((row): row is [string, string] => typeof row[1] === 'string'));
    const keys = new Map<string, string[]>();
    for (const [key, row] of by_key) {
        const known = keys.get(row);
        if (known === undefined) keys.set(row, [key]);
        else known.push(key);
    }
    return { scene: sceneOfItems(items, { lines }), rows: by_key, keys, outside_section: outside_section === undefined ? null : new Set(outside_section) };
}
