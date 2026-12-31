import { ItemSet } from "../../data/item-ref";
import { laneEndsBeforePickup } from "../../common/belt-pickup-layout";
import { ItemMap, itemRef, type ItemRef } from "../../data/item-ref";
import { machinePlacesResults } from "../../config/machine-prototype";
import { feedersFromOutside } from "../../config/outside-supply";
import { withGameSpeeds } from "../../config/game-speeds";
import { withBurnedFuels } from "../../config/supplied-fuel";
import { chestAsModelled } from "../../config/modelled-chest";
import { BeltConfig, ChestConfig, Config } from "../../config/schema";
import { InserterConfig, MachineConfiguration, MiningDrillConfig } from "../../config";
import { FactorioDataService } from "../../data";
import { ProductivityPercent } from "../../data-types/productivity-percent";
import { Lane, lanesOf } from "../belt/belt";
import { BeltSpeed } from "../belt/belt-speed";
import { BeltStackSize } from "../belt/belt-stack-size";
import { Chest } from "../chest/chest";
import { itemsPutInto, PutIntoView } from "../chest/items-put-into";
import { drillCraftingRate } from "../drill/mining-drill";
import { EntityId } from "../entity-id";
import { EntityType } from "../entity-type";
import { carriedItems, inserterEndItems, InserterEndView, inserterHands, inserterKindOf } from "../inserter/inserter";
import { configuredHandSize } from "../inserter/metadata/inserter-spec";
import { machineCraftingRate, machineInputOf, mainProductOf } from "../machine/machine";
import { RecipeMetadata } from "../machine/recipe";
import { OverloadMultiplier } from "../machine/traits/overload-multiplier";
import { drillEnergy, EnergyTrait, machineEnergy } from "./energy";
import { HandTrait, inserterHand } from "./hand";
import { InputLimitsTrait, machineInputLimits } from "./input-limits";
import { beltLanesOfFacts, laneKey, LaneTrait } from "./lane";
import { LaneFactsOfBuild, laneFactsOf } from "./lane-facts";
import { LaneRolesOfBuild, laneRolesOf } from "./lane-role";
import { LoopTrait, machineLoop } from "./loop";
import { ingredientsStopAt, machineOutputBlock, OutputBlockTrait } from "./output-block";
import { drillPlacement, machinePlacement, PlacementTarget, PlacementTrait } from "./placement";
import { drillProduction, machineProduction, ProductionTrait } from "./production";
import { recipeSelectionOf, RecipeSelectionTrait } from "./recipe-selection";
import { SpoilageTrait, spoilageOf } from "./spoilage";
import { chestStorage, StorageTrait } from "./storage";
import { inserterThroughput, ThroughputTrait } from "./throughput";
import { inserterTiming, TimingTrait } from "./timing";
import { drillYield, machineYield, YieldTrait } from "./yield";

/** A crafting machine's traits */
export interface MachineTraits {
    readonly kind: "machine";
    readonly entity: string;
    readonly production: ProductionTrait;
    readonly yield: YieldTrait;
    readonly input_limits: InputLimitsTrait;
    readonly output_block: OutputBlockTrait;
    readonly recipe_selection: RecipeSelectionTrait;
    /** Only for a machine that places its results itself */
    readonly placement: PlacementTrait | null;
    readonly energy: EnergyTrait;
    readonly spoilage: SpoilageTrait;
    readonly loop: LoopTrait;
}

export interface DrillTraits {
    readonly kind: "drill";
    readonly entity: string;
    readonly production: ProductionTrait;
    readonly yield: YieldTrait;
    readonly placement: PlacementTrait;
    readonly energy: EnergyTrait;
}

export interface InserterTraits {
    readonly kind: "inserter";
    readonly entity: string;
    readonly hand: HandTrait;
    readonly timing: TimingTrait;
    readonly throughput: ThroughputTrait;
    readonly spoilage: SpoilageTrait;
}

/** One lane of a belt: a node of its own, keyed by its lane key, `entity` its belt */
export interface LaneTraits {
    readonly kind: "lane";
    readonly entity: string;
    readonly lane: LaneTrait;
    readonly spoilage: SpoilageTrait;
}

