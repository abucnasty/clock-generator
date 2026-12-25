import { itemLabel } from "../../data/item-ref";
import { sameItem } from "../../data/item-ref";
import { type ItemRef, ItemSet } from "../../data/item-ref";
import Fraction, { fraction } from "../../data-types/fraction"
import { MachineConfiguration } from "../../config";
import { machinePlacesResults, machineRuleOf } from "../../config/machine-prototype";
import { AutomatedInsertionLimit, ConsumptionRate } from "./input";
import { FuelSlot } from "./fuel";
import { MachineMetadata } from "./machine-metadata";
import { MachineOutput, OutputBlock, OverloadMultiplier, ProductionRate } from "./output";
import type { MachineFluidOutput } from "./output/machine-output";
import { RecipeMetadata, expectedAmount, amountIgnoredByProductivity } from "./recipe";
import { CraftingMachinePrototype, EnrichedIngredient, FactorioDataService, Ingredient } from "../../data";
import { BonusProductivityRate, CraftingRate, InsertionDuration, FuelConsumption } from "./traits";
import { Entity } from "../entity";
import { EntityId } from "../entity-id";
import { Percentage } from "../../data-types";
import { MachineInputs } from "./input/machine-inputs";
import { MachineInput } from "./input/machine-input";
import { default_logger, Logger } from "../../common/logger";
import { EnergyTrait, machineEnergy } from "../traits/energy";
import { productOutputBlock } from "../traits/output-block";
import { recipeSelectionOf, RecipeSelectionTrait } from "../traits/recipe-selection";


export class Machine implements Entity {

    public static fromConfig = fromConfig
    public static createMachine = createMachine
    public static printMachineFacts = printMachineFacts

    constructor(
        public readonly entity_id: EntityId,
        public readonly metadata: MachineMetadata,
        public readonly overload_multiplier: OverloadMultiplier,
        public readonly inputs: MachineInputs,
        public readonly output: MachineOutput | MachineFluidOutput,
        /** Inventory products, the main product first */
        public readonly outputs: readonly MachineOutput[],
        public readonly crafting_rate: CraftingRate,
        public readonly bonus_productivity_rate: BonusProductivityRate,
        public readonly insertion_duration: InsertionDuration,
        public readonly fuel_consumption?: FuelConsumption,
        public readonly fuel_slot?: FuelSlot,
        /**
         * The machine or container a machine that places its results itself puts them into: the one at its result spot (the
         * config's `result_target`). Without it such a machine keeps them in its output, as any other machine does.
         */
        public readonly result_target?: EntityId,
    ) {
        const loop = recipeLoopOf(
            outputs.map(it => ({ item_name: it.item_name, amount_per_craft: it.amount_per_craft.toDecimal() })),
            it => inputs.get(it)?.ingredient.amount,
        );
        this.self_ingredients = loop.self_ingredients;
        this.looping_ingredients = loop.looping_ingredients;
    }

    /** Ingredients the recipe also makes, like the pentapod egg: the machine keeps those it is given apart from those it makes */
    public readonly self_ingredients: ItemSet;

    /**
     * The ingredients the recipe makes at least as much of as a craft uses (the pentapod egg): a loop that cannot start
     * from nothing, so its machines are seeded with them. Recycled ore comes back at a quarter of what a craft uses, from
     * ore brought in from outside: no loop to seed.
     */
    public readonly looping_ingredients: ItemSet;

    /** The input an inserter fills for an item: the ingredient, or the fuel a burner machine burns */
    public getInsertableInput(item_name: ItemRef): MachineInput | undefined {
        const ingredient = this.inputs.get(item_name);
        if (ingredient || !sameItem(this.fuel_slot?.fuel.item_name, item_name)) {
            return ingredient;
        }
        return this.fuel_input;
    }

    /** True when an inserter carrying exactly these items only fills this machine's fuel slot */
    public isFuelOnly(item_names: ItemSet): boolean {
        const fuel_item = this.fuel_slot?.fuel.item_name;
        return fuel_item !== undefined && item_names.size > 0
            && Array.from(item_names).every(it => sameItem(it, fuel_item) && !this.inputs.has(it));
    }

    /** Every input an inserter can fill: the ingredients, and the fuel of a burner machine */
    public getInsertableInputs(): MachineInput[] {
        const fuel_input = this.fuel_input;
        // a fuel that is also an ingredient is one input, which fills the fuel slot along the way
        return fuel_input && !this.inputs.has(fuel_input.item_name)
            ? [...this.inputs.values(), fuel_input]
            : Array.from(this.inputs.values());
    }

