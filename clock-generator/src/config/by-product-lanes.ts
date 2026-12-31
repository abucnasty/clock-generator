import { ItemSet, itemRef, sameItem, sameRecipe, type ItemRef, type RecipeRef } from "../data/item-ref";
import { FactorioDataService } from "../data/factorio-data-service";
import { BeltStrategy } from "../common/entity-types";
import { lanesOf } from "../entities/belt/belt";
import { Chest } from "../entities/chest/chest";
import { itemsPutInto } from "../entities/chest/items-put-into";
import { carriedItems } from "../entities/inserter/inserter";
import { reachesMachine, type ItemStep } from "../entities/inserter/item-route";
import { RecipeMetadata, recipeWithItemQuality } from "../entities/machine/recipe/recipe-metadata";
import { chestAsModelled } from "./modelled-chest";
import type { BeltConfig, Config } from "./schema";
import type { MachineConfiguration } from "./schema-entities";
import { machineFuelOf } from "./supplied-fuel";
import { splitterFeedCounts } from "./splitter-feeds";
import { secondarySetpointOf } from "./stated-lane";

type BuildEntities = Pick<Config, "machines" | "inserters" | "belts" | "chests" | "drills">;

/** What a machine takes in and makes, fluids too; `items` are its item results, the main one first. Nothing for a recipe that cannot be read */
function machineFlows(machine: MachineConfiguration, build: BuildEntities): { takes: ItemRef[]; makes: ItemRef[]; items: ItemRef[] } {
    try {
        const source = FactorioDataService.findRecipeOrThrow(machine.recipe);
        const recipe = recipeWithItemQuality(source, machine.recipe.quality);
        const fuel = machineFuelOf(machine, build);
        return {
            takes: [...recipe.ingredients, ...source.fluid_ingredients].map(it => it.name).concat(fuel ?? []),
            makes: [...recipe.results, ...source.fluid_results].map(it => it.name),
            items: recipe.results.length === 0 ? [] : RecipeMetadata.fromConfig(machine).outputs.map(it => it.name),
        };
    } catch {
        return { takes: [], makes: [], items: [] };
    }
}

/** The sink of the inserter at `index` of the build, as splitterFeedCounts names it ("belt:3"), or undefined for a machine or chest */
function feederSinkOf(build: BuildEntities, index: number): string | undefined {
    const feeder = build.inserters[index];
    return feeder?.sink.type === "belt" ? `belt:${feeder.sink.id}` : undefined;
}

/**
 * Source of truth: whether an item that inserters put onto a belt of the build is a by-product, which raises no demand.
 * All of these hold:
 * 1. Every inserter that puts it there takes it straight from a machine and carries only by-products of that machine:
 *    items it makes beside its main result that no machine of the build takes in, but for machines of the same recipe that
 *    get none of it off the belt. The planners leave exactly these inserters out of the plan (`isByProductOnlyInserter`).
 * 2. Each of these machines also makes another item that is needed: the setpoint's item (made or destroyed), or one that
 *    machines of the build use, over any number of steps, to make it.
 * The rate of the lane plays no part.
 */
