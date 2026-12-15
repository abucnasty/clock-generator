import { type ItemRef } from "../data/item-ref";
export interface SerializableMachineOutput {
    item_name: ItemRef;
    product_kind?: "fluid";
    /** Expected effective yield, including productivity. */
    amount_per_craft: number;
    rate_per_second: number;
    rate_ratio: { numerator: number; denominator: number };
    output_block_size: number | null;
    /** The recipe has a probabilistic yield; simulation still uses expected yield with carry. */
    stochastic: boolean;
}

export interface SerializableMachineInput {
    item_name: ItemRef;
    consumption_rate_per_second: number;
    automated_insertion_limit: number;
    amount_per_craft: number;
}

export interface SerializableFuelConsumption {
    item_name: ItemRef;
    energy_consumption_bonus: number;
    consumption_rate_per_second: number;
    amount_per_craft: number;
}

export interface SerializableMachineFacts {
    /** Every item result, main product first. Older serialized facts may omit this vector. */
    outputs?: SerializableMachineOutput[];
    recipe: string;
    crafting_speed: number;
    productivity: number;
    type: string;
    output_item: ItemRef;
    product_kind?: "fluid";
    output_per_craft: number;
    output_rate_per_second: number;
    /** Exact capacity for browser validation; optional for consumers of older serialized facts. */
    output_rate_ratio?: { numerator: number; denominator: number };
    output_block_size: number | null;
    overload_multiplier: number;
    ticks_per_craft: number;
    ticks_per_bonus_craft: number;
    insertion_duration_ticks: number;
    inputs: SerializableMachineInput[];
    fuel?: SerializableFuelConsumption;
}
