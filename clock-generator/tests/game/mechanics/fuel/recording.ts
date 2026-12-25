import path from "path";
import {decompressed} from "../../../committed-data.cjs";

/** What probe.lua writes: the scenarios' facts and a row a tick for each */
export interface FuelRecording {
    info: {
        scenarios: ScenarioInfo[];
        status: Record<string, string>;
        force: {inserter_stack_size_bonus: number; bulk_inserter_capacity_bonus: number};
        /** The largest gap between the entity's energy and its burner's heat in any tick */
        energy_gap: number;
        /** What the prototypes say, in the run that reads them (probe.lua, read_prototypes) */
        prototypes?: {
            burners: Record<string, {fuel_categories: string[]; circuit_wire_distance: number; module_slots: number}>;
            /** Every item one of these burners takes; `burnt_result` is "none" where burning it leaves nothing */
            fuels: Record<string, {categories: string[]; fuel_value: number; burnt_result: string; spoil_ticks: number; spoil_result: string}>;
            burnt_results: Record<string, {categories: string[]; result: string}>;
        };
    };
    columns: string[];
    runs: Record<string, (number | string)[][]>;
}

export interface ScenarioInfo {
    name: string;
    entity: string;
    /** The prototype's energy usage, J a tick */
    energy_usage: number;
    /** The burner's buffer, J */
    heat_capacity: number;
    effectivity: number;
    /** The fuel's value, J */
    fuel_value: number;
    stack_size: number;
    fuel_slots: number;
    crafting_speed?: number;
    mining_speed?: number;
    /** The effects of modules and beacons as the entity reports them, 1 for +100%; in a run with `detail` */
    effects?: {consumption?: number; speed?: number; productivity?: number};
    productivity_bonus?: number;
    /** Items lying on the ground within 6 tiles of the machine at the end of the run, by name; absent when there are none */
    ground_items?: Record<string, number>;
}

export interface FuelRow {
    t: number;
    /** The burner's energy buffer, J */
    heat: number;
    /** What is left of the burning item, J */
    remaining: number;
    /** Items in the fuel slot, not counting the one burning */
    fuel_count: number;
    burning: string;
    progress: number;
    bonus: number;
    status: number;
    /** Items made, taken away or in the output (for a drill, in its chest) */
    output: number;
    finished: number;
    inserter_status: number;
    /** Items in the fuel inserter's hand */
    hand: number;
}

/** A row of a run with `detail`: the doubles are the game's own, written with 17 digits */
export interface DetailRow extends FuelRow {
    heat_capacity: number;
    consumption_bonus: number;
    /** The stack in the fuel slot: "name", or "name:quality" above normal */
    slot_item: string;
    slot_count: number;
    /** The spoiled share of the stack in the slot, 0 to 1 */
    slot_spoiled: number;
    burning_quality: string;
    hand_item: string;
    hand_spoiled: number;
    /** What the machine and the feed's chest hold, by inventory number: `inventoryAt` reads it; "" where it did not change */
    contents: string;
    switched_off: number;
}

export const RECORDINGS_DIR = path.join(__dirname, "recordings");

export function parseRecording(text: string): FuelRecording {
    return JSON.parse(text) as FuelRecording;
}

export function loadRecording(run: string): FuelRecording {
    return parseRecording(decompressed(path.join(RECORDINGS_DIR, `${run}.json.zst`)));
}

export function scenarioOf(recording: FuelRecording, name: string): ScenarioInfo {
    const found = recording.info.scenarios.find(scenario => scenario.name === name);
    if (found === undefined) throw new Error(`no scenario ${name}`);
    return found;
}

export function rowsOf(recording: FuelRecording, name: string): FuelRow[] {
    return recording.runs[name].map(values => Object.fromEntries(recording.columns.map((column, index) => [column, values[index]])) as unknown as FuelRow);
}

export function statusName(recording: FuelRecording, row: FuelRow): string {
    return recording.info.status[String(row.status)] ?? String(row.status);
}

const TEXTS = new Set(["burning", "slot_item", "burning_quality", "hand_item", "contents"]);

export function detailRowsOf(recording: FuelRecording, name: string): DetailRow[] {
    return recording.runs[name].map(values => Object.fromEntries(recording.columns.map((column, index) =>
        [column, TEXTS.has(column) ? values[index] : Number(values[index])])) as unknown as DetailRow);
}

/** The machine's inventories of a detailed run, by the numbers of `defines.inventory` */
export const INVENTORY = {fuel: "1", input: "2", output: "3", trash: "6"} as const;

/** What one of the inventories holds in tick `t`, as "item=count,...", "" when it is empty */
export function inventoryAt(rows: DetailRow[], t: number, inventory: string): string {
    let k = t;
    while (k > 0 && rows[k].contents === "") k--;
    const part = rows[k].contents.split("|").find(it => it.startsWith(`${inventory}:`));
    return part === undefined ? "" : part.slice(inventory.length + 1);
}