    public getInsertableInputOrThrow(item_name: ItemRef): MachineInput {
        const input = this.getInsertableInput(item_name);
        if (!input) {
            throw new Error(`${this} has no input for ${itemLabel(item_name)}`);
        }
        return input;
    }

    private get fuel_input(): MachineInput | undefined {
        const slot = this.fuel_slot;
        const consumption = this.fuel_consumption;
        if (!slot || !consumption) {
            return undefined;
        }
        return {
            item_name: slot.fuel.item_name,
            consumption_rate: {
                item: slot.fuel.item_name,
                rate_per_second: consumption.rate_per_second,
                rate_per_tick: consumption.rate_per_tick,
                amount_per_craft: consumption.amount_per_craft,
            },
            automated_insertion_limit: { quantity: slot.automated_insertion_limit, item: slot.fuel.item_name },
            ingredient: { type: "item", name: slot.fuel.item_name, amount: consumption.amount_per_craft },
        };
    }

    public toString(): string {
        return `Machine(${this.entity_id.id}, recipe=${this.metadata.recipe.name})`;
    }
}

function fromConfig(config: MachineConfiguration, target?: ItemRef): Machine {
    return createMachine(config.id, {
        recipe: RecipeMetadata.fromConfig(config, target),
        productivity: config.productivity,
        crafting_speed: config.crafting_speed,
        energy_consumption_bonus: config.energy_consumption_bonus,
        fuel: config.fuel,
        ...(config.prototype !== undefined ? { prototype: config.prototype } : {}),
        ...(machinePlacesResults(config) ? { places_results: true } : {}),
    }, config.result_target === undefined ? undefined : config.result_target.type === "machine" ? EntityId.forMachine(config.result_target.id) : EntityId.forChest(config.result_target.id));
}

/** What a machine is built from: its metadata but the rule, which follows from its prototype (MachineMetadata.type) */
export type MachineSpec = Omit<MachineMetadata, "type">;

/**
 * A machine from its recipe, speed, productivity and prototype: what it does by its prototype's kind (its output block
 * rule, its fuel) it reads from its traits (entities/traits), built from the prototype's game data
 */
function createMachine(
    id: number,
    spec: MachineSpec,
    result_target?: EntityId,
): Machine {
    const prototype = prototypeOf(spec);
    // the rule is a label (copies, debug output, facts): the traits below decide what the machine does. A rule passed in
    // (a full MachineMetadata through a variable) is dropped, so the one derived from the prototype always stands
    const { recipe, productivity, crafting_speed, type: _passed_rule, ...rest } = spec as MachineSpec & Partial<Pick<MachineMetadata, "type">>;
    const metadata: MachineMetadata = { recipe, productivity, crafting_speed, type: machineRuleOf(spec), ...rest };
    const recipe_selection = recipeSelectionOf(prototype?.type ?? null);
    const overload_multiplier = OverloadMultiplier.fromCraftingSpeed(metadata.crafting_speed, recipe.energy_required)

    const machine_inputs = new MachineInputs(
        recipe.raw.ingredients.map(ingredient => [ingredient.name, machineInputOf(ingredient, metadata.crafting_speed, recipe.energy_required, overload_multiplier)])
    );

    const crafting_rate = machineCraftingRate(recipe, metadata.crafting_speed);
    const { amount_per_craft, production_rate } = mainProductOf(recipe, crafting_rate, metadata.productivity);

    const output_rate = {
        item_name: recipe.output.name,
        amount_per_craft,
        production_rate,
    };
    const machine_output: MachineOutput | MachineFluidOutput = recipe.output.item === undefined
        ? { ...output_rate, ingredient: recipe.output, output_block: null }
        : { ...output_rate, ingredient: recipe.output, output_block: productOutputBlock(recipe_selection, recipe, overload_multiplier) };

    const item_outputs = recipe.outputs.map((result, index): MachineOutput => {
        if (index > 0) return createByProductOutput(result, crafting_rate.crafts_per_tick, metadata.productivity, productOutputBlock(recipe_selection, recipe, overload_multiplier, result));
        if (machine_output.output_block !== null) return machine_output;
        return {
            item_name: result.name,
            ...byProductOf(result, crafting_rate.crafts_per_tick, metadata.productivity),
            ingredient: result,
            output_block: productOutputBlock(recipe_selection, recipe, overload_multiplier),
        };
    });

    

    const insertion_duration_window_cycle = InsertionDuration.create(machine_output.production_rate, overload_multiplier)

    const bonus_productivity_rate = BonusProductivityRate.fromCraftingRate(crafting_rate, new Percentage(metadata.productivity));
    // last, as the burner's fuel was before the traits: an unsupported fuel is refused after every other check above
    const energy = machineEnergy(prototype, metadata, recipe.energy_required);
    return new Machine(
        EntityId.forMachine(id),
        metadata,
        overload_multiplier,
        machine_inputs,
        machine_output,
        item_outputs,
        crafting_rate,
        bonus_productivity_rate,
        insertion_duration_window_cycle,
        ...fuelOf(energy),
        result_target,
    );
}

