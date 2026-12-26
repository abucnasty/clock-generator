import { itemRef, type ItemRef } from "../../data/item-ref";
import { MiningDrillConfig } from "../../config";
import { MiningDrillType } from "../../common/entity-types";
import { FactorioDataService, Item, MiningDrillSpec, Resource } from "../../data";
import { Entity } from "../entity";
import { EntityId } from "../entity-id";
import { CraftingRate } from "../machine/traits";
import { MiningProductivity } from "./mining-productivity";
import { fraction } from "../../data-types/fraction";
import { Percentage } from "../../data-types";
import { ProductionRate } from "../machine";

export interface MiningDrillMetadata {
    type: MiningDrillType;
}

interface MiningDrillOutput {
    item: Item;
    resource: Resource;
    production_rate: ProductionRate;
    crafting_rate: CraftingRate;
    /** How far its mining bar moves in a tick, in seconds of the resource's mining time */
    mining_step: number;
    /** How far its bonus bar moves in a tick, in the same unit */
    bonus_step: number;
    sink_id: EntityId
}

export interface MiningDrill extends Entity, MiningProductivity, MiningDrillOutput {
    meta: MiningDrillMetadata
    stop_margin?: number
}

function create(args: {
    productivity: Percentage,
    id: number,
    type: MiningDrillType,
    resource: Resource,
    item: ItemRef,
    crafting_rate: CraftingRate,
    production_rate: ProductionRate,
    mining_step: number,
    sink_id: EntityId,
    stop_margin?: number
}): MiningDrill {
    return {
        productivity: args.productivity,
        entity_id: EntityId.forDrill(args.id),
        meta: {
            type: args.type,
        },
        resource: args.resource,
        item: FactorioDataService.findItemOrThrow(args.item),
        crafting_rate: args.crafting_rate,
        production_rate: args.production_rate,
        mining_step: args.mining_step,
        bonus_step: args.mining_step * args.productivity.normalized,
        sink_id: args.sink_id,
        ...(args.stop_margin !== undefined && { stop_margin: args.stop_margin })
    }
}

/** A drill's mining speed: its prototype's, with its speed bonus */
export function drillMiningSpeed(spec: MiningDrillSpec, speed_bonus: number): number {
    return spec.mining_speed + spec.mining_speed * speed_bonus
}

/** The game multiplies a drill's speed by this double; it does not divide by 60, which can give another last bit */
const SECONDS_A_TICK = 0.016666666666666666;

/** How far a drill's mining bar moves in a tick, in the game's order of calculation: the core's `drill_of` has the same bits */
function miningStep(spec: MiningDrillSpec, speed_bonus: number): number {
    return (speed_bonus + 1) * spec.mining_speed * SECONDS_A_TICK;
}

/** A drill's rate on a resource: a craft is an item, mined in the resource's mining time at the drill's mining speed */
export function drillCraftingRate(
    spec: MiningDrillSpec,
    resource: Resource,
    speed_bonus: number
): CraftingRate {

    const crafting_speed = drillMiningSpeed(spec, speed_bonus)
    const energy_required = resource.minable.mining_time
    // drills always mine 1 item per craft
    const amount_per_craft = fraction(1)

    return CraftingRate.fromCraftingSpeed(
        amount_per_craft,
        crafting_speed,
        energy_required
    )
}


/** A drill as its config gives it, with its own productivity (`config.productivity`, in percent) */
function createFromConfig(config: MiningDrillConfig): MiningDrill {

    const resource: Resource = FactorioDataService.getResourceOrThrow(config.mined_item_name.name)

    const spec = FactorioDataService.getMiningDrillSpec(config.type)

    const crafting_rate = drillCraftingRate(
        spec,
        resource,
        config.speed_bonus,
    )

    const productivity = new Percentage(config.productivity)
    const item = itemRef(resource.minable.result, config.mined_item_name.quality);
    const production_rate = ProductionRate.fromCraftingRate(item, crafting_rate, fraction(1).add(fraction(config.productivity).divide(100)))

    return create({
        productivity,
        id: config.id,
        type: config.type,
        resource,
        item,
        crafting_rate: crafting_rate,
        production_rate: production_rate,
        mining_step: miningStep(spec, config.speed_bonus),
        sink_id: config.target.type === "belt" ? EntityId.forBelt(config.target.id)
            : config.target.type === "chest" ? EntityId.forChest(config.target.id) : EntityId.forMachine(config.target.id),
        stop_margin: config.target.type === "machine" ? config.target.stop_margin : undefined
    })
}

export const MiningDrill = {
    fromConfig: createFromConfig
}
