import { ItemSet, sameItem } from "../../data/item-ref";
import { type ItemRef } from "../../data/item-ref";
import type { Config } from "../../config/schema";
import { filterRowsOf, infinityBeltVerdict } from "../../config/belt-buffer";
import { Entity, EntityId } from "../../entities";
import { entityNameOf, type BuildToName, type EndToName } from "./entity-name";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";

/** Where an inserter's end is, as entity-name.ts names an inserter by it */
const endOf = (type: string): EndToName => type === "belt" || type === "machine" || type === "chest" ? type : "other";

/** What a chest holds as a text names it: a buffer chest's item, an infinity chest's stocked rows, or the one item a belt pickup gives an empty one */
function holdsOf(config: Config, chest: NonNullable<Config["chests"]>[number]): ItemRef[] {
    if (chest.type === "buffer-chest") return [chest.item_filter];
    if (chest.type !== "infinity-chest") return [];
    const verdict = infinityBeltVerdict(config, chest);
    return verdict?.kind === "buffer" ? [verdict.item] : filterRowsOf(chest).filter(it => it.request_count > 0).map(it => it.item_name);
}

/**
 * The belts, inserters, chests and drills of the config as a text names them (entity-name.ts). An inserter's items are the
 * items it carries as the entity has them: its filters, or what its source has of what its sink takes; those it takes from
 * a belt in the belt's lane order. Where the entities cannot be made from the config, only a whitelist names its carried items.
 */
export function buildToNameOf(config: Config): BuildToName {
    let carried = new Map<number, readonly ItemRef[]>();
    try {
        const registry = createEntityRegistryFromConfig(config);
        carried = new Map(registry.getAll().filter(Entity.isInserter).map(inserter => [inserter.entity_id.number, [...inserter.filtered_items]] as const));
    } catch {
        // Use explicit whitelist names when the build is unavailable.
    }
    const belts = config.belts.map(belt => ({ id: belt.id, lanes: belt.lanes.map(lane => lane.ingredient) }));
    const inserters = config.inserters.map((inserter, index) => {
        const id = inserter.id ?? index + 1;
        const whitelist = inserter.filter_mode === "blacklist" ? undefined : inserter.filters;
        const items = [...new ItemSet(carried.get(EntityId.forInserter(id).number) ?? whitelist ?? [])];
        const lanes = inserter.source.type === "belt" ? config.belts.find(belt => belt.id === inserter.source.id)?.lanes.map(lane => lane.ingredient) ?? [] : [];
        const place = (item: ItemRef) => lanes.some(entry => sameItem(entry, item)) ? lanes.findIndex(entry => sameItem(entry, item)) : lanes.length;
        return { id, from: endOf(inserter.source.type), to: endOf(inserter.sink.type), items: [...items].sort((a, b) => place(a) - place(b)) };
    });
    const chests = (config.chests ?? []).map(chest => ({ id: chest.id, kind: chest.type, holds: holdsOf(config, chest) }));
    const drills = (config.drills?.configs ?? []).map(drill => ({ id: drill.id, mines: drill.mined_item_name }));
    return { belts, inserters, chests, drills };
}

/**
 * The names a sentence gives each belt, inserter, chest and drill of the config, by entity id ("inserter:3"), without "the",
 * in the words textWords decides (entity-name.ts). Carried to why no clock is stable, which the site works out without the
 * game data.
 */
export function entityNamesInSentence(config: Config): Record<string, string> {
    const build = buildToNameOf(config);
    const ids = [...build.belts.map(it => `belt:${it.id}`), ...build.inserters.map(it => `inserter:${it.id}`),
        ...build.chests.map(it => `chest:${it.id}`), ...build.drills.map(it => `drill:${it.id}`)];
    return Object.fromEntries(ids.flatMap(id => {
        const name = entityNameOf(id, build);
        return name === undefined || /^(belt|inserter|chest|drill) \d/.test(name) ? [] : [[id, name] as const];
    }));
}
