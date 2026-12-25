import path from "path";
import {decompressed} from "../../../committed-data.cjs";

type Value = number | string;

/** What probe.lua writes: the run's facts and, for each cell, each series as its changes [t, value] */
export interface FillerRecording {
    info: {
        game_version: string;
        mods: Record<string, string>;
        /** defines.entity_status by number */
        status: Record<string, string>;
        force: Record<string, number>;
        /** What of the setup did not hold */
        checks: string[];
        /** The parts in the order they were built */
        cells: {name: string; container: string; productivity?: number; built: {id: string; name: string; quality: string; unit: number; x: number; y: number;
            mines?: string; takes_from?: string; drops_into?: string; stack?: number; speed_bonus?: number; productivity_bonus?: number}[]}[];
        /** For each numbered build the ids of its drills in the order of their entity numbers in a blueprint */
        numbered?: {name: string; when_built: string; at_the_end: string}[];
    };
    first: number;
    last: number;
    cells: Record<string, Record<string, [number, Value][]>>;
}

export function parseRecording(text: string): FillerRecording {
    const recording = JSON.parse(text) as FillerRecording;
    // an empty list comes out of the game's JSON as an object
    const checks = Array.isArray(recording.info.checks) ? recording.info.checks : [];
    return {...recording, info: {...recording.info, checks}};
}

export function loadRecording(run: string): FillerRecording {
    return parseRecording(decompressed(path.join(__dirname, "recordings", `${run}.json.zst`)));
}

/** A series with a value for every row, statuses by name */
export function rowsOf(recording: FillerRecording, cell: string, name: string): Value[] {
    const changes = recording.cells[cell]?.[name];
    if (changes === undefined) throw new Error(`no series ${name} in ${cell}`);
    const rows: Value[] = [];
    let next = 0;
    for (let t = recording.first; t <= recording.last; t++) {
        while (next < changes.length && changes[next][0] <= t) next++;
        const value = changes[next - 1][1];
        rows.push(name.endsWith(".status") ? recording.info.status[String(value)] : value);
    }
    return rows;
}

/** The items of one kind in a list "item=count,..."; 0 when it is not there */
export function countOf(items: Value, item: string): number {
    const found = String(items).split(",").find(part => part.startsWith(`${item}=`));
    return found === undefined ? 0 : Number(found.slice(item.length + 1));
}

/** One take of the taker: the first row that shows it, and the items of each kind put in from the row before it to that row and to the next */
export interface Take {row: number; same: Record<string, number>; next: Record<string, number>}

/** Every take of a cell in order: its hand holds items in the row and none in the row before */
export function takesOf(recording: FillerRecording, cell: string, items: string[]): Take[] {
    const hand = rowsOf(recording, cell, "taker.hand"), contents = rowsOf(recording, cell, "contents");
    const put = (from: number, to: number, taken: Value) => Object.fromEntries(items
        .map((item): [string, number] => [item, countOf(contents[to], item) - countOf(contents[from], item) + countOf(taken, item)])
        .filter(([, count]) => count !== 0));
    return hand.flatMap((held, t) => t === 0 || held === "" || hand[t - 1] !== "" ? []
        : [{row: t, same: put(t - 1, t, held), next: t + 1 < hand.length ? put(t, t + 1, "") : {}}]);
}

/** The takes, counted from 1, in whose tick a drill's bar moved: it dropped the last ore it held and mined again */
export function emptiedAt(recording: FillerRecording, cell: string, drill: string, takes: Take[]): number[] {
    const bar = rowsOf(recording, cell, `${drill}.progress`);
    return takes.flatMap(({row}, k) => bar[row] !== bar[row - 1] ? [k + 1] : []);
}
