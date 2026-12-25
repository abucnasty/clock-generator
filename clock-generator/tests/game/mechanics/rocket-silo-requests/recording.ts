import path from "path";
import {decompressed} from "../../../committed-data.cjs";

type Value = number | string | boolean;

/** What probe.lua writes: the run's facts and, for each cell, each series as its changes [t, value] */
export interface SiloRecording {
    info: {
        /** defines.entity_status and defines.rocket_silo_status by number */
        status: Record<string, string>;
        silo_status: Record<string, string>;
        force: Record<string, number>;
        orders: {cell: string; t: number; launched: boolean}[];
        /** Items that fill a rocket by weight */
        rocket_loads: Record<string, number>;
        /** The game's events: `t` is the tick in which the event was raised, counted from the start */
        events: {name: string; t: number; cell?: string | number}[];
        /** What of the setup did not hold */
        checks: string[];
        cells: {name: string; crafting_speed: number; quality: string; inserters: {x: number; pickup: string; drop: string}[];
            drill?: {speed_bonus: number; productivity_bonus: number; drop: string}}[];
    };
    first: number;
    last: number;
    cells: Record<string, Record<string, [number, Value][]>>;
    /** Each platform: whether its request stands, the items on their way to it and those it has */
    platforms: Record<string, Record<string, [number, Value][]>>;
}

/** An empty list comes out of the game's JSON as an object */
const list = <T>(value: T[] | Record<string, never>): T[] => Array.isArray(value) ? value : [];

export function parseRecording(text: string): SiloRecording {
    const recording = JSON.parse(text) as SiloRecording;
    const {info} = recording;
    return {...recording, info: {...info, checks: list(info.checks), events: list(info.events), orders: list(info.orders),
        cells: list(info.cells).map(cell => ({...cell, inserters: list(cell.inserters)}))}};
}

export function loadRecording(run: string): SiloRecording {
    return parseRecording(decompressed(path.join(__dirname, "recordings", `${run}.json.zst`)));
}

/** The changes of one of a cell's series, the first entry its value in the recording's first row */
export function changesOf(recording: SiloRecording, cell: string, name: string): [number, Value][] {
    const changes = recording.cells[cell]?.[name];
    if (changes === undefined) throw new Error(`no series ${name} in ${cell}`);
    return changes;
}

/** The changes of one of a platform's series */
export function platformChangesOf(recording: SiloRecording, platform: string, name: string): [number, Value][] {
    const changes = recording.platforms[platform]?.[name];
    if (changes === undefined) throw new Error(`no series ${name} in platform ${platform}`);
    return changes;
}

/** What the series reads in row `t`: the state before the game's update of tick `t` */
export function at(recording: SiloRecording, cell: string, name: string, t: number): Value {
    if (t < recording.first || t > recording.last) throw new Error(`row ${t} was not recorded`);
    let value: Value | undefined;
    for (const [tick, now] of changesOf(recording, cell, name)) {
        if (tick > t) break;
        value = now;
    }
    return value!;
}

/** The rows from `from` to `to` in which the series changed, with the new value */
export function between(recording: SiloRecording, cell: string, name: string, from: number, to: number): [number, Value][] {
    return changesOf(recording, cell, name).filter(([t]) => t >= from && t <= to && t > recording.first);
}

/** The items of one kind in a list "item=count,..."; 0 when it is not there */
export function countOf(items: Value, item: string): number {
    const found = String(items).split(",").find(part => part.startsWith(`${item}=`));
    return found === undefined ? 0 : Number(found.slice(item.length + 1));
}
