import type { MachineConfiguration } from "../../config";
import type { RecipeRef } from "../../data/item-ref";
import { sameItem, type ItemRef } from "../../data/item-ref";
import { withMachineGameSpeed } from "../../config/game-speeds";
import { SerializableMachineFacts } from "../../data-types/machine-facts";
import type { Machine } from "../machine/machine";
import { MachineType } from "../machine/machine-type";
import { machineTraitsOf, MachineTraits } from "./build-traits";
import { Ratio } from "./ratio";

const decimalOf = (ratio: Ratio) => ratio.numerator / ratio.denominator;

/**
 * A machine's facts for the UI and the insights as a projection of its traits: the main product first, its rule from the
 * recipe selection and the fuel the traits model, as machine-rule.ts gives it. Every producer of facts goes through here
 * (`computeMachineFacts`, `machineFactsOfEntity`).
 */
export function machineFactsOf(t: Pick<MachineTraits, "production" | "yield" | "input_limits" | "output_block" | "recipe_selection" | "energy">): SerializableMachineFacts {
    // the output blocks and the results are the recipe's results in one order (output-block.ts, yield.ts)
    const blockedAt = (index: number) => t.output_block.per_result[index]?.ingredients_blocked_at ?? null;
    const main = t.yield.results[0];
    const fuel = t.energy.fuel;
    return {
        recipe: t.production.recipe_or_resource,
        crafting_speed: t.production.speed,
        productivity: t.production.productivity,
        type: t.recipe_selection.mode === "by-input" ? MachineType.FURNACE : t.energy.fuel_modelled ? MachineType.BIOCHAMBER : MachineType.MACHINE,
        outputs: t.yield.results.map((result, index) => ({
            item_name: result.item, amount_per_craft: result.expected_per_craft,
            ...(result.product_kind !== undefined && { product_kind: result.product_kind }),
            rate_per_second: decimalOf(result.per_second), rate_ratio: { ...result.per_second },
            output_block_size: blockedAt(index),
            stochastic: result.stochastic,
        })),
        output_item: main.item,
        ...(main.product_kind !== undefined && { product_kind: main.product_kind }),
        output_per_craft: main.expected_per_craft,
        output_rate_per_second: decimalOf(main.per_second),
        output_rate_ratio: { ...main.per_second },
        output_block_size: blockedAt(0),
        overload_multiplier: t.input_limits.overload_multiplier,
        ticks_per_craft: t.production.ticks_per_craft,
        ticks_per_bonus_craft: t.production.ticks_per_bonus!,
        insertion_duration_ticks: t.production.insertion_duration_ticks!,
        inputs: t.production.inputs.map(input => ({
            item_name: input.item,
            consumption_rate_per_second: input.per_second,
            automated_insertion_limit: t.input_limits.limits.find(limit => limit.kind === "ingredient" && sameItem(limit.item, input.item))!.limit,
            amount_per_craft: input.per_craft,
        })),
        fuel: fuel === null ? undefined : {
            item_name: fuel.item,
            energy_consumption_bonus: t.energy.energy_bonus,
            consumption_rate_per_second: fuel.per_second,
            amount_per_craft: fuel.per_craft,
        },
    };
}

/** What a machine's facts follow from: its configuration but the id and the fields that change none of them */
export interface ComputeMachineFactsParams {
    recipe: RecipeRef;
    productivity: number;
    crafting_speed: number;
    /** The machine's prototype, whose game data gives its rule; without it the crafting rule */
    prototype?: string;
    /** The machine's quality, which tells which of the game's speeds a rounded one is (game-speeds.ts); without it every quality is possible */
    quality?: MachineConfiguration["quality"];
    energy_consumption_bonus?: number;
    fuel?: ItemRef;
}

/**
 * The facts of a machine configured so, worked out on the fly, as the UI shows them before any build is run: the traits
 * of such a machine, projected. A rounded crafting speed counts as the game's, as in a build (game-speeds.ts). Throws as building the machine does (an unknown recipe, a speed of zero, a fuel its burner
 * does not burn).
 */
export function computeMachineFacts(params: ComputeMachineFactsParams, target?: ItemRef): SerializableMachineFacts {
    const { recipe, productivity, crafting_speed, prototype, energy_consumption_bonus, fuel } = withMachineGameSpeed(params);
    return machineFactsOf(machineTraitsOf({
        id: 1, recipe, productivity, crafting_speed, prototype, energy_consumption_bonus, fuel,
    }, target));
}

/**
 * The facts of a machine of a build: its traits, built once for the call from the fields of its configuration the machine
 * keeps in its metadata (an entity holds no traits), projected. Its speed is the game's already (config-registry.ts).
 */
export function machineFactsOfEntity(machine: Machine): SerializableMachineFacts {
    const { recipe, productivity, crafting_speed, prototype, energy_consumption_bonus, fuel } = machine.metadata;
    return machineFactsOf(machineTraitsOf({
        id: machine.entity_id.number, recipe: recipe.ref, productivity, crafting_speed, prototype, energy_consumption_bonus, fuel,
    }, recipe.output.name));
}
