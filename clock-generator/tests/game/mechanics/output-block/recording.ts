import path from "path";
import {decompressed} from "../../../committed-data.cjs";
import type {Trial} from "../insertion-limit/recording";

interface Part {type: string; name: string; amount: number; extra_count_fraction?: number}

/** What the game says of a machine */
export interface MachineInfo {
    name: string;
    entity: string;
    recipe: string;
    crafting_speed: number;
    productivity_bonus: number;
    /** The bonus the force has for the recipe, where every tick is logged */
    recipe_productivity?: number;
    energy_required: number;
    ingredients: Part[];
    products: Part[];
}

/** One drop attempt, as in the insertion limit recordings; with an output, also what the machine held and said */
export interface OutputTrial extends Trial {
    output?: Record<string, number>;
    /** The products in the output when the trial ended, in the recipe's order */
    products?: number[];
    status?: number;
    inserter_status?: number;
}

export interface OutputBlockRecording {
    info: {
        version: string;
        status: Record<string, string>;
        force: {inserter_stack_size_bonus: number; bulk_inserter_capacity_bonus: number};
        trials: (MachineInfo & {ingredient: string})[];
        crafts: (MachineInfo & {columns: string[]})[];
    };
    trials: Record<string, OutputTrial[]>;
    /** A row for every tick in which anything but the progress changed; for a case with `ticks` a row for every tick */
    crafts: Record<string, number[][]>;
    finished: boolean;
    ticks: number;
}

export const RECORDING = path.join(__dirname, "recordings", "several-products.json.zst");

export const BONUS_RECORDING = path.join(__dirname, "recordings", "by-product-bonus.json.zst");

export const parseRecording = (text: string) => JSON.parse(text) as OutputBlockRecording;
export const loadRecording = (file = RECORDING) => parseRecording(decompressed(file));
