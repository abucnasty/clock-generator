import path from "path";
import {decompressed} from "../../../committed-data.cjs";
import {SWING, TAKE, type LoaderCell, type LoaderRun} from "./cases";

type Id = "loader" | "taker";
interface ArmFacts {name: string; quality: string; unit: number; stack: number; pickup: [number, number]; drop: [number, number]}

/** What probe.lua writes: the run's facts and, for each cell, each series as its changes [t, value] */
export interface LoaderRecording {
    info: {
        game_version: string;
        mods: Record<string, string>;
        /** defines.entity_status by number */
        status: Record<string, string>;
        force: Record<string, number>;
        /** What of the setup did not hold */
        checks: string[];
        cells: {name: string; container: string; slots: number; arms: Record<Id, ArmFacts>}[];
    };
    first: number;
    last: number;
    cells: Record<string, Record<string, [number, number][]>>;
}

export function parseRecording(text: string): LoaderRecording {
    const recording = JSON.parse(text) as LoaderRecording;
    // an empty list comes out of the game's JSON as an object
    const checks = Array.isArray(recording.info.checks) ? recording.info.checks : [];
    return {...recording, info: {...recording.info, checks}};
}

export function loadRecording(run: string): LoaderRecording {
    return parseRecording(decompressed(path.join(__dirname, "recordings", `${run}.json.zst`)));
}

/** A cell before the game's update of one tick */
export interface Row {contents: number; loader: ArmRow; taker: ArmRow}
/** `over`: where the hand is, over the place it takes from, over the place it drops at, or on its way */
export interface ArmRow {hand: number; status: string; over: "pickup" | "drop" | "way"}

/** Hands rest within 0.36 tiles of the two places */
const NEAR = 0.4;

export function rowsOf(recording: LoaderRecording, cell: string): Row[] {
    const facts = recording.info.cells.find(({name}) => name === cell), series = recording.cells[cell];
    if (facts === undefined || series === undefined) throw new Error(`no cell ${cell}`);
    const read = (name: string) => {
        const changes = series[name];
        let next = 0;
        return Array.from({length: recording.last - recording.first + 1}, (_, k) => {
            while (next < changes.length && changes[next][0] <= recording.first + k) next++;
            return changes[next - 1][1];
        });
    };
    const arm = (id: Id): ArmRow[] => {
        const [hand, status, x, y] = ["hand", "status", "x", "y"].map(name => read(`${id}.${name}`));
        const near = (t: number, [to_x, to_y]: [number, number]) => Math.hypot(x[t] - to_x, y[t] - to_y) < NEAR;
        const {pickup, drop} = facts.arms[id];
        return hand.map((held, t) => ({hand: held, status: recording.info.status[String(status[t])], over: near(t, pickup) ? "pickup" : near(t, drop) ? "drop" : "way"}));
    };
    const loader = arm("loader"), taker = arm("taker");
    return read("contents").map((contents, t) => ({contents, loader: loader[t], taker: taker[t]}));
}

/** The rows in which a hand has more items than in the row before (`takes`) or fewer (`drops`) */
export const takes = (rows: Row[], id: Id): number[] => rows.flatMap((row, t) => t > 0 && row[id].hand > rows[t - 1][id].hand ? [t] : []);
export const drops = (rows: Row[], id: Id): number[] => rows.flatMap((row, t) => t > 0 && row[id].hand < rows[t - 1][id].hand ? [t] : []);

/** What of a cell's setup does not hold in the rows up to the first take, of a run with takes or without */
export function setupFaults(rows: Row[], cell: LoaderCell, run: LoaderRun): string[] {
    const faults: string[] = [], take = TAKE - run.earlier, {loader} = cell;
    const hold = (ok: boolean, what: string) => {if (!ok) faults.push(`${cell.name}: ${what}`);};
    const before = rows.slice(0, take + 1);
    hold(before.every(row => row.contents === cell.contents), "the container changed before the first take");
    if (cell.contents === 0) {
        hold(rows[take].taker.over === "pickup" && rows[take].taker.hand === 0, "the taker does not wait over the container");
        hold(rows[take + SWING].loader.over !== "drop" && rows[take + SWING + 1].loader.over === "drop", "the loader arrives in another tick");
        return faults;
    }
    hold(before.every((row, t) => t < 1 || row.taker.hand <= rows[t - 1].taker.hand), "a take before the first one");
    // a taker that comes back in the tick of the take was on its way in the row before
    if (cell.taker.hand) hold(rows[take].taker.over !== "pickup" && rows[take + 1].taker.over === "pickup", "the taker comes back in another tick");
    else hold(rows[take].taker.over === "pickup", "the taker is not over the container");
    if (cell.arrives !== undefined) {
        const row = cell.arrives - run.earlier + 1;
        hold(rows[row - 1].loader.over === "way" && rows[row].loader.over === "drop", "the loader arrives in another tick");
        if (run.no_takes) hold(rows[row].loader.hand === 16 && rows[row].loader.status === "waiting_for_space_in_destination", "the loader does not wait with a full hand");
        return faults;
    }
    hold(rows[take].loader.over === "drop" && rows[take].loader.hand === loader.stack, "the loader does not wait over the container with a full hand");
    if (loader.switched) {
        const {off, on} = loader.switched, first = on - run.earlier;
        const disabled = (t: number) => rows[t].loader.status === "disabled_by_control_behavior";
        hold(!disabled(off - 1) && rows[off - 1].loader.over === "drop", "the loader was not over the container when it was switched off");
        hold(rows.slice(off, first).every((_, k) => disabled(off + k)) && !disabled(first), "the loader is switched in another tick");
    } else hold(rows[take].loader.status === "waiting_for_space_in_destination", "the loader does not wait for space");
    return faults;
}