/** The crafting machine prototype a machine names, from the game data; null for none, or one the data does not hold */
function prototypeOf(metadata: Pick<MachineMetadata, "prototype">): CraftingMachinePrototype | null {
    return metadata.prototype === undefined ? null : FactorioDataService.findCraftingMachine(metadata.prototype);
}

/**
 * How a machine comes to its recipe (its RecipeSelection trait), by its prototype's class: a furnace or a recycler picks
 * it from what it is brought; any other machine, and one without a prototype, is set to it
 */
export function machineRecipeSelection(machine: Machine): RecipeSelectionTrait {
    return recipeSelectionOf(prototypeOf(machine.metadata)?.type ?? null);
}

/**
 * The ingredients a recipe also makes (Machine.self_ingredients), and those of them it makes at least as much of a craft
 * as a craft uses (Machine.looping_ingredients), from its results' amounts a craft and the amount a craft takes of each
 * ingredient (undefined for an item it does not take)
 */
export function recipeLoopOf(
    outputs: readonly { readonly item_name: ItemRef; readonly amount_per_craft: number }[],
    ingredientAmountOf: (item_name: ItemRef) => number | undefined,
): { self_ingredients: ItemSet; looping_ingredients: ItemSet } {
    const self_ingredients = new ItemSet(outputs.map(it => it.item_name).filter(it => ingredientAmountOf(it) !== undefined));
    const looping_ingredients = new ItemSet(outputs
        .filter(it => self_ingredients.has(it.item_name) && it.amount_per_craft >= ingredientAmountOf(it.item_name)!)
        .map(it => it.item_name));
    return { self_ingredients, looping_ingredients };
}

/** An ingredient of a machine: what it takes of it a second at its speed, and its automated insertion limit */
export function machineInputOf(ingredient: Ingredient<ItemRef>, crafting_speed: number, energy_required: number, overload_multiplier: OverloadMultiplier): MachineInput {
    return {
        item_name: ingredient.name,
        consumption_rate: ConsumptionRate.fromCraftingSpeed(
            ingredient.name,
            crafting_speed,
            energy_required,
            ingredient.amount
        ),
        automated_insertion_limit: AutomatedInsertionLimit.fromIngredient(ingredient, overload_multiplier),
        ingredient
    };
}

/** The crafting rate of a machine on the recipe at its speed */
export function machineCraftingRate(recipe: RecipeMetadata, crafting_speed: number): CraftingRate {
    // a main product that comes by chance (recycled iron ore comes back at 0.25 a craft) is made at its expected amount
    const output_per_craft = expectedAmount(recipe.output);
    return CraftingRate.fromCraftingSpeed(
        fraction(output_per_craft),
        crafting_speed,
        recipe.energy_required
    );
}

/**
 * What a craft makes of a result with productivity: productivity multiplies its expected amount except for the part
 * the recipe ignores for it (1 of the 2 pentapod eggs)
 */
export function amountPerCraftOf(result: Ingredient<string | ItemRef>, productivity: number): Fraction {
    const ignored_by_productivity = amountIgnoredByProductivity(result);
    return fraction(expectedAmount(result) - ignored_by_productivity)
        .multiply(fraction(1).add(fraction(productivity).divide(100)))
        .add(fraction(ignored_by_productivity));
}

/** The main product's amount per craft with productivity, and the rate a machine makes it at on its crafting rate */
export function mainProductOf(recipe: RecipeMetadata, crafting_rate: CraftingRate, productivity: number): { amount_per_craft: Fraction; production_rate: ProductionRate } {
    const amount_per_craft = amountPerCraftOf(recipe.output, productivity);
    return {
        amount_per_craft,
        production_rate: amountIgnoredByProductivity(recipe.output) === 0
            ? ProductionRate.fromCraftingRate(recipe.output.name, crafting_rate, new Percentage(productivity))
            : ProductionRate.perTick(recipe.output.name, amount_per_craft.multiply(fraction(crafting_rate.crafts_per_tick))),
    };
}