export interface ChestTraits {
    readonly kind: "chest";
    readonly entity: string;
    readonly storage: StorageTrait;
    readonly spoilage: SpoilageTrait;
}

export type NodeTraits = MachineTraits | DrillTraits | InserterTraits | LaneTraits | ChestTraits;

/**
 * Every entity's traits, built once from the config and the game data, by entity id ("machine:3", "inserter:5"); a
 * belt's by its lanes' keys ("belt:2/lane:1"). Plain data: numbers, strings, booleans, arrays and ratios.
 */
export type ConfigTraits = Readonly<Record<string, NodeTraits>>;

/**
 * A machine's traits, with what its placement, its chests and its inserters read of it. The machine's facts read them too
 * (machine-facts-of.ts), built from the fields of the configuration the machine keeps.
 */
export function machineTraitsOf(config: MachineConfiguration, target?: ItemRef): MachineTraits {
    const prototype = config.prototype === undefined ? null : FactorioDataService.findCraftingMachine(config.prototype);
    const recipe = RecipeMetadata.fromConfig(config, target);
    const overload_multiplier = OverloadMultiplier.fromCraftingSpeed(config.crafting_speed, recipe.energy_required);
    const inputs = recipe.raw.ingredients.map(ingredient => machineInputOf(ingredient, config.crafting_speed, recipe.energy_required, overload_multiplier));
    const crafting_rate = machineCraftingRate(recipe, config.crafting_speed);
    const productivity = ProductivityPercent.of(config.productivity);
    const main = mainProductOf(recipe, crafting_rate, productivity);
    const recipe_selection = recipeSelectionOf(prototype?.type ?? null);
    // every burner burns fuel from its energy source (energy.ts modelledBurnerOf)
    const energy = machineEnergy(prototype, config, recipe.energy_required);
    const outputs = recipe.outputs.map(output => output.name);
    const yield_trait = machineYield(recipe, crafting_rate, productivity);
    return {
        kind: "machine",
        entity: EntityId.forMachine(config.id).id,
        production: machineProduction(config, prototype?.type ?? null, recipe, crafting_rate, productivity, inputs, main.production_rate,
            ingredientsStopAt(recipe_selection, recipe, overload_multiplier, machinePlacesResults(config))),
        yield: yield_trait,
        input_limits: machineInputLimits(overload_multiplier, inputs, energy.fuel),
        output_block: machineOutputBlock(recipe_selection, recipe, overload_multiplier),
        recipe_selection,
        placement: null,
        energy,
        spoilage: spoilageOf([...inputs.map(input => input.item_name), ...outputs, ...(energy.fuel === null ? [] : [energy.fuel.item])]),
        loop: machineLoop(yield_trait.results, inputs),
    };
}

/** What a placer or a drill places into, by the target's traits */
function placementTargetOf(target: { type: "machine" | "chest"; id: number }, machines: ReadonlyMap<number, MachineTraits>, chests: ReadonlyMap<number, Chest>): PlacementTarget | null {
    if (target.type === "machine") {
        const machine = machines.get(target.id);
        return machine === undefined ? null : { kind: "machine", input_limits: machine.input_limits };
    }
    const chest = chests.get(target.id);
    return chest === undefined ? null : { kind: "chest", chest };
}

function targetId(target: { type: "machine" | "chest"; id: number }): string {
    return target.type === "machine" ? EntityId.forMachine(target.id).id : EntityId.forChest(target.id).id;
}

function drillTraitsOf(config: MiningDrillConfig, machines: ReadonlyMap<number, MachineTraits>, chests: ReadonlyMap<number, Chest>): DrillTraits {
    const resource = FactorioDataService.getResourceOrThrow(config.mined_item_name.name);
    const spec = FactorioDataService.getMiningDrillSpec(config.type);
    const crafting_rate = drillCraftingRate(spec, resource, config.speed_bonus);
    const item = itemRef(resource.minable.result, config.mined_item_name.quality);
    const target = config.target;
    const placement = target.type === "belt"
        ? drillPlacement(spec.vector_to_place_result, laneKey(target.id, target.drop.lane), { kind: "lane" }, item)
        : drillPlacement(spec.vector_to_place_result, targetId(target), placementTargetOf(target, machines, chests), item,
            target.type === "machine" ? target.stop_margin : undefined);
    return {
        kind: "drill",
        entity: EntityId.forDrill(config.id).id,
        production: drillProduction(config, spec, resource, crafting_rate),
        yield: drillYield(item, crafting_rate, ProductivityPercent.of(config.productivity)),
        placement,
        energy: drillEnergy(spec),
    };
}

