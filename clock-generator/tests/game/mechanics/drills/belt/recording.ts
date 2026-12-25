import fs from "fs";
import path from "path";
import type {BeltCell} from "./cases";

/** A drill in a row: both bars, its status (a key of the info's `status`) and the ore under it */
type DrillRow = [mining: number, bonus: number, status: number, ore: number];
/** Both lanes, left and right, each a flat run of [tile, id, 1/256 tiles to the tile's end, count] */
type Lanes = [number[], number[]];
/** The state after update t, then what the cell took off the end and put on at the start before the next update */
export type Row = [t: number, drills: DrillRow[], lanes: Lanes, took: number, put: number, ground?: [u: number, v: number, count: number][]];

export interface CellRecording {
    factorio: string;
    status: Record<string, string>;
    cell: BeltCell;
    drills: {type: string; speed_bonus: number; productivity_bonus: number; mining_speed: number; mining_time: number;
        drop: {u: number; v: number}; target_tile?: number}[];
    rows: Row[];
    /** For a cell with `joins`: from that update on, for each lane a digit a pair of neighbouring belts, 1 when the game holds them as one line */
    joins?: [t: number, left: string, right: string][];
}

/** What the probe wrote of a game, by cell */
export function readGame(directory: string, cells: BeltCell[]): CellRecording[] {
    const info = JSON.parse(fs.readFileSync(path.join(directory, "info.json"), "utf8"));
    return cells.map((cell, index) => ({factorio: info.factorio, status: info.status, cell, drills: info.cells[index].drills, joins: info.cells[index].joins,
        rows: fs.readFileSync(path.join(directory, `${cell.name}.rows`), "utf8").trimEnd().split("\n").map(line => JSON.parse(line) as Row)}));
}

export interface Stack {tile: number; id: number; at: number; count: number}
export const stacksOf = (lane: number[]): Stack[] =>
    Array.from({length: lane.length / 4}, (_, i) => ({tile: lane[4 * i], id: lane[4 * i + 1], at: lane[4 * i + 2], count: lane[4 * i + 3]}));

export interface Drop {
    t: number;
    drill: number;
    /** 1 left, 2 right */
    lane: number;
    count: number;
    tile: number;
    at: number;
    /** Items the stack it was added to held; 0 for a stack of its own */
    onto: number;
}

/** The lane under the drop spot: 1 left, 2 right, which also takes a spot in the middle of the belt */
export const laneOf = (recording: CellRecording, drill: number) => recording.drills[drill].drop.v < 0 ? 1 : 2;

/** What the drills put on the belt: a stack with an id the row before does not have, or one that grew */
export function dropsOf(recording: CellRecording): Drop[] {
    const {cell, rows} = recording, drops: Drop[] = [];
    const seen = [new Map<number, number>(), new Map<number, number>()];
    for (const [t, , lanes] of rows) lanes.forEach((lane, index) => {
        const now = new Map<number, number>();
        for (const stack of stacksOf(lane)) {
            now.set(stack.id, stack.count);
            const before = seen[index].get(stack.id) ?? 0;
            if (stack.count === before) continue;
            // a fed item starts on tile 1, away from the only drill of a fed cell
            if (cell.feed && stack.tile === 1) continue;
            const near = cell.drills.map((drill, i) => ({i, away: Math.abs(drill.tile - stack.tile + (stack.at - 128) / 256)}))
                .filter(({i}) => cell.drills.length === 1 || laneOf(recording, i) === index + 1).sort((a, b) => a.away - b.away)[0];
            drops.push({t, drill: near?.i ?? -1, lane: index + 1, count: stack.count - before, tile: stack.tile, at: stack.at, onto: before});
        }
        seen[index] = now;
    });
    return drops;
}

/** The updates in which the first drill dropped and still waited: its bars stand, because it holds another full drop */
export const heldAfterDrop = ({rows, status}: CellRecording, drops: Drop[]): number[] => drops.map(drop => drop.t).filter(t => {
    const [mining, bonus, code] = rows[t][1][0], before = rows[t - 1][1][0];
    return status[code] === "waiting_for_space_in_destination" && mining === before[0] && bonus === before[1];
});

/** A turbo belt moves 32/256 of a tile a tick, and two stacks keep 64/256 */
const SPEED = 32, SPACING = 64;
/** Where a stack stands from the belt's start, in 1/256 of a tile */
const placeOf = (stack: {tile: number; at: number}) => stack.tile * 256 - stack.at;
/** Where the game says the drill drops, from the belt's start */
const spotOf = (recording: CellRecording, drill: number) => Math.round((recording.drills[drill].drop.u - 0.5) * 256);

/**
 * Where a stack dropped at `spot` lands among the stacks as they stand after the belt moved: a step past the spot, or 64/256 behind the
 * next stack at or past the spot; undefined where the drill has to wait, because a stack stands at the spot or from the landing to the spot
 */
function landingAt(spot: number, stacks: number[]): number | undefined {
    const landing = Math.min(spot + SPEED, Math.min(...stacks.filter(at => at >= spot)) - SPACING);
    return stacks.some(at => at === spot || at >= landing && at < spot) ? undefined : landing;
}

/** Whether the game holds the belt of a tile and the one after it as one transport line after update t; taken as so where a cell does not log it */
function joinedToNext(recording: CellRecording, lane: number, tile: number, t: number): boolean {
    const state = recording.joins?.filter(([since]) => since <= t).at(-1);
    return state === undefined || state[lane === 1 ? 1 : 2][tile - 1] === "1";
}

/**
 * The drops of a cell with one drill on a moving belt that do not land by `landingAt`: none. A stack on the next belt counts only while the
 * game holds both belts as one line
 */
export function strayLandings(recording: CellRecording, drops: Drop[]): string[] {
    const spot = spotOf(recording, 0);
    return drops.flatMap(drop => {
        const landed = placeOf(drop);
        const tile = recording.cell.drills[0].tile, joined = joinedToNext(recording, drop.lane, tile, drop.t);
        const others = stacksOf(recording.rows[drop.t][2][drop.lane - 1]).filter(stack => joined || stack.tile <= tile).map(placeOf).filter(at => at !== landed);
        const landing = landingAt(spot, others);
        return landing === landed ? [] : [`${recording.cell.name}: at ${drop.t} on ${landed}, not ${landing}`];
    });
}
