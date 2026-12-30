import { isItemRef, sameItem, type ItemRef } from "../data/item-ref";
import { RocketSiloChest } from "../entities/chest/rocket-silo-chest";
import { SlotContainer } from "../entities/chest/slot-container";
import { inserterMoves, laneFactsOfConfig } from "../entities/traits/build-traits";
import { itemsChestMayHold } from "./may-hold";
import { filtersExclude } from "./inserter-filters";
import { chestAsModelled } from "./modelled-chest";
import { outputInserterAcceptsItem, recipeForItemTransfers } from "./output-transfer";
import type { Config, SlotContainerConfig } from "./schema";
import { sharedRoomOf, type ContainerRoom, type SharedRoom } from "./shared-room";
import { burns, machineFuelOf } from "./supplied-fuel";

/**
 * A container that may fill: every item it may get, those that nothing takes out (`untakenItems`) and, where there is none in
 * a rocket silo that a drill fills, those that the build does not show to be used up
 */
interface ContainerThatMayFill { type: "rocket-silo" | SlotContainerConfig["type"]; id: number; cargo: ItemRef[]; untaken: ItemRef[]; unproven: ItemRef[] }

/** Whether a container of the build may fill (`containersThatMayFill`): no clock of the build is then called stable */
export const aContainerMayFill = (config: Config): boolean => containersThatMayFill(config).length > 0;

/**
 * The rocket silos, cars, tanks and cargo wagons that the target depends on and that may get two items or more
 * (`itemsChestMayHold`), one of which stays and can take the room of another (`sharedRoomOf`): nothing takes it out
 * (`untakenItems`), or a drill fills a silo and `isUsedUp` cannot tell it to be used up. In a silo, what stays takes the room
 * of the other by weight, a little at each hand, until the silo is full of it. In a slot container an item keeps the slot it
 * lies in: the build can run on until that item stops for a while and loses the slot. So the rule for drills is the silo's
 * alone: a car whose items are all taken out is left to the disturbance trials. A stock that is too small to fill the
 * container counts too: the rule does not weigh it. No clock is then called stable: a run long enough to show it would take
 * hours of game time. It is read off the build: that an inserter can take the item to its use does not say that it keeps up.
 */
export function containersThatMayFill(config: Config): ContainerThatMayFill[] {
    const drills = config.drills?.configs ?? [];
    return (config.chests ?? []).flatMap(row => {
        // a buffer chest holds one item, and an infinity chest never fills, nor a rocket silo whose cargo is taken out continuously
        if (row.type === "infinity-chest" || row.type === "buffer-chest" || (row.type === "rocket-silo" && row.remove_cargo === true)) return [];
        const container = row.type === "rocket-silo" ? RocketSiloChest.fromConfig(row) : SlotContainer.fromConfig(row);
        // an item that is too heavy for the rocket stays in the hand
        const cargo = itemsChestMayHold(config, row.id).filter(item => container.getCapacity(item) > 0);
        const room = sharedRoomOf(cargo, roomOf(container));
        if (room === null) return [];
        const untaken = untakenItems(config, container, room);
        const drilled = row.type === "rocket-silo" && drills.some(({ target }) => target.type === "chest" && target.id === row.id);
        const unproven = untaken.length === 0 && drilled ? cargo.filter(item => !isUsedUp(config, item, row.id)) : [];
        return untaken.length + unproven.length > 0 && targetDependsOn(config, row.id) ? [{ type: row.type, id: row.id, cargo, untaken, unproven }] : [];
    });
}

/** A rocket lifts any cargo and keeps room for none; a free slot takes any item, and a filtered one keeps room for its own */
const roomOf = (container: RocketSiloChest | SlotContainer): ContainerRoom => container instanceof RocketSiloChest ? { free: true, kept_for: [] }
    : { free: container.slot_filters.some(filter => filter === null), kept_for: container.slot_filters.filter(isItemRef) };

/**
 * The items that no inserter takes out of the container, where one takes another item that has no room once they fill it. A
 * container that nothing empties, or that only collects the item of the setpoint beside what passes through it, is the end of
 * the line, and has none. Nor is an item one that gets into it only because another item spoils: nobody brings it, and in the
 * simulator no item spoils.
 */
function untakenItems(config: Config, container: RocketSiloChest | SlotContainer, { can_fill, without_room }: SharedRoom): ItemRef[] {
    const id = container.entity_id.number;
    const takers = config.inserters.filter(({ source }) => source.type === "chest" && source.id === id);
    // an ingredient of a silo's own recipe goes into its input slots, not into the rocket
    const isLoaded = (item: ItemRef) => !(container instanceof RocketSiloChest && container.toInput(item));
    const isTaken = (item: ItemRef) => takers.some(taker => mayTake(config, taker, item));
    if (!without_room.some(item => isLoaded(item) && isTaken(item))) return [];
    const left = can_fill.filter(item => isLoaded(item) && !isTaken(item) && !sameItem(item, config.setpoint.item));
    if (left.length === 0) return left;
    const supplied = itemsChestMayHold(config, id, false);
    return left.filter(item => supplied.some(other => sameItem(other, item)));
}