/** An inserter's traits, its ends read through the traits of the entities it takes from and puts into */
function inserterTraitsOf(
    id: number,
    config: InserterConfig,
    view: InserterEndView,
    lanes: ReadonlyMap<number, readonly LaneTrait[]>,
): InserterTraits {
    const { prototype, quality } = inserterKindOf(config);
    const nominal = configuredHandSize(config);
    const { source, sink } = config;
    const items = carriedItems(config, view);
    const sink_lanes = sink.type === EntityType.BELT ? view.beltLanes(sink.id) : undefined;
    const drop = sink.type === EntityType.BELT ? sink.drop : undefined;
    const hands = inserterHands(nominal, items, sink_lanes && { lanes: sink_lanes, prototype, drop });
    const hand = inserterHand(prototype, quality, nominal, hands.hand_sizes);
    const sink_lane_traits = sink.type === EntityType.BELT ? lanes.get(sink.id) ?? [] : [];
    const sink_lane_of = new ItemMap<LaneTrait>();
    for (const [item, lane] of hands.belt_drop?.lane_of ?? []) {
        sink_lane_of.set(item, sink_lane_traits[sink_lanes!.indexOf(lane)]);
    }
    const timing = inserterTiming(hand, config.filter_mode === "blacklist" ? [...items] : config.filters ?? [], config.overrides?.animation ?? {}, {
        source: source.type,
        sink: sink.type,
        source_lanes: source.type === EntityType.BELT ? (lanes.get(source.id) ?? []).filter((_, index) => !laneEndsBeforePickup(source, index + 1)) : [],
        sink_lane_of,
        ...(hands.belt_drop === undefined || sink.type !== EntityType.BELT ? {} : {
            belt_drop: {
                // the belt's speed from its prototype (belt-speed.ts)
                belt_speed: sink_lane_traits[0].belt_speed as BeltSpeed,
                belt_stack_size: hands.belt_drop.belt_stack_size as BeltStackSize,
                inserter_stack_size: hands.belt_drop.inserter_stack_size,
            },
        }),
    });
    const entity = EntityId.forInserter(id).id;
    return {
        kind: "inserter",
        entity,
        hand,
        timing,
        throughput: inserterThroughput(entity, hand, timing),
        spoilage: spoilageOf(items),
    };
}

/**
 * The ends an inserter of the config reads, from the game data: each belt's lanes, each machine's traits and products,
 * each chest with the items put into it, and the view inserterEndItems reads them through
 */
function endsOf(given: Config) {
    // a rounded crafting speed is the game's (game-speeds.ts)
    const config = withGameSpeeds(given);
    const belt_lanes = new Map<number, readonly Lane[]>();
    config.belts.forEach((belt: BeltConfig) => belt_lanes.set(belt.id, lanesOf(belt)));

    const machines = new Map<number, MachineTraits>();
    // a burner that names no fuel burns the one the build supplies to it (supplied-fuel.ts)
    const made = config.setpoint.counts === "destroyed" ? undefined : config.setpoint.item;
    withBurnedFuels(config).machines.forEach(machine => machines.set(machine.id, machineTraitsOf(machine, made)));

    const outputsOf = (id: number) => machines.get(id)?.yield.results.filter(result => result.product_kind !== "fluid").map(result => result.item) ?? [];
    const put_into: PutIntoView = {
        machineOutputs: outputsOf,
        beltItems: id => (belt_lanes.get(id) ?? []).map(lane => lane.ingredient_name),
    };
    const chests = new Map<number, Chest>();
    const items_put_into = new Map<number, ReturnType<typeof itemsPutInto>>();
    (config.chests ?? []).forEach((chest_config: ChestConfig) => {
        const items_put_in = itemsPutInto(config, chest_config.id, put_into);
        items_put_into.set(chest_config.id, items_put_in);
        chests.set(chest_config.id, Chest.fromConfig(chestAsModelled(config, chest_config), items_put_in));
    });

    const view: InserterEndView = {
        beltLanes: id => belt_lanes.get(id) ?? [],
        machineOutputs: outputsOf,
        machineInputs: id => machines.get(id)?.input_limits.limits.map(limit => limit.item) ?? [],
        chestGives: id => chests.get(id)?.getItemFilters() ?? [],
        chestAccepts: (id, item) => chests.get(id)?.acceptsItem(item) ?? false,
        chestIsSilo: id => {
            const chest = chests.get(id);
            return chest !== undefined && Chest.isRocketSilo(chest);
        },
    };
    return { belt_lanes, machines, outputsOf, chests, items_put_into, view };
}

