/** What the edits of a build need of the game data, as plain JSON that a worker can post to the page */
import { beaconDistributionEfficiency, beaconModuleSlots, beaconSupplyDistance } from "../common/beacon-area";
import type { FactorioData } from "../data/factorio-data-types";
import { ITEM_QUALITIES } from "../data/item-ref";
import { geometryDataOf, own, speedDataOf, worldDataOf } from "../import/assemble-data";
import { allowedEffectsOf, MODULE_INVENTORY, takesModule } from "../import/speeds";
import type { EditBeaconData, EditData, EditPrototype } from "../build/edits/types";

export function editDataOf(data: FactorioData): EditData {
    const speeds = speedDataOf(data);
    const belts = geometryDataOf(data);
    const owners = [
        ["machine", speeds.crafting_machine, MODULE_INVENTORY.machine],
        // the game numbers the modules of a silo as those of a machine
        ["silo", speeds.rocket_silo, MODULE_INVENTORY.machine],
        ["drill", speeds["mining-drill"], MODULE_INVENTORY.drill],
        ["beacon", speeds.beacon, MODULE_INVENTORY.beacon],
    ] as const;
    const modulesOf = (name: string): Partial<EditPrototype> => {
        for (const [owner, section, module_inventory] of owners) {
            const row = own<Parameters<typeof allowedEffectsOf>[0] & { module_slots?: number }>(section, name);
            if (row === undefined || !row.module_slots) continue;
            const allowed = allowedEffectsOf(row, owner);
            return { module_slots: row.module_slots, module_inventory, modules: Object.keys(speeds.module).filter(item => takesModule(speeds.module[item].effect, allowed)) };
        }
        return {};
    };
    const slotsOf = (name: string): Partial<EditPrototype> => {
        const chest = own<{ inventory_size?: number }>(data.chest, name);
        if (chest?.inventory_size !== undefined) return { inventory_size: chest.inventory_size };
        const container = own(data.container, name);
        if (container === undefined) return {};
        if (!container.quality_affects_inventory_size) return { inventory_size: container.inventory_size };
        const by_quality = Object.fromEntries(ITEM_QUALITIES.map(quality => [
            quality,
            Math.floor(container.inventory_size * (own(data.quality_inventory, quality)?.cargo_wagon_inventory_size_multiplier ?? 1)),
        ]));
        return { inventory_size: container.inventory_size, inventory_size_by_quality: by_quality };
    };
    const beaconOf = (name: string): { beacon?: EditBeaconData } => {
        const row = own(speeds.beacon, name);
        if (row === undefined) return {};
        const quality_names = [...new Set([...ITEM_QUALITIES, ...Object.keys(speeds.quality)])];
        const by_quality = Object.fromEntries(quality_names.map(quality_name => {
            const q = own(speeds.quality, quality_name);
            const level = q?.level ?? 0;
            const info = { level, beacon_supply_area_distance_bonus: q?.beacon_supply_area_distance_bonus, beacon_module_slots_bonus: q?.beacon_module_slots_bonus };
            return [quality_name, {
                level,
                module_slots: beaconModuleSlots(row, info),
                supply_area_distance: beaconSupplyDistance(row, info),
                distribution_effectivity: beaconDistributionEfficiency(row, level),
            }];
        }));
        return {
            beacon: {
                supply_area_distance: row.supply_area_distance,
                distribution_effectivity: row.distribution_effectivity,
                ...(row.distribution_effectivity_bonus_per_quality_level !== undefined && { distribution_effectivity_bonus_per_quality_level: row.distribution_effectivity_bonus_per_quality_level }),
                ...(row.quality_affects_supply_area_distance !== undefined && { quality_affects_supply_area_distance: row.quality_affects_supply_area_distance }),
                ...(row.quality_affects_module_slots !== undefined && { quality_affects_module_slots: row.quality_affects_module_slots }),
                by_quality,
            },
        };
    };
    return Object.fromEntries(Object.entries(worldDataOf(data)).map(([name, row]) => {
        const { speed: belt_speed, pickup_position, insert_position, vector_to_place_result } = belts[name];
        // only a vehicle is compared by its box, with every other entity
        const { collision_box } = data.entity_footprint![name];
        return [name, { ...row, ...(collision_box && { collision_box }), ...(belt_speed !== undefined && { belt_speed }), ...(pickup_position && { pickup_position }), ...(insert_position && { insert_position }), ...(vector_to_place_result && { vector_to_place_result }), ...modulesOf(name), ...beaconOf(name), ...slotsOf(name) }];
    }));
}
