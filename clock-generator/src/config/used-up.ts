import { itemRef, ItemSet, sameItem, type ItemRef } from "../data/item-ref";
import { FactorioDataService } from "../data/factorio-data-service";
import { RocketSiloChest } from "../entities/chest/rocket-silo-chest";
import { inserterCarries, laneFactsOfConfig } from "../entities/traits/build-traits";
import { filterRowsOf } from "./belt-buffer";
import { feedsOf } from "./inserter-scope";
import { chestAsModelled } from "./modelled-chest";
import { recipeForItemTransfers } from "./output-transfer";
import type { Config } from "./schema";

/** A rocket silo that may fill: every cargo it gets without end, and those of them that the build does not show to be used up */
interface SiloThatMayFill { silo_id: number; cargo: ItemRef[]; unproven: ItemRef[] }

/** Whether a rocket silo of the build may fill (`silosThatMayFill`): no clock of the build is then called stable */
export const siloFillsWithUntakenCargo = (config: Config): boolean => silosThatMayFill(config).length > 0;

/**
 * The rocket silos that a drill fills, that get two cargoes or more without end, one of which `isUsedUp` cannot tell to be used up, and that the
 * target depends on. A cargo that stays takes the room of the other by weight, a little at each hand, until the silo is full
 * of it. No clock is then called stable: a run long enough to show it would take hours of game time. It is read off
 * the build: that an inserter can take the item to its use does not say that it keeps up.
 */
export function silosThatMayFill(config: Config): SiloThatMayFill[] {
    const drills = config.drills?.configs ?? [];
    return (config.chests ?? []).flatMap(silo => {
        const isSilo = (end: { type: string; id: number }) => end.type === "chest" && end.id === silo.id;
        if (silo.type !== "rocket-silo" || !drills.some(drill => isSilo(drill.target))) return [];
        // every item a source of the build gives without end
        const supplied = new ItemSet([...drills.map(drill => itemRef(FactorioDataService.getResourceOrThrow(drill.mined_item_name.name).minable.result, drill.mined_item_name.quality)),
            ...config.belts.flatMap(belt => belt.lanes.flatMap(lane => lane.ingredient ?? [])),
            ...config.machines.flatMap(machine => recipeForItemTransfers(machine.recipe).results.map(result => result.name)),
            ...(config.chests ?? []).flatMap(chest => chest.type === "infinity-chest" ? filterRowsOf(chest).map(row => row.item_name) : [])]);
        // an item that is too heavy for the rocket stays in the hand
        const cargo = [...supplied].filter(item => feedsOf(config, item, true).chestIsFed(silo.id) && RocketSiloChest.fromConfig(silo).getCapacity(item) > 0);
        // a single cargo takes no room from another
        if (cargo.length < 2) return [];
        const unproven = cargo.filter(item => !isUsedUp(config, item, silo.id));
        return unproven.length > 0 && targetDependsOn(config, silo.id) ? [{ silo_id: silo.id, cargo, unproven }] : [];
    });
}

/**
 * Whether an inserter puts the item straight from the chest to where it is used up: into an end that never fills
 * (`neverFills`), or into a machine that uses or burns it and does not stop, since the target needs the machine or since
 * inserters put its products straight into such an end. A longer way, over a belt or another container, does not count:
 * the build does not show whether the item gets stuck on it. The inserter must carry the item in the simulator
 * (`inserterCarries`): that its filters and its sink allow the item is not enough. So a clock that holds can be refused for such a way.
 */
function isUsedUp(config: Config, item: ItemRef, chest_id: number): boolean {
    const { reachesTarget } = waysOf(config);
    return config.inserters.some(({ source, sink }, index) => {
        if (source.type !== "chest" || source.id !== chest_id || !inserterCarries(config, index, item)) return false;
        if (sink.type !== "machine") return neverFills(config, sink, item);
        const machine = config.machines.find(({ id }) => id === sink.id);
        if (machine === undefined || reachesTarget(`machine:${sink.id}`)) return true;
        const { results, fluid_results } = recipeForItemTransfers(machine.recipe);
        return fluid_results.length === 0 && results.every(({ name }) => config.inserters.some((taker, place) => taker.source.type === "machine"
            && taker.source.id === sink.id && inserterCarries(config, place, name) && neverFills(config, taker.sink, name)));
    });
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

/** What anything at a chest or a machine gets to through the build, and the machines that make the target */
function waysOf(config: Config) {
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
    const targets = config.machines.filter(({ recipe }) => {
        const { ingredients, results, fluid_results } = recipeForItemTransfers(recipe);
        return (config.setpoint.counts === "destroyed" ? ingredients : [...results, ...fluid_results]).some(row => sameItem(row.name, config.setpoint.item));
    }).map(({ id }) => `machine:${id}`);
    return { reachesTarget: (from: string) => targets.some(target => reachedFrom(from).has(target)), reachedFrom };
}

/** Whether the target machines get anything through the chest, or stop with a machine whose items end up in it */
function targetDependsOn(config: Config, chest: number): boolean {
    const { reachesTarget, reachedFrom } = waysOf(config);
    const stops_with_it = config.machines.map(({ id }) => `machine:${id}`).filter(machine => reachedFrom(machine).has(`chest:${chest}`));
    return [`chest:${chest}`, ...stops_with_it].some(reachesTarget);
}
