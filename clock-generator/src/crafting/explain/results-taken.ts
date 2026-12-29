import { sameItem } from "../../data/item-ref";
import { type ItemRef } from "../../data/item-ref";
import { Entity, handSizeFor, Machine, ReadableEntityRegistry } from "../../entities";
import { StockRecording } from "../wake-ups/machine-stock";
import { machineNameOf } from "../names/machine-name";
import { textWords } from "../names/entity-name";

/** What the inserters that take the same results out of a machine's result target took over a span of a run */
export interface ResultTakersOutcome {
    items: ItemRef[];
    /** The items by their game names, as a sentence has them ("holmium ore"); absent from results made before they were kept */
    item_labels?: string[];
    inserter_ids: string[];
    /** What the machine's crafts in the span gave of the items, on average */
    expected_items: number;
    /** What the inserters dropped in the span */
    taken_items: number;
    /**
     * They took less than the crafts gave by more than a window cycle's worth and a hand each: what they leave grows, and the
     * container fills up in the end
     */
    short: boolean;
}

/** What was taken of a machine's results over a span of a run, and whether its container ever refused one */
export interface ResultsTaken {
    machine_id: string;
    /**
     * The machine by its kind and recipe, by their game names as a sentence has them (machine-name.ts): "recycler that makes
     * processing unit recycling"; absent from results made before it was kept
     */
    machine_name?: string;
    /** Ticks of the span after which a result waited in the machine's own output: its container had no room for it */
    waiting_ticks: number;
    takers: ResultTakersOutcome[];
}

interface ResultTakers {
    machine_id: string;
    machine_name?: string;
    /** `hands`: a hand of each inserter of the group, summed, the largest among its items */
    groups: { items: ItemRef[]; inserter_ids: string[]; hands: number; per_craft: number }[];
}

/** The result-taker inputs shared by the original span and a priced replay. */
export function resultTakersOf(registry: Pick<ReadableEntityRegistry, "getAll">): ResultTakers[] {
    const entities = registry.getAll();
    const machines = entities.filter(Entity.isMachine);
    const placing = machines.filter((machine): machine is Machine & { result_target: NonNullable<Machine["result_target"]> } =>
        machine.result_target?.type === "chest" && machine.metadata.places_results === true);
    const inserters = entities.filter(Entity.isInserter);
    const all_machines = machines.map(machine => ({ id: machine.entity_id.number, prototype: machine.metadata.prototype, recipe: machine.metadata.recipe.ref }));
    return placing.map(machine => {
        const takers = inserters.filter(inserter => inserter.source.entity_id.id === machine.result_target.id);
        const groups: ResultTakers["groups"] = [];
        for (const taker of takers) {
            const items = machine.outputs.map(output => output.item_name).filter(item => taker.filtered_items.has(item));
            const hand = Math.max(0, ...items.map(item => handSizeFor(taker, item)));
            const group = groups.find(group => group.items.length === items.length && group.items.every((item, at) => sameItem(item, items[at])));
            if (group !== undefined) {
                group.inserter_ids.push(taker.entity_id.id);
                group.hands += hand;
            } else {
                const per_craft = items.reduce((sum, item) => sum + machine.outputs.find(it => sameItem(it.item_name, item))!.amount_per_craft.toDecimal(), 0);
                groups.push({ items, inserter_ids: [taker.entity_id.id], hands: hand, per_craft });
            }
        }
        return { machine_id: machine.entity_id.id, machine_name: machineNameOf(machine.entity_id.number, all_machines), groups };
    });
}

/**
 * The results of each machine that places its results into a container, over the ticks `from_tick` to the end of a run:
 * whether they all went into the container, and whether the inserters that take each out kept up with what the crafts
 * gave, within what a window cycle gives and a hand each (a window takes a window cycle's worth once a window cycle, and a hand may wait
 * part full from one window to the next)
 */
export function resultsTakenOf(
    stock: StockRecording,
    takers: readonly ResultTakers[],
    from_tick: number,
    window_cycle_ticks: number,
): ResultsTaken[] {
    const held = new Map(stock.inserters.map(series => [series.inserter_id, series.held]));
    const dropped = (inserter_id: string) => {
        const series = held.get(inserter_id) ?? [];
        let sum = 0;
        for (let tick = Math.max(1, from_tick); tick < series.length; tick++) {
            if (series[tick] < series[tick - 1]) {
                sum += series[tick - 1] - series[tick];
            }
        }
        return sum;
    };
    return takers.flatMap(({ machine_id, machine_name, groups }) => {
        const series = stock.machines.find(it => it.machine_id === machine_id);
        if (series === undefined || series.crafts_started.length <= from_tick) {
            return [];
        }
        const last = series.crafts_started.length - 1;
        const crafts = series.crafts_started[last] - series.crafts_started[Math.max(0, from_tick - 1)];
        const ticks = last + 1 - from_tick;
        let waiting_ticks = 0;
        for (let tick = from_tick; tick <= last; tick++) {
            if (series.outputs.some(({ series }) => series[tick] > 0)) {
                waiting_ticks++;
            }
        }
        const outcomes = groups.map(group => {
            const expected_items = group.per_craft * crafts;
            const taken_items = group.inserter_ids.reduce((sum, id) => sum + dropped(id), 0);
            const per_window_cycle = ticks > 0 ? expected_items * window_cycle_ticks / ticks : 0;
            return {
                items: group.items, item_labels: group.items.map(item => textWords().item(item)),
                inserter_ids: group.inserter_ids, expected_items, taken_items,
                short: taken_items < expected_items - per_window_cycle - group.hands,
            };
        });
        return [{ machine_id, ...(machine_name !== undefined && { machine_name }), waiting_ticks, takers: outcomes }];
    });
}
