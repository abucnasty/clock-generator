import { DEFAULT_DIRECT_MACHINE_STOP_MARGIN } from "../../common/rule-constants";
import type { MiningDrill } from "./mining-drill";
import type { Machine } from "../machine";
import type { Item } from "../../data";

/** The stock a drill can fill its machine to with the drill's configured margin. */
export function miningDrillMaxInsertion(
    drill: MiningDrill,
    sink_machine: Machine
): number {
    return directMachineInsertionLimit(drill.item, sink_machine, drill.stop_margin);
}

/** The stock a direct drop can fill its machine to. */
export function directMachineInsertionLimit(mined_item: Item, sink_machine: Machine, stop_margin?: number): number {
    const machine_input = sink_machine.inputs.getOrThrow(mined_item.name);
    return directMachineStop(mined_item.stack_size, machine_input.automated_insertion_limit.quantity, stop_margin);
}

/** The larger of the item's stack and the input's limit, plus the margin for the direct drop. */
export function directMachineStop(mined_item_stack_size: number, automated_insertion_limit: number, stop_margin = DEFAULT_DIRECT_MACHINE_STOP_MARGIN): number {
    return Math.max(mined_item_stack_size, automated_insertion_limit) + stop_margin;
}