/**
 * Whether the user has set the inserter up so that it can take the item, whatever the simulator gives it (`inserterMoves`). In
 * doubt it can: an infinity chest keeps what no row of it names, and a machine burns each fuel of its burner in the game.
 */
function mayTake(config: Config, inserter: Config["inserters"][number], item: ItemRef): boolean {
    const { sink } = inserter;
    if (filtersExclude(inserter, item)) return false;
    return outputInserterAcceptsItem(inserter, item, config) !== false
        || (sink.type === "chest" && config.chests?.some(({ id, type }) => id === sink.id && type === "infinity-chest") === true)
        || (sink.type === "machine" && config.machines.some(machine => machine.id === sink.id && burns(machine, item)));
}

/**
 * Whether an inserter puts the item straight from the chest to where it is used up: into an end that never fills
 * (`neverFills`), or into a machine that waits for nothing else, neither another ingredient nor a fuel, and whose every
 * product goes straight into such an end. A longer way, over a belt, another container or another machine, does not count:
 * the build does not show whether the item or a product gets stuck on it. The inserter must move the item in the simulator
 * (`inserterMoves`): that its filters and its sink allow the item is not enough. Nor may a clock keep the way off, as it does
 * for a machine that the target does not need (`runsInEveryClock`). So a clock that holds can be refused.
 */
function isUsedUp(config: Config, item: ItemRef, chest_id: number): boolean {
    return config.inserters.some(({ source, sink }, index) => {
        if (source.type !== "chest" || source.id !== chest_id || !inserterMoves(config, index, item)) return false;
        if (sink.type !== "machine") return neverFills(config, sink, item) && (isSetByUser(config, index) || !leadsToTarget(config, sink, item));
        const machine = config.machines.find(({ id }) => id === sink.id);
        if (machine === undefined) return false;
        const { ingredients, fluid_ingredients, results, fluid_results } = recipeForItemTransfers(machine.recipe);
        const fuel = machineFuelOf(machine, config);
        const runs = (place: number) => isSetByUser(config, place) || runsInEveryClock(config, sink.id, item, chest_id);
        return runs(index) && [...ingredients.map(({ name }) => name), ...(fuel ? [fuel] : [])].every(needed => sameItem(needed, item))
            && fluid_ingredients.length === 0 && fluid_results.length === 0
            && results.every(({ name }) => config.inserters.some((taker, place) => taker.source.type === "machine"
                && taker.source.id === sink.id && inserterMoves(config, place, name) && runs(place) && neverFills(config, taker.sink, name)));
    });
}

/** Whether the user gives the inserter an enable control of its own: a clock keeps it also where it serves an unneeded machine */
const isSetByUser = (config: Config, index: number): boolean => ![undefined, "AUTO"].includes(config.inserters[index].overrides?.enable_control?.mode);

/**
 * Whether every clock of the build runs a machine that takes the item from the chest. A clock keeps off a target machine that
 * the setpoint does not need, and what feeds only such machines (the core's planning/unused_machines.rs). So the machine leads to no
 * target machine, or all of them take the item from the chest: one of them runs.
 */
function runsInEveryClock(config: Config, machine_id: number, item: ItemRef, chest_id: number): boolean {
    const targets = targetMachinesOf(config);
    return targets.some(({ id }) => id === machine_id)
        ? targets.every(({ id }) => config.inserters.some(({ source, sink }, index) => source.type === "chest" && source.id === chest_id
            && sink.type === "machine" && sink.id === id && inserterMoves(config, index, item)))
        : !leadsToTarget(config, { type: "machine", id: machine_id }, item);
}

