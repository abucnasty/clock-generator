/**
 * The tile sizes and the reach of the entities the Layout view draws. A config holds a position and no size, and the UI
 * holds no game data of its own: the machine, drill and inserter rows are copied from `data-filtered.json`
 * (tests hold them to it, and hold the table to what the import reads), the vehicles from the sizes of the blueprint tooling.
 * All face north.
 */

/** Width and height in tiles */
export type TileSize = readonly [width: number, height: number];

/** What an entity of a blueprint is to the picture. A name outside the table is `other`: the import reads nothing of it */
export type EntityKind = 'machine' | 'drill' | 'silo' | 'chest' | 'vehicle' | 'beacon' | 'inserter' | 'belt' | 'underground' | 'splitter' | 'loader';

const sized = (size: TileSize, ...names: string[]): Record<string, TileSize> => Object.fromEntries(names.map(name => [name, size]));

const SIZES_BY_KIND: Readonly<Record<EntityKind, Readonly<Record<string, TileSize>>>> = {
    // crafting machines, `crafting_machine`
    machine: {
        ...sized([3, 3], 'assembling-machine-1', 'assembling-machine-2', 'assembling-machine-3', 'chemical-plant', 'centrifuge', 'biochamber', 'electric-furnace'),
        ...sized([5, 5], 'oil-refinery', 'foundry', 'captive-biter-spawner', 'cryogenic-plant'),
        'crusher': [2, 3], 'electromagnetic-plant': [4, 4], 'stone-furnace': [2, 2], 'steel-furnace': [2, 2], 'recycler': [2, 4],
    },
    drill: { 'electric-mining-drill': [3, 3], 'burner-mining-drill': [2, 2], 'pumpjack': [3, 3], 'big-mining-drill': [5, 5] },
    silo: { 'rocket-silo': [9, 9] },
    // the wrecks and logos are containers too
    chest: {
        ...sized([1, 1], 'buffer-chest', 'infinity-chest', 'wooden-chest', 'iron-chest', 'steel-chest', 'red-chest', 'blue-chest', 'bottomless-chest', 'passive-provider-chest',
            'active-provider-chest', 'storage-chest', 'requester-chest', 'linked-chest', 'crash-site-chest-1', 'crash-site-chest-2'),
        'crash-site-spaceship': [16, 8], 'crash-site-spaceship-wreck-big-1': [3, 2], 'crash-site-spaceship-wreck-big-2': [3, 3],
        'crash-site-spaceship-wreck-medium-1': [3, 2], 'crash-site-spaceship-wreck-medium-2': [3, 2], 'crash-site-spaceship-wreck-medium-3': [2, 3],
        'factorio-logo-11tiles': [11, 2], 'factorio-logo-16tiles': [16, 2], 'factorio-logo-22tiles': [22, 3],
    },
    // the collision box facing north
    vehicle: { 'car': [1.4, 3], 'tank': [1.8, 3.8], 'cargo-wagon': [1.4, 5.4] },
    beacon: { 'beacon': [3, 3] },
    inserter: sized([1, 1], 'inserter', 'fast-inserter', 'long-handed-inserter', 'burner-inserter', 'bulk-inserter', 'stack-inserter'),
    belt: sized([1, 1], 'transport-belt', 'fast-transport-belt', 'express-transport-belt', 'turbo-transport-belt'),
    underground: sized([1, 1], 'underground-belt', 'fast-underground-belt', 'express-underground-belt', 'turbo-underground-belt'),
    splitter: sized([2, 1], 'splitter', 'fast-splitter', 'express-splitter', 'turbo-splitter'),
    // the last is the loader of Editor Extensions, which the game data does not have
    loader: { ...sized([1, 2], 'loader', 'fast-loader', 'express-loader', 'turbo-loader'), ...sized([1, 1], 'loader-1x1', 'ee-infinity-loader') },
};

const TILE_SIZES: Readonly<Record<string, TileSize>> = Object.assign({}, ...Object.values(SIZES_BY_KIND));
const KINDS: ReadonlyMap<string, EntityKind> = new Map((Object.keys(SIZES_BY_KIND) as EntityKind[]).flatMap(kind => Object.keys(SIZES_BY_KIND[kind]).map(name => [name, kind] as const)));

export const entityKindOf = (name: string): EntityKind | 'other' => KINDS.get(name) ?? 'other';

/** The size of a prototype, facing north; null where the table has none */
export function tileSizeOf(name: string): TileSize | null {
    return Object.hasOwn(TILE_SIZES, name) ? TILE_SIZES[name] : null;
}

/** The module slots of the entities that have any (tests hold them to the game data) */
const MODULE_SLOTS: Readonly<Record<string, number>> = {
    'assembling-machine-2': 2, 'assembling-machine-3': 4, 'chemical-plant': 3, 'oil-refinery': 3, 'centrifuge': 2, 'electric-furnace': 2,
    'biochamber': 4, 'crusher': 2, 'foundry': 4, 'electromagnetic-plant': 5, 'cryogenic-plant': 8, 'recycler': 4,
    'electric-mining-drill': 3, 'pumpjack': 2, 'big-mining-drill': 4, 'rocket-silo': 4, 'beacon': 2,
};

export const moduleSlotsOf = (name: string): number => Object.hasOwn(MODULE_SLOTS, name) ? MODULE_SLOTS[name] : 0;

/** What faces by its orientation, which the Sidecar does not export: the view draws and tests it in either one */
const FREE_FACING = new Set(['car', 'tank', 'cargo-wagon', 'rocket-silo']);

export const facesFreely = (name: string): boolean => FREE_FACING.has(name);

/** Tiles from an inserter to the tile it picks from, and to the tile it drops on: `pickup_position` and `insert_position` */
export const INSERTER_REACH: Readonly<Record<string, { pickup: number; drop: number }>> = {
    'inserter': { pickup: 1, drop: 1 },
    'fast-inserter': { pickup: 1, drop: 1 },
    'long-handed-inserter': { pickup: 2, drop: 2 },
    'burner-inserter': { pickup: 1, drop: 1 },
    'bulk-inserter': { pickup: 1, drop: 1 },
    'stack-inserter': { pickup: 1, drop: 1 },
};

/** The reach of an inserter prototype; one tile at each end for a prototype the table does not have */
export function reachOf(prototype: string | undefined): { pickup: number; drop: number } {
    return prototype !== undefined && Object.hasOwn(INSERTER_REACH, prototype) ? INSERTER_REACH[prototype] : { pickup: 1, drop: 1 };
}
