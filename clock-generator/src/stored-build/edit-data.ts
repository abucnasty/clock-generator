/** What the edits of a build need of the game data, as plain JSON that a worker can post to the page */
import type { FactorioData } from "../data/factorio-data-types";
import { ITEM_QUALITIES } from "../data/item-ref";
import { geometryDataOf, own, speedDataOf, worldDataOf } from "../import/assemble-data";
import { allowedEffectsOf, MODULE_INVENTORY, takesModule } from "../import/speeds";
import type { EditData, EditPrototype } from "../build/edits/types";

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
    return Object.fromEntries(Object.entries(worldDataOf(data)).map(([name, row]) => {
        const { speed: belt_speed, pickup_position, insert_position } = belts[name];
        // only a vehicle is compared by its box, with every other entity
        const { collision_box } = data.entity_footprint![name];
        return [name, { ...row, ...(collision_box && { collision_box }), ...(belt_speed !== undefined && { belt_speed }), ...(pickup_position && { pickup_position }), ...(insert_position && { insert_position }), ...modulesOf(name), ...slotsOf(name) }];
    }));
}