/** Whether the item, put there, or what machines make of it gets into a target machine, by inserters and over any number of steps */
function leadsToTarget(config: Config, from: { type: string; id: number }, given: ItemRef): boolean {
    const targets = new Set(targetMachinesOf(config).map(({ id }) => id));
    const steps = [{ end: from, item: given }], seen = new Set<string>();
    for (const { end, item } of steps) {
        const key = `${end.type}:${end.id}:${item.name}:${item.quality}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const machine = end.type === "machine" ? config.machines.find(({ id }) => id === end.id) : undefined;
        if (machine !== undefined) {
            const { ingredients, results } = recipeForItemTransfers(machine.recipe), fuel = machineFuelOf(machine, config);
            if (![...ingredients.map(({ name }) => name), ...(fuel ? [fuel] : [])].some(needed => sameItem(needed, item))) continue;
            if (targets.has(machine.id)) return true;
            for (const { name } of results) {
                if (machine.result_target !== undefined) steps.push({ end: machine.result_target, item: name });
                for (const inserter of config.inserters) if (inserter.source.type === "machine" && inserter.source.id === machine.id && !filtersExclude(inserter, name)) steps.push({ end: inserter.sink, item: name });
            }
        } else for (const inserter of config.inserters) {
            const { source, sink } = inserter;
            if (((source.type === end.type && source.id === end.id) || (end.type === "belt" && source.type === "belt" && source.splitter_feeds?.some(({ belt }) => belt === end.id)))
                && !filtersExclude(inserter, item)) steps.push({ end: sink, item });
        }
    }
    return false;
}

/**
 * Whether what an inserter puts there goes on for good: into an infinity chest, or onto a belt where each lane that the item
 * can land on has an infinite end (`laneFactsOfConfig`). An unknown end does not show it, nor does a lane that states no end
 * on a belt that an inserter takes from.
 */
function neverFills(config: Config, sink: Config["inserters"][number]["sink"], item: ItemRef): boolean {
    if (sink.type === "chest") return config.chests?.some(chest => chest.id === sink.id && chestAsModelled(config, chest).type === "infinity-chest") === true;
    const belt = sink.type === "belt" && config.belts.find(({ id }) => id === sink.id);
    if (!belt) return false;
    const lane_of_drop = sink.type === "belt" ? sink.drop?.lane : undefined;
    const lanes = belt.lanes.map((lane, index) => ({ lane, number: index + 1 as 1 | 2 }));
    const listed = lanes.filter(({ lane, number }) => lane_of_drop === undefined ? sameItem(lane.ingredient, item) : number === lane_of_drop);
    const taken = config.inserters.some(({ source }) => source.type === "belt" && (source.id === belt.id || source.splitter_feeds?.some(feed => feed.belt === belt.id)));
    const facts = laneFactsOfConfig(config);
    return (listed.length > 0 ? listed : lanes).every(({ lane, number }) => facts.of(belt.id, number).lane_end.kind === "infinite"
        && (!taken || lane.lane_end !== undefined || ("consumption_per_second" in lane && lane.consumption_per_second !== undefined)));
}

/**
 * The pairs of machines, by id, of which the first makes a fluid that the second uses. The pipes tell whether they are
 * joined where the import read them for both; any other pair counts as joined, since nothing shows that it is not.
 */
function pipesOf({ machines, fluid_topology }: Config): [maker: number, user: number][] {
    const rows = machines.map(({ id, recipe }) => {
        const { fluid_ingredients, fluid_results } = recipeForItemTransfers(recipe);
        // a row for another recipe is older than the machine's recipe of now
        const boxes = fluid_topology?.machines.find(row => row.machine_id === id && row.recipe === recipe.name)?.boxes;
        return { id, uses: new Set(fluid_ingredients.map(row => row.name.name)), makes: fluid_results.map(row => row.name.name), boxes };
    });
    return rows.flatMap(maker => rows.filter(user => maker.makes.some(fluid => user.uses.has(fluid)) && (!maker.boxes || !user.boxes
        || maker.boxes.some(out => out.role === "output" && user.boxes!.some(into => into.role === "input" && into.system === out.system))))
        .map((user): [number, number] => [maker.id, user.id]));
}

/** The machines that make the target item, or that destroy it where the setpoint counts that */
const targetMachinesOf = (config: Config): Config["machines"] => config.machines.filter(({ recipe }) => {
    const { ingredients, results, fluid_results } = recipeForItemTransfers(recipe);
    return (config.setpoint.counts === "destroyed" ? ingredients : [...results, ...fluid_results]).some(row => sameItem(row.name, config.setpoint.item));
});

/** Whether the target machines get anything through the chest, or stop with a machine whose items end up in it */
function targetDependsOn(config: Config, chest: number): boolean {
    const key = ({ type, id }: { type: string; id: number }) => `${type}:${id}`;
    const moves = [...config.inserters.map(({ source, sink }) => [key(source), key(sink)]),
        ...config.machines.flatMap(({ id, result_target }) => result_target === undefined ? [] : [[`machine:${id}`, key(result_target)]]),
        // the clock counts items that go from one belt to another through a splitter
        ...config.inserters.flatMap(({ source }) => source.type !== "belt" ? [] : (source.splitter_feeds ?? []).map(({ belt }) => [`belt:${belt}`, key(source)])),
        ...pipesOf(config).map(([maker, user]) => [`machine:${maker}`, `machine:${user}`])];
    const reachedFrom = (from: string): Set<string> => {
        const reached = new Set([from]);
        for (const at of reached) for (const [source, sink] of moves) if (source === at) reached.add(sink);
        return reached;
    };
    const targets = targetMachinesOf(config).map(({ id }) => `machine:${id}`);
    const stops_with_it = config.machines.map(({ id }) => `machine:${id}`).filter(machine => reachedFrom(machine).has(`chest:${chest}`));
    return [`chest:${chest}`, ...stops_with_it].some(from => targets.some(target => reachedFrom(from).has(target)));
}
