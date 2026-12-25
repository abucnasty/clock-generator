import path from "path";
import {decompressed} from "../../../committed-data.cjs";

interface Part {type: string; name: string; amount: number; extra_count_fraction?: number; independent_probability?: number}

/** What the game says of a recycler and its recipe */
export interface CellInfo {
    name: string;
    columns: string[];
    recipe: string;
    energy_required: number;
    ingredients: Part[];
    products: Part[];
    crafting_speed: number;
}

export interface RecyclerStopRecording {
    info: {version: string; status: Record<string, string>; cells: CellInfo[]};
    /** A row for every tick in which anything but the progress changed */
    logs: Record<string, number[][]>;
}

export const parseRecording = (text: string) => JSON.parse(text) as RecyclerStopRecording;
export const loadRecording = () => parseRecording(decompressed(path.join(__dirname, "recordings", "recycler-stop.json.zst")));
