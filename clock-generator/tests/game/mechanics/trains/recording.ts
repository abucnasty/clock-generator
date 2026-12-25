import path from "path";
import {decompressed} from "../../../committed-data.cjs";

/** What probe.lua writes: a row a tick for each line, and the train state events */
export interface TrainRecording {
    info: {
        /** The game's version */
        version: string;
        status: Record<string, string>;
        state: Record<string, string>;
        inserter_stack_size_bonus: number;
        bulk_inserter_capacity_bonus: number;
        train_braking_force_bonus: number;
    };
    columns: Record<string, string[]>;
    lines: Record<string, (number | string)[][]>;
    /** `tick`: the tick the game raised the event in; its new state is read in the row of the next tick */
    events: { line: string; train: number; tick: number; from: string; to: string }[];
}

export interface TrainRow {
    state: string;
    speed: number;
    /** The stop the train stands at, "" for none */
    station: string;
    /** The wagon's centre, from the train stop of the station */
    wagon_y: number;
    /** The wagon's slots, "item:count" each */
    slots: string[];
}

export interface InserterRow {
    status: string;
    /** "item:count", "" for an empty hand */
    hand: string;
    /** The hand from the inserter's own place: west (the pickup side) is negative */
    hand_x: number;
    hand_y: number;
    pickup: string;
    drop: string;
    /** Items in its chest */
    chest: number;
}

export interface LineRow { t: number; trains: TrainRow[]; inserters: InserterRow[] }

export const RECORDINGS_DIR = path.join(__dirname, "recordings");

export const parseRecording = (text: string): TrainRecording => JSON.parse(text) as TrainRecording;

export const loadRecording = (run: string): TrainRecording => parseRecording(decompressed(path.join(RECORDINGS_DIR, `${run}.json.zst`)));

/** A line's rows, with the states and statuses by name and the slots of every tick */
export function rowsOf(recording: TrainRecording, line: string): LineRow[] {
    const columns = recording.columns[line], slots: string[][] = [];
    return recording.lines[line].map(values => {
        const row: LineRow = {t: Number(values[0]), trains: [], inserters: []};
        columns.forEach((column, index) => {
            const [, kind, number, field] = /^(train|inserter)(\d+)\.(\w+)$/.exec(column) ?? [];
            if (kind === undefined) return;
            const at = Number(number) - 1, value = values[index];
            const part = ((kind === "train" ? row.trains : row.inserters)[at] ??= {} as never) as unknown as Record<string, unknown>;
            if (field === "slots") {
                if (value !== "=") slots[at] = value === "" ? [] : String(value).split("|");
                part.slots = slots[at];
            } else part[field] = field === "state" ? recording.info.state[String(value)] : field === "status" ? recording.info.status[String(value)] : value;
        });
        return row;
    });
}
