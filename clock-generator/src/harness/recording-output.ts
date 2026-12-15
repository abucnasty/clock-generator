import { itemRef, sameItem, type ItemRef } from "../data/item-ref";
import { RecordedInserter, Recording } from "../verification/recording";
import { Config } from "../config";
import { Machine } from "../entities";
import { isBeltBuffer, type BeltBufferConfig } from "../config/belt-buffer";

/** One complete window cycle of a recording: the samples from start (inclusive) to end (exclusive) */
export interface WindowCycleRange {
    start: number;
    end: number;
}

interface WindowCycleOutput extends WindowCycleRange {
    /** Items the output inserters dropped during the window cycle */
    items: number;
}

/**
 * Sample ranges of the complete window cycles in a series of recorded clock values. A window cycle starts where the
 * value falls below the previous sample's: the clock may count from 0 or from 1, so the wrap is the only sure sign.
 * The first sample starts a window cycle only when it holds the lowest value the clock reaches, and the last window cycle is
 * complete only when its last sample holds the highest, so a recording that begins or ends in the middle of a window cycle loses its ends.
 */
export function clockWindowCycles(values: number[]): WindowCycleRange[] {
    if (values.length === 0) {
        return [];
    }
    // not Math.min(...values): a long recording has more samples than a call takes arguments
    const lowest = values.reduce((least, value) => Math.min(least, value), Infinity);
    const highest = values.reduce((most, value) => Math.max(most, value), -Infinity);
    const starts: number[] = values[0] === lowest ? [0] : [];
    for (let i = 1; i < values.length; i++) {
        if (values[i] < values[i - 1]) {
            starts.push(i);
        }
    }
    const window_cycles: WindowCycleRange[] = [];
    for (let i = 0; i < starts.length; i++) {
        const next = starts[i + 1];
        if (next !== undefined) {
            window_cycles.push({ start: starts[i], end: next });
        } else if (values[values.length - 1] === highest) {
            window_cycles.push({ start: starts[i], end: values.length });
        }
    }
    return window_cycles;
}

/** The recipes of the config's machines that make the item: a cast recipe is named after the item, with "casting-" in front */
export function recipesMaking(config: Config, item: ItemRef): Set<string> {
    return new Set(config.machines.filter(machine => sameItem(Machine.fromConfig(machine, item).output.item_name, item)).map(machine => machine.recipe.name));
}

/**
 * The inserters that take the product out of the build: from a machine with one of the recipes into a chest or onto a
 * belt, or, where those put it into a container that other inserters take it from onto a belt or into a chest, those
 * (as the generator's output path, `outputPathOf`, has them). An infinity chest is a sink, not such a container.
 */
export function outputInserters(recording: Recording, recipes: Iterable<string>): RecordedInserter[] {
    const names = new Set(recipes);
    const making = new Set(recording.machines.filter(machine => names.has(machine.recipe)).map(machine => machine.id));
    const feeders = recording.inserters.filter(inserter =>
        inserter.source.type === "machine" && making.has(inserter.source.id) && inserter.sink.type !== "machine");
    const config = recording.config as { chests?: Record<string, { id: number; type: string }> | { id: number; type: string }[] };
    const chests = Object.values(config.chests ?? {});
    // an infinity chest that keeps what a belt pickup gives it is a container, not a sink (config/belt-buffer.ts)
    const feeds: BeltBufferConfig = {
        inserters: recording.config.inserters.map(inserter => ({ ...inserter, filters: inserter.filters?.map(name => itemRef(name)) })),
        belts: recording.config.belts.map(belt => ({ ...belt, lanes: belt.lanes.map(lane => ({ ingredient: lane.ingredient === "" ? null : itemRef(lane.ingredient) })) })),
    };
    const infinity = new Set(chests.filter(chest => chest.type === "infinity-chest" && !isBeltBuffer(feeds, chest)).map(chest => chest.id));
    const containers = new Set(feeders.filter(inserter => inserter.sink.type === "chest" && !infinity.has(inserter.sink.id)).map(inserter => inserter.sink.id));
    const takers = recording.inserters.filter(inserter =>
        inserter.source.type === "chest" && containers.has(inserter.source.id) && inserter.sink.type !== "machine");
    return takers.length > 0 ? takers : feeders;
}

/**
 * Items the output inserters of the recipes moved in each complete window cycle of a clocked recording. A drop is a
 * fall of an inserter's held count from one sample to the next; it is counted in the window cycle of the later sample, so
 * a drop on the window cycle boundary belongs to the window cycle that starts there. A partial drop into a full sink counts for
 * the items it did move.
 */
export function outputPerWindowCycle(recording: Recording, recipes: Iterable<string>): WindowCycleOutput[] {
    const inserters = outputInserters(recording, recipes);
    return clockWindowCycles(recording.clock?.values ?? []).map(window_cycle => {
        let items = 0;
        for (const inserter of inserters) {
            const held = inserter.samples.held_count;
            for (let i = Math.max(window_cycle.start, 1); i < window_cycle.end; i++) {
                if (held[i] < held[i - 1]) {
                    items += held[i - 1] - held[i];
                }
            }
        }
        return { ...window_cycle, items };
    });
}