/** The items each inserter of the config carries (carriedItems), by its place in the config's list, from the game data */
export function carriedItemsOf(config: Config, view: InserterEndView = endsOf(config).view): (index: number) => ItemSet {
    const carried = config.inserters.map(inserter => carriedItems(inserter, view));
    return index => carried[index] ?? new ItemSet();
}

/** What the inserters of a config carry, and the roles of the lanes that follow from it */
interface CarriedOfBuild {
    readonly roles: LaneRolesOfBuild;
    /** The items of each inserter, by its place in the config's list: none for one from outside (outside-supply.ts) */
    readonly carried: (index: number) => ItemSet;
    /** Whether its source gives an inserter the item, by the same place */
    readonly gets: (index: number, item: ItemRef) => boolean;
}

/**
 * The roles of the lanes of a config and what its inserters carry, worked out once for each set of the fields they
 * depend on: the belts' items, the machines, chests and drills, and each inserter's ends and filters. A search asks for
 * the lane facts of thousands of trial configs that differ in other fields only (5,392 to 11,679 calls a generation of
 * the three largest samples, on one such set), and working out what the inserters carry builds every machine's traits.
 * At most 256 sets are kept.
 */
const roles_by_fields = new Map<string, CarriedOfBuild>();
function carriedOfBuild(config: Config): CarriedOfBuild {
    const key = JSON.stringify([
        config.belts.map(belt => [belt.id, belt.lanes.map(lane => lane.ingredient)]),
        config.machines, config.chests ?? null, config.drills ?? null,
        config.inserters.map(inserter => [inserter.source.type, inserter.source.id, inserter.sink.type, inserter.sink.id, inserter.filters ?? null, inserter.filter_mode ?? null]),
    ]);
    const kept = roles_by_fields.get(key);
    if (kept !== undefined) return kept;
    // an inserter from a chest nothing fills puts nothing onto a lane of the build's own, whatever its enable control, which
    // is no part of the key (outside-supply.ts)
    const from_outside = feedersFromOutside(config).inserters;
    const own = { ...config, inserters: config.inserters.filter((_, index) => !from_outside.has(index)) };
    const { view } = endsOf(own);
    const carriedByOwn = carriedItemsOf(own, view);
    const places = [...config.inserters.keys()].filter(index => !from_outside.has(index));
    const built = {
        roles: laneRolesOf(own, carriedByOwn), carried: (index: number) => carriedByOwn(places.indexOf(index)),
        gets: (index: number, item: ItemRef) => !from_outside.has(index) && inserterEndItems(config.inserters[index].source, config.inserters[index].sink, view).source_items.has(item),
    };
    if (roles_by_fields.size >= 256) roles_by_fields.clear();
    roles_by_fields.set(key, built);
    return built;
}

/**
 * The inserters of a config that take an item off a belt, each with its place in the config's list: those that carry it
 * (carriedItems), so an inserter without filters takes only what its sink accepts
 */
export function beltTakersOf(config: Config, belt_id: number, item: ItemRef): { inserter: InserterConfig; index: number }[] {
    const from_belt = config.inserters.flatMap((inserter, index) => inserter.source.type === "belt" && inserter.source.id === belt_id ? [{ inserter, index }] : []);
    if (from_belt.length === 0) return [];
    const { carried } = carriedOfBuild(config);
    return from_belt.filter(({ index }) => carried(index).has(item));
}

