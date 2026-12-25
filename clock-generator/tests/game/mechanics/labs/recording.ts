import path from "path";
import {decompressed} from "../../../committed-data.cjs";

/** What probe.lua writes. A column is its values in tick order, `12x30` for 12 in 30 rows; `=bar` is the same as the column `bar` */
interface RawRecording {
    info: LabRecording["info"];
    happened: ResearchEvent[] | Record<string, never>;
    forces: Record<string, Record<string, string>>;
    cells: Record<string, Record<string, string>>;
    trials: Record<string, LabTrial[]>;
    ticks: number;
    problem?: string;
}

export interface ResearchEvent {
    t: number;
    event: string;
    force: string;
    research: string;
    level: number;
    by_script: boolean;
}

export interface LabTrial {
    /** The count the probe set */
    set: number;
    since: number;
    /** The first row with items in the hand: ticks after the count was set, the lab's count and the hand */
    took?: {t: number; count: number; hand: number};
    after: number;
    left: number;
    ticks: number;
}

export interface CellInfo {
    force: string;
    /** What the game reports, read at tick 5 */
    effects: {speed: number; productivity: number; consumption: number; speed_bonus: number; productivity_bonus: number; beacons: number; base_speed: number; drain: number};
    pickup?: string;
    drop?: string;
    hand?: number;
    trials_done?: boolean;
    /** The phase the probe set at tick 10 */
    clock?: {t: number; before: number; phase: number};
    /** What the probe changed after it read tick t */
    applied: {t: number; op: string; count?: number; spoils?: number}[] | Record<string, never>;
}

export type Column = (string | number)[];

export interface LabRecording {
    info: {
        cells: Record<string, CellInfo>;
        forces: Record<string, {speed: number; queue: string; technologies: Record<string, {seconds: number; count: number; level: number; packs: number}>;
            /** What the probe changed, after it read tick t; events say what was researched before */
            applied: {t: number; op: string; before?: {research: string; level: number; progress: string}; result?: boolean; queue?: string}[] | Record<string, never>}>;
        status: Record<string, string>;
        packs: string[];
        /** The pack under test, when it spoils */
        spoiling?: {spoil_ticks: number; result: string; lab_ignores: boolean; time_modifier: number; control: string};
        pressure: number;
        version: string;
    };
    happened: ResearchEvent[];
    /** A row a tick for each force: t, research, level, progress, queue; read and set are the two signals of a circuit with a combinator */
    forces: Record<string, Record<string, Column>>;
    /** A row a tick for each cell: t, status, count, bar, the inserter, its source and the other packs */
    cells: Record<string, Record<string, Column>>;
    trials: Record<string, LabTrial[]>;
    ticks: number;
    /** An error of the probe, which ended the log early */
    problem?: string;
}

export const RECORDINGS_DIR = path.join(__dirname, "recordings");

function columnsOf(raw: Record<string, string>): Record<string, Column> {
    const columns: Record<string, Column> = {};
    const expand = (name: string): Column => columns[name] ??= raw[name].startsWith("=") ? expand(raw[name].slice(1))
        : raw[name].split(" ").flatMap(token => {
            const [, value, times] = /^(.*?)(?:x(\d+))?$/.exec(token)!;
            const read = value !== "" && !Number.isNaN(Number(value)) ? Number(value) : value;
            return Array.from({length: Number(times ?? 1)}, () => read);
        });
    for (const name of Object.keys(raw)) expand(name);
    return columns;
}

export function parseRecording(text: string): LabRecording {
    const raw = JSON.parse(text) as RawRecording;
    const each = (logs: Record<string, Record<string, string>>) => Object.fromEntries(Object.entries(logs).map(([name, log]) => [name, columnsOf(log)]));
    // Lua writes an empty list as {}
    return {...raw, happened: Array.isArray(raw.happened) ? raw.happened : [], forces: each(raw.forces), cells: each(raw.cells)};
}

export function loadRecording(run: string): LabRecording {
    return parseRecording(decompressed(path.join(RECORDINGS_DIR, `${run}.json.zst`)));
}
