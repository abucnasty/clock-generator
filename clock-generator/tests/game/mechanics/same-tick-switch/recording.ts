import path from "path";
import {decompressed} from "../../../committed-data.cjs";
import {SWITCH_CELLS, type SwitchCell} from "./cases";

/** What probe.lua writes: per cell a row a tick, in the order of info.columns */
export interface SwitchRecording {
    info: {
        game_version: string;
        columns: string[];
        status: Record<string, string>;
        /** The conditions of the setup that did not hold */
        checks: string[] | Record<string, never>;
        cells: {name: string; inserters: Record<"A" | "B", number>; deciders: Record<"A" | "B", number>}[];
    };
    cells: Record<string, number[][]>;
}

export const parseRecording = (text: string) => JSON.parse(text) as SwitchRecording;

export const loadRecording = () => parseRecording(decompressed(path.join(__dirname, "recordings/same-tick-switch.json.zst")));

/** The rows of a cell as records keyed by column name; row t is the state before the update of tick t */
export function rowsOf(recording: SwitchRecording, cell: string): Record<string, number>[] {
    return recording.cells[cell].map(row => Object.fromEntries(recording.info.columns.map((column, index) => [column, row[index]])));
}

export const cellNamed = (name: string): SwitchCell => SWITCH_CELLS.find(cell => cell.name === name)!;
