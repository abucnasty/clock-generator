import path from "path";
import {decompressed} from "../../../committed-data.cjs";
import {SWING, TAKE, type LoaderCell, type LoaderRun} from "./cases";

type Id = "loader" | "taker";
interface DrillFacts {name: string; quality: string; unit: number; speed_bonus: number; productivity_bonus: number}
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
        cells: {name: string; container: string; slots: number; arms: Record<string, ArmFacts>; drill?: DrillFacts}[];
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

/** One series of a cell, a value for every row */
export function seriesOf(recording: LoaderRecording, cell: string, name: string): number[] {
    const changes = recording.cells[cell]?.[name];
    if (changes === undefined) throw new Error(`no series ${name} of cell ${cell}`);
    let next = 0;
    return Array.from({length: recording.last - recording.first + 1}, (_, k) => {
        while (next < changes.length && changes[next][0] <= recording.first + k) next++;
        return changes[next - 1][1];
    });
}

/** The names the game gives the status of an inserter or a drill, row by row */
export const statusOf = (recording: LoaderRecording, cell: string, id: string): string[] =>
    seriesOf(recording, cell, `${id}.status`).map(status => recording.info.status[String(status)]);

/** Whether the update of tick `t` brings the hand to rest over the place `over`: it comes no nearer afterwards */
export function arrivesIn(recording: LoaderRecording, cell: string, id: string, over: "pickup" | "drop", t: number): boolean {
    const facts = recording.info.cells.find(({name}) => name === cell)!.arms[id], [to_x, to_y] = facts[over];
    const x = seriesOf(recording, cell, `${id}.x`), y = seriesOf(recording, cell, `${id}.y`);
    const [before, arrived, after] = [t, t + 1, t + 2].map(row => Math.hypot(x[row] - to_x, y[row] - to_y));
    return arrived < NEAR && before > arrived + 1e-3 && after > arrived - 1e-3;
}

/** One inserter of a cell, row by row */
export function armOf(recording: LoaderRecording, cell: string, id: string): ArmRow[] {
    const facts = recording.info.cells.find(({name}) => name === cell)?.arms[id];
    if (facts === undefined) throw new Error(`no inserter ${id} in cell ${cell}`);
    const [hand, x, y] = ["hand", "x", "y"].map(name => seriesOf(recording, cell, `${id}.${name}`));
    const near = (t: number, [to_x, to_y]: [number, number]) => Math.hypot(x[t] - to_x, y[t] - to_y) < NEAR;
    return statusOf(recording, cell, id).map((status, t) => ({hand: hand[t], status, over: near(t, facts.pickup) ? "pickup" : near(t, facts.drop) ? "drop" : "way"}));
}

export function rowsOf(recording: LoaderRecording, cell: string): Row[] {
    const loader = armOf(recording, cell, "loader"), taker = armOf(recording, cell, "taker");
    return seriesOf(recording, cell, "contents").map((contents, t) => ({contents, loader: loader[t], taker: taker[t]}));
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