/**
 * Whether the inserter at a place in the config's list moves the item in the simulator: it carries it (carriedItems), and its
 * source is known to give it. Filters that name an item its source never gets do not make it so.
 */
export function inserterMoves(config: Config, index: number, item: ItemRef): boolean {
    const { carried, gets } = carriedOfBuild(config);
    return carried(index).has(item) && gets(index, item);
}

/** The facts of the lanes of a config (laneFactsOf), each with its role from what the inserters carry (laneRolesOf) */
export function laneFactsOfConfig(config: Config): LaneFactsOfBuild {
    return laneFactsOf(config, carriedOfBuild(config).roles);
}

/**
 * Every entity's traits from the config and the game data, each built once, in the order the registry builds the
 * entities (config-registry.ts): belts, machines, chests, inserters, drills. Each figure comes from the function the
 * entity computes it with. Where a figure follows the prototype's kind (the output block rule, the fuel, the belt speed,
 * the full-hand rule, the belt pickup calibration), the entity reads it from the trait's own function, by the
 * prototype's class and data fields (machine.ts, belt-speed.ts, inserter.ts, and the inserter's pickup transition and
 * belt pickup logic), and the equivalence test holds both to the figures the name and kind branches gave before they were
 * removed.
 *
 * The registry (config-registry.ts) does not call this: it is built on every trial, from a config made for that
 * trial, and each entity builds the few traits it reads itself, by the same functions (a crafting machine's burner is
 * worked out once per prototype, energy.ts). This builds them all for the planner's facts and the tests. This departs
 * from P4 2.1 rule 2 (a trait built once per generation, shared by every trial): later steps must not assume one shared
 * trait set per generation. The cost of the rebuild, measured in R4, is about 3 µs a registry (892 registries a
 * generation on the pink science sample); with no config-keyed cache there is nothing to go stale.
 *
 * Two traits of the catalogue (P4 v1 section 2) are left to the planner facts (R20): Order, whose `decider_build_order`
 * is the clock's, not the config's, and Wakes, the rule of which lists a node wakes (R12), a constant by node kind that
 * only the wake-up count reads. Both read nothing the traits here do not carry.
 */
export function buildTraits(config: Config): ConfigTraits {
    const traits: Record<string, NodeTraits> = {};
    const { machines, outputsOf, chests, items_put_into, view } = endsOf(config);
    const lane_facts = laneFactsOf(config, laneRolesOf(config, carriedItemsOf(config, view)));

    const lane_traits = new Map<number, readonly LaneTrait[]>();
    config.belts.forEach((belt: BeltConfig) => {
        const lanes = beltLanesOfFacts(belt, lane_facts);
        lane_traits.set(belt.id, lanes);
        lanes.forEach(lane => {
            traits[lane.key] = { kind: "lane", entity: lane.belt, lane, spoilage: spoilageOf(lane.item === null ? [] : [lane.item]) };
        });
    });

    chests.forEach((chest, id) => {
        const storage = chestStorage(chest, items_put_into.get(id)!);
        traits[chest.entity_id.id] = {
            kind: "chest", entity: chest.entity_id.id, storage,
            spoilage: spoilageOf(storage.capacity_by_item.map(capacity => capacity.item)),
        };
    });

    config.machines.forEach(machine_config => {
        const machine = machines.get(machine_config.id)!;
        const prototype = machine_config.prototype === undefined ? null : FactorioDataService.findCraftingMachine(machine_config.prototype);
        const placement = machinePlacesResults(machine_config) && prototype?.vector_to_place_result !== undefined
            ? machinePlacement(prototype.vector_to_place_result,
                machine_config.result_target === undefined ? null : targetId(machine_config.result_target),
                machine_config.result_target === undefined ? null : placementTargetOf(machine_config.result_target, machines, chests),
                outputsOf(machine_config.id))
            : null;
        traits[machine.entity] = { ...machine, placement };
    });

    config.inserters.forEach((inserter, index) => {
        const id = inserter.id ?? index + 1;
        const built = inserterTraitsOf(id, inserter, view, lane_traits);
        traits[built.entity] = built;
    });

    (config.drills?.configs ?? []).forEach(drill => {
        const built = drillTraitsOf(drill, machines, chests);
        traits[built.entity] = built;
    });
    return traits;
}
