import { ChestType } from "../../common/entity-types";
import { ItemName } from "../../data";

/**
 * A chest the build puts its output into that nothing takes from and that has no room for it any more, where a run
 * ended: the clock cannot move the output while it stays full.
 */
export interface FullOutputChest {
    /** The chest's id in the config */
    chest_id: number;
    chest_type: ChestType;
    /** The chest as a player names it: "Chest 1", "Car 2" */
    name: string;
    item: ItemName;
    /** The game's name of the item, in lower case: "electromagnetic science pack" */
    item_label: string;
    /** What it held of the item, and the most it holds of it */
    held: number;
    capacity: number;
    /** The output inserters that drop into it, by number */
    inserter_ids: number[];
}
