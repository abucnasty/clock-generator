import { type ItemRef } from "../../../data/item-ref";
import Fraction from "../../../data-types/fraction";
import { ProductionRate } from "./production-rate";
import { OutputBlock } from "./output-block";
import { EnrichedIngredient } from "../../../data";
import type { FluidProduct } from "../recipe/recipe-metadata";

interface OutputRate {
    readonly item_name: ItemRef;
    readonly amount_per_craft: Fraction;
    readonly production_rate: ProductionRate;
}

export interface MachineOutput extends OutputRate {
    readonly ingredient: EnrichedIngredient;
    readonly output_block: OutputBlock;
}

export interface MachineFluidOutput extends OutputRate {
    readonly ingredient: FluidProduct;
    readonly output_block: null;
}