/**
 * A by-product's amount per craft and rate: its expected amount per craft, a probable result counted by its
 * probability, which productivity multiplies except for the part of the amount the recipe ignores for productivity
 */
export function byProductOf(result: Ingredient<ItemRef>, crafts_per_tick: number, productivity: number): { amount_per_craft: Fraction; production_rate: ProductionRate } {
    const amount_per_craft = amountPerCraftOf(result, productivity);
    return {
        amount_per_craft,
        production_rate: ProductionRate.perTick(result.name, amount_per_craft.multiply(fraction(crafts_per_tick))),
    };
}

/** The fuel consumption and fuel slot of a machine whose fuel is modelled, as its Energy trait gives them, or neither */
function fuelOf(energy: EnergyTrait): [FuelConsumption | undefined, FuelSlot | undefined] {
    const fuel = energy.fuel;
    if (fuel === null) {
        return [undefined, undefined];
    }
    return [
        { item: fuel.item, rate_per_second: fuel.per_second, rate_per_tick: fuel.per_tick, amount_per_craft: fuel.per_craft },
        {
            fuel: { item_name: fuel.item, fuel_value_mj: fuel.fuel_value_mj },
            automated_insertion_limit: fuel.slot_limit,
            energy_per_craft_mj: fuel.energy_per_craft_mj,
        },
    ];
}

/** A by-product's output: its amount and rate as byProductOf gives them, and its own output block */
function createByProductOutput(result: EnrichedIngredient, crafts_per_tick: number, productivity: number, output_block: OutputBlock): MachineOutput {
    const { amount_per_craft, production_rate } = byProductOf(result, crafts_per_tick, productivity);
    return {
        item_name: result.name,
        amount_per_craft,
        production_rate,
        ingredient: result,
        output_block,
    };
}

function printMachineFacts(machine: Machine, logger: Logger = default_logger): void {
    logger.log(`--------------------------------------------------`)
    logger.log(`Machine Facts:`);
    logger.log(`  Recipe: ${machine.metadata.recipe.name}`);
    logger.log(`  Crafting Speed: ${machine.metadata.crafting_speed}`);
    logger.log(`  Productivity: ${machine.metadata.productivity}%`);
    logger.log(`  Output Per Craft: ${machine.output.amount_per_craft.toDecimal().toFixed(2)}`);
    logger.log(`  Output Rate: ${machine.output.production_rate.amount_per_second.toDecimal().toFixed(2)} per second`);
    if (machine.output.output_block !== null) {
        logger.log(`  Output Block: ${machine.output.output_block.ingredients_blocked_at} ${itemLabel(machine.output.output_block.item_name)}`);
    }
    logger.log(`  Overload Multiplier: ${machine.overload_multiplier.overload_multiplier.toString()}`);
    logger.log(`  Ticks per craft: ${machine.crafting_rate.ticks_per_craft.toFixed(2)} ticks`);
    logger.log(`  Ticks per Bonus Craft: ${machine.bonus_productivity_rate.ticks_per_bonus.toFixed(2)} ticks`);
    logger.log(`  Insertion Duration before overload lockout: ${machine.insertion_duration.tick_duration.toDecimal().toFixed(2)} ticks`);

    logger.log(`ingredient consumption rate facts:`)
    for (const input of machine.inputs.values()) {
        logger.log(`  - ${itemLabel(input.item_name)}: ${input.consumption_rate.rate_per_second.toFixed(2)} per second`);
    }

    if (machine.fuel_consumption) {
        logger.log(`fuel consumption:`)
        logger.log(`  - ${itemLabel(machine.fuel_consumption.item)}: ${machine.fuel_consumption.rate_per_second.toFixed(4)} per second while crafting`);
        logger.log(`  - ${itemLabel(machine.fuel_consumption.item)}: ${machine.fuel_consumption.amount_per_craft.toFixed(4)} per craft`);
    }

    logger.log(`automated insertion limits:`)
    for (const input of machine.inputs.values()) {
        logger.log(`  - ${itemLabel(input.item_name)}: ${input.automated_insertion_limit.quantity}`);
    }
}
