import { sameItem, type ItemRef } from "../data/item-ref";
import { chestAsModelled } from "./modelled-chest";
import { FactorioDataService } from "../data/factorio-data-service";
import { RocketSiloChest } from "../entities/chest/rocket-silo-chest";
import { outputInserterAcceptsItem } from "./output-transfer";
import type { BeltConfig, ChestConfig, Config } from "./schema";

/**
 * Whether the item, taken out of the chest, can get to a machine that uses or burns it, or to an end that never fills: an
 * infinity chest, or a lane that goes on. Any other container fills up unless an inserter takes the item on from there
 * (`letsThrough`), and so does a lane that is a dead end. A lane that states no end is one where an inserter takes the item, as `lane_end`
 * has it. One that states an unknown end counts as going on. `endless` gives the items that a container gets without end.
 */
export function isUsedUp(config: Config, item: ItemRef, chest_id: number, endless: (chest_id: number) => ItemRef[]): boolean {
    const reached = new Set([`chest:${chest_id}`]);
    /** Whether the item never fills the end it is put into; one that fills is followed from there */
    const goesOn = ({ type, id }: { type: string; id: number }, drop_lane?: 1 | 2): boolean => {
        if (type === "machine") return true;
        const chest = type === "chest" && config.chests?.find(it => it.id === id), belt = type === "belt" && config.belts.find(it => it.id === id);
        if (chest && chestAsModelled(config, chest).type === "infinity-chest") return true;
        if (!chest || letsThrough(config, chest, item, endless)) reached.add(`${type}:${id}`);
        return belt ? laneGoesOn(config, belt, item, drop_lane) : false;
    };
    for (const at of reached) for (const inserter of config.inserters) {
        const { source, sink } = inserter;
        if (`${source.type}:${source.id}` === at && outputInserterAcceptsItem(inserter, item, config) !== false && goesOn(sink, sink.type === "belt" ? sink.drop?.lane : undefined)) return true;
        // an inserter behind a splitter takes from another belt than the one the item was put on
        if (splitterFeeds(inserter, at, item) && goesOn(source)) return true;
    }
    return false;
}

/**
 * Whether the item can get into the container and out again for good: not where other items that no inserter takes out of
 * it hold each slot from the start, or come without end, and not in the input slots of a silo.
 */
function letsThrough(config: Config, chest: ChestConfig, item: ItemRef, endless: (chest_id: number) => ItemRef[]): boolean {
    if (chest.type === "buffer-chest" || chest.type === "infinity-chest") return true;
    const stays = (other: ItemRef) => !sameItem(other, item) && !config.inserters.some(inserter =>
        inserter.source.type === "chest" && inserter.source.id === chest.id && outputInserterAcceptsItem(inserter, other, config) !== false);
    const fills = endless(chest.id).some(stays);
    if (chest.type === "rocket-silo") return !fills && !RocketSiloChest.fromConfig(chest).toInput(item);
    const slots = FactorioDataService.containerSlots(chest.type, ("quality" in chest ? chest.quality : undefined) ?? "normal");
    return Array.from({ length: slots }, (_, index) => index + 1).some(slot => {
        const filter = chest.slot_filters?.find(row => row.slot === slot);
        return (filter ? sameItem(filter.item, item) : !fills) && !chest.contents?.some(row => row.slot === slot && row.count > 0 && stays(row.item));
    });
}

/** Whether a splitter brings the item from the belt (its key) to the belt the inserter takes from */
const splitterFeeds = ({ source }: Config["inserters"][number], from: string, item: ItemRef): boolean =>
    source.type === "belt" && source.splitter_feeds?.some(feed => `belt:${feed.belt}` === from && sameItem(feed.item, item)) === true;

/** Whether a lane of the belt that the item can land on takes it away: the lane of the drop, else each that lists the item, else both */
function laneGoesOn(config: Config, belt: BeltConfig, item: ItemRef, drop_lane?: 1 | 2): boolean {
    const listed = belt.lanes.filter((lane, index) => drop_lane === undefined ? sameItem(lane.ingredient, item) : index + 1 === drop_lane);
    const taken = config.inserters.some(inserter => splitterFeeds(inserter, `belt:${belt.id}`, item) || (inserter.source.type === "belt" && inserter.source.id === belt.id
        && outputInserterAcceptsItem(inserter, item, config) !== false));
    return (listed.length > 0 ? listed : belt.lanes).some(lane => lane.lane_end ? lane.lane_end.kind !== "dead_end" : ("consumption_per_second" in lane && lane.consumption_per_second !== undefined) || !taken);
}
