import { BeltConfig } from "../../config";
import type { ItemName } from "../../data";
import assert from "../../common/assert";
import { BeltStackSize, isValidBeltStackSize } from "./belt-stack-size";
import { EntityId } from "../entity-id";
import { Entity } from "../entity";
import { Duration } from "../../data-types";
import Fraction, { fraction } from "../../data-types/fraction";
import { BeltStrategy } from "../../common/entity-types";
import { BeltSpeed, beltSpeedOfPrototype } from "./belt-speed";

export { BeltSpeed } from "./belt-speed";

export interface Lane {
    ingredient_name: ItemName | null;
    stack_size: BeltStackSize;
    /** Export belts only: items per second taken off this lane by consumers outside the config */
    consumption_per_second?: number;
}

export interface Belt extends Entity{
    readonly lanes: readonly Lane[]
    readonly belt_speed: BeltSpeed
    readonly strategy: BeltStrategy
    /** The belt's prototype name from the config ("turbo-transport-belt"), for labels; absent for a belt built in code */
    readonly prototype?: string
}

/** Ticks a belt tile takes to pass a point: 480 / speed (8 on turbo) */
function ticksPerTile(belt_speed: BeltSpeed): Fraction {
    return fraction(480, belt_speed);
}

/**
 * Onto an empty moving lane an inserter drops a burst of 3 stacks on ticks 0 to 2 (2 stacks on ticks 0 and 1 at 30 items a
 * second or slower), then one stack every 120 / speed ticks (a quarter tile): drop n lands on tick floor(n * 120 / speed),
 * from the first n past the burst
 */
function burstLength(belt_speed: BeltSpeed): number {
    return belt_speed > 30 ? 3 : 2;
}

function firstRegularDrop(belt_speed: BeltSpeed): number {
    return Math.ceil((burstLength(belt_speed) * belt_speed) / 120);
}

function amountToDropAtTick(belt_speed: BeltSpeed, stackSize: BeltStackSize, tick_index: number): number {
    if (tick_index < burstLength(belt_speed)) {
        return stackSize;
    }
    // 120 / speed is 2 ticks or more, so at most one drop n lands on a tick
    const n = Math.ceil((tick_index * belt_speed) / 120);
    return n >= firstRegularDrop(belt_speed) && Math.floor((n * 120) / belt_speed) === tick_index ? stackSize : 0;
}

/** Ticks to drop an amount: up to the tick of its last stack, inclusive */
function durationToDropItemAmount(belt_speed: BeltSpeed, belt_stack_size: BeltStackSize, item_amount: number): Duration {
    if (!(item_amount > 0)) {
        return Duration.ofTicks(0);
    }
    const drops = Math.ceil(item_amount / belt_stack_size);
    const burst = burstLength(belt_speed);
    if (drops <= burst) {
        return Duration.ofTicks(drops);
    }
    return Duration.ofTicks(1 + Math.floor(((firstRegularDrop(belt_speed) + drops - burst - 1) * 120) / belt_speed));
}

function fromConfig(config: BeltConfig): Belt {
    const lanes = lanesOf(config);
    // its speed from its prototype (belt-speed.ts, the Lane trait's too, entities/traits/lane.ts); a prototype that is
    // not a belt of the game has none, and is refused for that
    const belt_speed = beltSpeedOfPrototype(config.type);
    assert(belt_speed !== undefined, "Belt speed must be set before building a Belt");
    assert(lanes.length > 0, "At least one lane must be added before building a Belt");
    return {
        entity_id: EntityId.forBelt(config.id),
        lanes,
        belt_speed,
        strategy: config.strategy ?? BeltStrategy.NORMAL,
        prototype: config.type,
    };
}

/** The lanes of a belt of the config, each with its item, belt stack size and, on an export belt, what is taken off it */
export function lanesOf(config: BeltConfig): Lane[] {
    return config.lanes.map(lane => {
        assert(isValidBeltStackSize(lane.stack_size), `Invalid stack size: ${lane.stack_size}`);
        const consumption_per_second = "consumption_per_second" in lane ? lane.consumption_per_second : undefined;
        return consumption_per_second === undefined
            ? { ingredient_name: lane.ingredient, stack_size: lane.stack_size as BeltStackSize }
            : { ingredient_name: lane.ingredient, stack_size: lane.stack_size as BeltStackSize, consumption_per_second };
    });
}

export const Belt = {
    fromConfig: fromConfig,
    amountToDropAtTick: amountToDropAtTick,
    ticksPerTile: ticksPerTile,
    dropDuration: durationToDropItemAmount
}