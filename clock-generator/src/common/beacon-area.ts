/**
 * Pure beacon geometry and quality-scaling helpers shared between the import's speed calculation and the layout editor's
 * edits and reach preview. Keeping one copy here ensures placed and in-hand beacons use the exact same rules.
 */
import { MiningDrillType } from "./entity-types";

const BEACON_DRILL_NAMES: readonly string[] = Object.values(MiningDrillType);

/** Whether a beacon can change this entity's speed, productivity or energy (same rule as `speeds.ts`). */
export function beaconReceiverKind(prototype_type: string | undefined, name: string): "machine" | "silo" | "drill" | undefined {
    if (prototype_type === "assembling-machine" || prototype_type === "furnace") return "machine";
    if (prototype_type === "rocket-silo") return "silo";
    if (prototype_type === "mining-drill" && BEACON_DRILL_NAMES.includes(name)) return "drill";
    return undefined;
}

export interface BeaconDistanceData {
    supply_area_distance: number;
    quality_affects_supply_area_distance?: boolean;
}

export interface BeaconSlotData {
    module_slots: number;
    quality_affects_module_slots?: boolean;
}

export interface BeaconEfficiencyData {
    distribution_effectivity: number;
    distribution_effectivity_bonus_per_quality_level?: number;
}

export interface BeaconQualityData {
    level: number;
    beacon_supply_area_distance_bonus?: number;
    beacon_module_slots_bonus?: number;
}

export interface TileRect {
    min_x: number;
    min_y: number;
    max_x: number;
    max_y: number;
}

/** Supply area radius in tiles around a beacon at a given quality. */
export function beaconSupplyDistance(
    beacon: BeaconDistanceData,
    quality: Pick<BeaconQualityData, "level" | "beacon_supply_area_distance_bonus">,
): number {
    return beacon.supply_area_distance
        + (beacon.quality_affects_supply_area_distance ? (quality.beacon_supply_area_distance_bonus ?? Math.min(64, Math.max(0, quality.level))) : 0);
}

/** Module slot count of a beacon at a given quality. */
export function beaconModuleSlots(
    beacon: BeaconSlotData,
    quality: Pick<BeaconQualityData, "level" | "beacon_module_slots_bonus">,
): number {
    return beacon.module_slots
        + (beacon.quality_affects_module_slots ? (quality.beacon_module_slots_bonus ?? quality.level) : 0);
}

/** Distribution efficiency multiplier of a beacon at a given quality level. */
export function beaconDistributionEfficiency(beacon: BeaconEfficiencyData, quality_level: number): number {
    return beacon.distribution_effectivity + (beacon.distribution_effectivity_bonus_per_quality_level ?? 0) * quality_level;
}

/**
 * Tile rectangle `[min_x, max_x) x [min_y, max_y)` covered by a square placed beacon's supply area, or null when the
 * tiles are empty or not square.
 */
export function beaconAreaRect(tiles: readonly { x: number; y: number }[], distance: number): TileRect | null {
    if (tiles.length === 0) return null;
    const xs = new Set(tiles.map(tile => tile.x));
    const ys = new Set(tiles.map(tile => tile.y));
    if (xs.size !== ys.size) return null;
    const left = Math.min(...xs);
    const top = Math.min(...ys);
    const size = xs.size;
    return {
        min_x: left - distance,
        min_y: top - distance,
        max_x: left + size + distance,
        max_y: top + size + distance,
    };
}

/** Integer tiles inside `rect` in x-major, y-minor order. */
export function tilesInRect(rect: TileRect): { x: number; y: number }[] {
    const area: { x: number; y: number }[] = [];
    for (let x = rect.min_x; x < rect.max_x; x += 1) {
        for (let y = rect.min_y; y < rect.max_y; y += 1) area.push({ x, y });
    }
    return area;
}

/** Entities touched by a beacon's supply area, excluding the beacon itself, sorted by entity number. */
export function entitiesInBeaconArea(
    tiles: readonly { x: number; y: number }[],
    distance: number,
    self_number: number,
    entityAt: (tile: { x: number; y: number }) => { entity_number: number } | undefined,
): { rect: TileRect; reaches: number[] } | null {
    const rect = beaconAreaRect(tiles, distance);
    if (rect === null) return null;
    const seen = new Set<number>();
    for (const tile of tilesInRect(rect)) {
        const found = entityAt(tile);
        if (!found || found.entity_number === self_number || seen.has(found.entity_number)) continue;
        seen.add(found.entity_number);
    }
    return { rect, reaches: [...seen].sort((a, b) => a - b) };
}
