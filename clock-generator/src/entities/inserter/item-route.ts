import type { ItemRef } from "../../data/item-ref";

/** An inserter as a step of an item's way through the build */
export interface ItemStep {
    readonly id: string;
    /** The ids of its ends, "machine:1", "chest:2", "belt:3" */
    readonly source: string;
    readonly sink: string;
    carries(item: ItemRef): boolean;
    /** Whether what inserter `id` drops on another belt reaches its pickup through splitters */
    fedThroughSplitters(id: string, item: ItemRef): boolean;
}

/** Whether a machine of the build gets `item` from where `from` puts it: straight, out of a container or off a belt, over any number of steps */
export function reachesMachine(from: ItemStep, item: ItemRef, steps: readonly ItemStep[]): boolean {
    const reached = new Set([from.id]);
    const queue = [from];
    for (const dropping of queue) {
        if (dropping.sink.startsWith("machine:")) return true;
        for (const next of steps) {
            if (reached.has(next.id) || !next.carries(item)) continue;
            if (next.source !== dropping.sink && !next.fedThroughSplitters(dropping.id, item)) continue;
            reached.add(next.id);
            queue.push(next);
        }
    }
    return false;
}
