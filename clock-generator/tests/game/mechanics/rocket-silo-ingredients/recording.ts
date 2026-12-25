import path from "path";
import {decompressed} from "../../../committed-data.cjs";
import type {Feed, Ingredient, RunName} from "./cases";

/** A value's changes, {tick, value}: it holds until the next entry */
export type Changes = [tick: number, value: number][];
/** A progress bar, {tick, value, step}: it goes on by the step every tick until the next entry */
export type Bar = [tick: number, value: number, step: number][];

export interface InserterInfo {
    item: Feed["item"];
    source: Feed["source"];
    /** Its place on its side of the silo, from 1, and the turn in which it was built */
    place: number;
    built: number;
    /** From the silo's middle */
    x: number;
    y: number;
    unit_number: number;
}

export interface CaseInfo {
    name: string;
    crafting_speed: number;
    /** The silo's own, from modules: 0 also where the force has rocket part productivity (cases.ts) */
    productivity_bonus: number;
    recipe: string;
    energy_required: number;
    ingredients: Record<Ingredient, number>;
    stacks: Record<Ingredient, number>;
    parts_required: number;
    inserters: InserterInfo[];
}

export interface InserterLog {status: Changes; hand: Changes; x: Changes; y: Changes}

export type SiloLog = Record<Ingredient, Changes> & {
    status: Changes;
    silo_status: Changes;
    crafting_speed: Changes;
    parts: Changes;
    /** Parts made in all */
    finished: Changes;
    progress: Bar;
    bonus: Bar;
    cargo: Changes;
    /** The belt before the middle of the north side: what lies on it, and 1 in a tick in which something on it moved */
    belt_items?: Changes;
    belt_moved?: Changes;
    inserters: InserterLog[];
};

/** What probe.lua writes */
export interface SiloRecording {
    info: {
        version: string;
        status: Record<string, string>;
        silo_status: Record<string, string>;
        force: {bulk_inserter_capacity_bonus: number; belt_stack_size_bonus: number};
        cases: CaseInfo[];
        /** The slots in the tick of the late sources, after what the script put in */
        set: Record<string, Record<Ingredient, number>>;
        errors: string[] | Record<string, never>;
    };
    ticks: number;
    finished: boolean;
    logs: Record<string, SiloLog>;
}

export function parseRecording(text: string): SiloRecording {
    return JSON.parse(text) as SiloRecording;
}

export function loadRecording(run: RunName): SiloRecording {
    return parseRecording(decompressed(path.join(__dirname, "recordings", `${run}.json.zst`)));
}

/** The value in a tick */
export function valueAt(changes: Changes, tick: number): number {
    let low = 0, high = changes.length - 1;
    while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (changes[middle][0] <= tick) low = middle; else high = middle - 1;
    }
    return changes[low][1];
}
