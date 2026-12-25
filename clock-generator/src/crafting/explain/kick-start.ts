import { type ItemRef } from "../../data/item-ref";
import { FactorioDataService } from "../../data";
import { directMachineStop } from "../../entities/drill/mining-drill-ext";

/**
 * Items of its own product a machine whose recipe makes its own ingredient (pentapod eggs) is asked to take when a staged
 * scaffold starts: a loop cannot start itself, so the scaffold's loop machines are seeded by hand, once (the harness asks
 * for 200). `overrides.kick_start_items` sets it. The game puts in only what the input takes from outside an inserter, the
 * larger of the item's stack and its automated insertion limit, + 64 (`kickStartTaken`).
 */
export const DEFAULT_KICK_START_ITEMS = 200;

/**
 * The seed a machine holds when `asked` of its looping ingredient, whose input has this automated insertion limit, is
 * put into it: what the game takes, at most the larger of the item's stack and the input's automated insertion limit, + 64 (`directMachineStop`;
 * Factorio, staged starts asking for 200: 84 pentapod eggs, stack 20 and limit 7, and 114 iron bacteria, stack
 * 50 and limit 28).
 */
export function kickStartTaken(item_name: ItemRef, automated_insertion_limit: number, asked: number): number {
    return Math.min(asked, directMachineStop(FactorioDataService.findItemOrThrow(item_name).stack_size, automated_insertion_limit));
}
