/** The kinds of records, and which entity is of which kind. Nothing here loads zod or the game data. */

interface EntitiesOfKind {
    /** The types in the game data that are of this kind */
    types: readonly string[];
    /** The prototypes that are of this kind though the game data does not have them */
    names?: readonly string[];
}

/** The loader of the mod Editor Extensions. The game data does not have it, and the import reads its item from its filters. */
export const EDITOR_LOADER = "ee-infinity-loader";

const ENTITIES_OF_KIND = {
    belt: { types: ["transport-belt"] },
    "underground-belt": { types: ["underground-belt"] },
    splitter: { types: ["splitter"] },
    loader: { types: ["loader", "loader-1x1"], names: [EDITOR_LOADER] },
    fluid: { types: ["pipe", "pipe-to-ground", "storage-tank", "pump", "infinity-pipe"] },
    machine: { types: ["assembling-machine", "furnace", "lab"] },
    inserter: { types: ["inserter"] },
    drill: { types: ["mining-drill"] },
    beacon: { types: ["beacon"] },
    chest: { types: ["container", "logistic-container", "infinity-container", "linked-container"] },
    vehicle: { types: ["car", "cargo-wagon"] },
    "rocket-silo": { types: ["rocket-silo"] },
    other: { types: [] },
} as const satisfies Readonly<Record<string, EntitiesOfKind>>;

export type KindName = keyof typeof ENTITIES_OF_KIND;

const KIND_OF_NAME = new Map<string, KindName>(), KIND_OF_TYPE = new Map<string, KindName>();
for (const [kind, { types, names = [] }] of Object.entries<EntitiesOfKind>(ENTITIES_OF_KIND)) {
    for (const name of names) KIND_OF_NAME.set(name, kind as KindName);
    for (const type of types) KIND_OF_TYPE.set(type, kind as KindName);
}

/** The kind of an entity. `type` is that of its prototype in the game data, `undefined` where the data does not have it. A name counts before the type. */
export const kindOf = (prototype: string, type: string | undefined): KindName =>
    KIND_OF_NAME.get(prototype) ?? (type === undefined ? undefined : KIND_OF_TYPE.get(type)) ?? "other";
