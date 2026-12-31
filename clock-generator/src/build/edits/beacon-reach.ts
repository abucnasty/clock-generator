/** What a beacon would cover and reach in a saved build, for the page's main thread. */
import { beaconAreaRect, beaconReceiverKind, entitiesInBeaconArea, type TileRect } from "../../common/beacon-area";
import { worldOf, type Point } from "../../import/world";
import type { StoredBuild } from "../build";
import { standingOf } from "./records";
import { prototypeOf } from "./standing";
import type { EditBeaconQuality, EditData, EditPrototype } from "./types";

/** Effective beacon numbers for a quality, falling back to normal for unknown qualities (matching speeds.ts). */
export function beaconQualityInfo(row: Pick<EditPrototype, "beacon"> | undefined, quality?: string): EditBeaconQuality | null {
    const beacon = row?.beacon;
    if (beacon === undefined) return null;
    const key = quality ?? "normal";
    return Object.hasOwn(beacon.by_quality, key)
        ? beacon.by_quality[key]
        : (beacon.by_quality.normal ?? {
            level: 0,
            module_slots: 0,
            supply_area_distance: beacon.supply_area_distance,
            distribution_effectivity: beacon.distribution_effectivity,
        });
}

export interface BeaconReachInBuild {
    rect: TileRect;
    reaches: number[];
    supply_area_distance: number;
}

/**
 * Computes only the supply area rectangle of a placed beacon (O(1) — does not scan other entities in the build).
 * Uses the same `worldOf` placement and `beaconAreaRect` rule as `speeds.ts`.
 */
export function beaconSupplyArea(
    data: EditData,
    beacon: { name: string; position: Point; direction?: number; quality?: string },
): { rect: TileRect; supply_area_distance: number } | null {
    const row = prototypeOf(data, beacon.name);
    const info = beaconQualityInfo(row, beacon.quality);
    if (row === undefined || info === null) return null;
    const world = worldOf(
        [{ entity_number: 1, name: beacon.name, position: beacon.position, ...(beacon.direction !== undefined && { direction: beacon.direction }) }],
        data,
    );
    const placed = world.entity(1);
    if (placed === undefined || !placed.placed) return null;
    const rect = beaconAreaRect(placed.tiles, info.supply_area_distance);
    if (rect === null) return null;
    return { rect, supply_area_distance: info.supply_area_distance };
}

/**
 * Computes a beacon's supply area rectangle and reached entity numbers using the exact same rules as `speeds.ts`.
 * `without` excludes entities leaving the build in the same edit (such as a beacon being moved).
 */
export function beaconReachIn(
    build: StoredBuild,
    data: EditData,
    beacon: { name: string; position: Point; direction?: number; quality?: string },
    without: ReadonlySet<number> = new Set(),
): BeaconReachInBuild | null {
    const row = prototypeOf(data, beacon.name);
    const info = beaconQualityInfo(row, beacon.quality);
    if (row === undefined || info === null) return null;
    const others = build.entities.filter(({ entity_number }) => !without.has(entity_number)).map(standingOf);
    const highest = others.reduce((most, entity) => Math.max(most, entity.entity_number), 0);
    const synthetic_number = highest + 1;
    const world = worldOf(
        [...others, { entity_number: synthetic_number, name: beacon.name, position: beacon.position, ...(beacon.direction !== undefined && { direction: beacon.direction }) }],
        data,
    );
    const placed = world.entity(synthetic_number);
    if (placed === undefined || !placed.placed) return null;
    const area = entitiesInBeaconArea(placed.tiles, info.supply_area_distance, synthetic_number, world.entityAt);
    if (area === null) return null;
    const by_number = new Map(others.map(entity => [entity.entity_number, entity]));
    const reaches = area.reaches.filter(number => {
        const target = by_number.get(number);
        return target !== undefined && beaconReceiverKind(prototypeOf(data, target.name)?.type, target.name) !== undefined;
    });
    return { rect: area.rect, reaches, supply_area_distance: info.supply_area_distance };
}