export function byProductRuleOf(build: BuildEntities, setpoint_item: ItemRef): (belt_id: number, item: ItemRef) => boolean {
    const flows = new Map(build.machines.map(machine => [machine.id, machineFlows(machine, build)] as const));
    const machines = [...flows.values()];
    const takersOf = (item: ItemRef) => build.machines.filter(machine => flows.get(machine.id)!.takes.some(taken => sameItem(taken, item)));
    const steps = build.inserters.map(({ source, sink, filters, filter_mode }, index): ItemStep => ({
        id: `${index}`, source: `${source.type}:${source.id}`, sink: `${sink.type}:${sink.id}`,
        carries: item => filters?.length ? filters.some(filter => sameItem(filter, item)) !== (filter_mode === "blacklist")
            : sink.type !== "machine" || takersOf(item).some(machine => machine.id === sink.id),
        fedThroughSplitters: (id, item) => source.type === "belt" && source.splitter_feeds?.some(feed =>
            feed.inserter === (build.inserters[Number(id)].id ?? Number(id) + 1) && sameItem(feed.item, item)
            && splitterFeedCounts(feed, source.id, build.belts.find(belt => belt.id === source.id)?.lanes.map(lane => lane.ingredient) ?? [],
                feederSinkOf(build, Number(id)))) === true,
    }));
    const isSupply = (index: number, recipe: RecipeRef, item: ItemRef): boolean => {
        const takers = takersOf(item);
        return takers.some(machine => !sameRecipe(machine.recipe, recipe)) || takers.length > 0 && reachesMachine(steps[index], item, steps);
    };
    const needed = new ItemSet([setpoint_item]);
    for (let before = 0; before !== needed.size;) {
        before = needed.size;
        for (const machine of machines) if (machine.makes.some(item => needed.has(item))) machine.takes.forEach(item => needed.add(item));
    }
    const machineOutputs = (id: number) => flows.get(id)?.items ?? [];
    const laneItems = (id: number) => build.belts.find(belt => belt.id === id)?.lanes.map(lane => lane.ingredient) ?? [];
    const view = {
        beltLanes: (id: number) => build.belts.filter(belt => belt.id === id).flatMap(lanesOf),
        machineOutputs,
        machineInputs: () => [],
        chestGives: (id: number) => (build.chests ?? []).filter(chest => chest.id === id).flatMap(chest =>
            [...Chest.fromConfig(chestAsModelled(build, chest), itemsPutInto(build, id, { machineOutputs, beltItems: laneItems })).getItemFilters()]),
        chestAccepts: () => true,
        chestIsSilo: () => false,
    };
    return (belt_id, item) => {
        try {
            // a drill puts what it mines onto the belt, and nothing takes that from a machine
            if (build.drills?.configs.some(({ target, mined_item_name: ore }) => target.type === "belt" && target.id === belt_id
                && sameItem(itemRef(FactorioDataService.getResourceOrThrow(ore.name).minable.result, ore.quality), item))) return false;
            const fillers = build.inserters.flatMap((inserter, index) => inserter.sink.type === "belt" && inserter.sink.id === belt_id
                ? [{ index, source: inserter.source, carried: carriedItems(inserter, view) }] : []).filter(filler => filler.carried.has(item));
            return fillers.length > 0 && fillers.every(({ index, source, carried }) => {
                const recipe = build.machines.find(it => source.type === "machine" && it.id === source.id)?.recipe;
                const machine = source.type === "machine" ? flows.get(source.id) : undefined;
                return machine !== undefined && recipe !== undefined && machine.makes.some(other => !sameItem(other, item) && needed.has(other))
                    && [...carried].every(it => machine.items.slice(1).some(by_product => sameItem(by_product, it)) && !isSupply(index, recipe, it));
            });
        } catch {
            // a draft that the checks of the build refuse
            return false;
        }
    };
}

const statesRate = (lane: BeltConfig["lanes"][number]): boolean => secondarySetpointOf(lane) !== undefined;
const hasRate = (config: Pick<Config, "belts">): boolean => config.belts.some(belt => belt.lanes.some(statesRate));

/**
 * The build as the engine reads it: a by-product's lane that states a rate (`byProductRuleOf`) has none and an infinite
 * end, and its belt has the normal strategy where no rate is left on it. The same object where there is no such lane. Every
 * reader of the rates and of the strategy reads them from here. What is saved, shown or compared of the build keeps the rate.
 */
export function withByProductLanes<C extends Config>(config: C): C {
    if ("rates_are_demands" in config || !hasRate(config) || !config.setpoint.item) return config;
    let changed = false;
    const isByProduct = byProductRuleOf(config, config.setpoint.item);
    const belts = config.belts.map(belt => {
        const lanes = belt.lanes.map(lane => {
            if (!statesRate(lane) || lane.ingredient === null || !isByProduct(belt.id, lane.ingredient)) return lane;
            const { consumption_per_second: _rate, ...rest } = lane as typeof lane & { consumption_per_second?: number };
            return { ...rest, lane_end: { kind: "infinite" } };
        });
        if (lanes.every((lane, index) => lane === belt.lanes[index])) return belt;
        changed = true;
        const read = { ...belt, lanes } as BeltConfig;
        return read.lanes.some(statesRate) ? read : { ...read, strategy: BeltStrategy.NORMAL } as BeltConfig;
    });
    return changed ? { ...config, belts } : config;
}

/** A build that parts were taken out of, whose rates are all demands: a plain field, so that the keys and copies of the build keep it. Only the engine sees it */
type RatedPart = { rates_are_demands?: true };

/** `part`, taken out of a build whose lanes were read (`withByProductLanes`): marked where a rate would read as a by-product's without what was left out */
export function withDemandsKept<C extends Config>(part: C): C {
    return withByProductLanes(part) === part ? part : { ...part, rates_are_demands: true };
}

/** The build without the mark of `withDemandsKept`, which the core does not know; the same object where it has none */
export function withoutDemandsMark(config: Config): Config {
    if (!("rates_are_demands" in config)) return config;
    const { rates_are_demands: _mark, ...build } = config as Config & RatedPart;
    return build;
}
