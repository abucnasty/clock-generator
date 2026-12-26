import { ItemSet, itemRef, sameItem, type ItemRef } from "../../data/item-ref";
import { Config } from "../../config/schema";
import { FactorioDataService } from "../../data";
import { beltPickupItemsOf, filterRowsOf } from "../../config/belt-buffer";
import { chestAsModelled } from "../../config/modelled-chest";

/** The products of the machines and the lanes' items of the belts of a config, by id; empty for an id it has none of */
export interface PutIntoView {
    machineOutputs(id: number): readonly ItemRef[];
    beltItems(id: number): readonly (ItemRef | null)[];
    /** An editor can encounter an unknown resource before the drill is built. */
    minedItem?(resource: ItemRef): ItemRef | undefined;
}

/**
 * The items the build's inserters put into a chest: an inserter's filters, else what its source gives (a machine's
 * products, a belt's lanes, a chest's configured items), without an item that an infinity chest removes (a filter of
 * count 0). A chest of mixed items can give these on. The machines'
 * products and the belts' lanes are read through `view`: the registry's entities (config-registry.ts), or the
 * traits (entities/traits).
 */
export function itemsPutInto(config: Pick<Config, "inserters" | "chests" | "machines" | "drills" | "belts">, chest_id: number, view: PutIntoView): ItemRef[] {
    const items = new ItemSet();
    const silo = config.chests?.some(chest => chest.id === chest_id && chest.type === "rocket-silo");
    for (const inserter of config.inserters) {
        if (inserter.sink.type !== "chest" || inserter.sink.id !== chest_id) continue;
        if ((silo || inserter.filter_mode === "blacklist") && inserter.source.type === "belt") {
            beltPickupItemsOf(config, inserter).forEach(item => items.add(item));
            continue;
        }
        const source = inserter.source;
        const found = source.type === "chest" ? config.chests?.find(it => it.id === source.id) : undefined;
        if (inserter.filters && inserter.filters.length > 0) {
            const removed = found?.type === "infinity-chest" ? filterRowsOf(found).filter(row => row.request_count <= 0) : [];
            inserter.filters.filter(item => !removed.some(row => sameItem(row.item_name, item))).forEach(item => items.add(item));
            continue;
        }
        if (source.type === "machine") {
            view.machineOutputs(source.id).forEach(item => items.add(item));
        } else if (source.type === "belt") {
            // an empty lane ("") puts in no item
            view.beltItems(source.id).filter(item => item !== null).forEach(item => items.add(item));
        } else if (source.type === "chest") {
            const chest = found === undefined ? undefined : chestAsModelled(config, found);
            if (chest?.type === "buffer-chest") items.add(chest.item_filter);
            else if (chest?.type === "infinity-chest") filterRowsOf(chest).filter(row => row.request_count > 0).forEach(row => items.add(row.item_name));
            else if (chest !== undefined) (chest.contents ?? []).forEach(content => items.add(content.item));
        }
    }
    // a machine that places its results into the chest puts in every result of its recipe
    for (const machine of config.machines) {
        if (machine.result_target?.type === "chest" && machine.result_target.id === chest_id) {
            view.machineOutputs(machine.id).forEach(item => items.add(item));
        }
    }
    // a drill that drops into the chest puts in what it mines
    for (const drill of config.drills?.configs ?? []) {
        if (drill.target.type === "chest" && drill.target.id === chest_id) {
            const item = view.minedItem ? view.minedItem(drill.mined_item_name) : itemRef(FactorioDataService.getResourceOrThrow(drill.mined_item_name.name).minable.result, drill.mined_item_name.quality);
            if (item !== undefined) items.add(item);
        }
    }
    return Array.from(items);
}
