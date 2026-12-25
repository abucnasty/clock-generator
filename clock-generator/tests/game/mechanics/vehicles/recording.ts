import path from "path";
import {decompressed} from "../../../committed-data.cjs";

/** What probe.lua writes: a row a tick for each cell */
export interface VehicleRecording {
    info: {
        /** The game's version */
        version: string;
        inserter_stack_size_bonus: number;
        bulk_inserter_capacity_bonus: number;
        belt_stack_size_bonus: number;
        /** What the game says of the wagon, the vehicles and the loaders: slots, what each fuel and ammunition slot takes, speeds */
        prototypes: Record<string, Record<string, unknown>>;
        cells: Record<string, Record<string, Record<string, unknown>>>;
    };
    columns: Record<string, string[]>;
    cells: Record<string, (number | string)[][]>;
}

/** A tick of a cell: its tick as `t`, and each value under "part.field", such as "in.hand" */
export type Row = Record<string, number | string> & { t: number };

export const RECORDINGS_DIR = path.join(__dirname, "recordings");

export const parseRecording = (text: string): VehicleRecording => JSON.parse(text) as VehicleRecording;

export const loadRecording = (run: string): VehicleRecording => parseRecording(decompressed(path.join(RECORDINGS_DIR, `${run}.json.zst`)));

/** A cell's rows with every value filled in: the log has "=" for one that did not change */
export function rowsOf(recording: VehicleRecording, cell: string): Row[] {
    const columns = recording.columns[cell], last: (number | string)[] = [];
    return recording.cells[cell].map(values => {
        values.forEach((value, index) => {if (value !== "=") last[index] = value;});
        return Object.fromEntries(columns.map((column, index) => [column, last[index]])) as Row;
    });
}
