import fs from "fs";
import path from "path";
import {decompressed, readCommittedJson} from "../../../committed-data.cjs";

/** What probe.lua writes: the scenarios' facts and, for each, a row a tick */
export interface DropRecording {
    info: {
        scenarios: DropScenarioInfo[];
        status: Record<string, string>;
        force: {inserter_stack_size_bonus: number; bulk_inserter_capacity_bonus: number; belt_stack_size_bonus: number};
        research_unchanged: boolean;
        factorio: string;
        go: number;
        ticks: number;
        slots: number;
    };
    columns: string[];
    runs: Record<string, RawRow[]>;
}

/** [tick, held, status, stacks], each stack [piece * 8 + line, id, position in 1/256 tile, count * 2 + 1 for copper] */
export type RawRow = [number, number, number, number[][]];

export interface DropScenarioInfo {
    name: string;
    approach: string;
    direction: "north" | "east" | "south" | "west";
    inserter: string;
    quality: string;
    flows: boolean;
    pickup: string;
    drop_target: string;
    /** The drop position the game reports once the chest is filled, in the line's frame from the middle of slot 0: u along the travel, v to the right of it */
    drop: {u: number; v: number};
    pieces: {u: number; kind: string; io?: string; lines: number; /** The side a side belt's piece belongs to */ side?: number; /** A piece of the belt that the line runs onto from the side */ onto?: true; /** Tiles, line by line */ lengths?: number[]}[];
    allow_custom_vectors: boolean;
    /** The lane the hand drops on and the slot, where the scenario names the lane */
    lane?: 1 | 2;
    drop_slot?: number;
    /** [tick, for each pair of neighbouring lines 1 when the game holds them as one line], a row each time it changes: lane 1, lane 2, then the side belts' */
    joins?: [number, string][];
    /** [tick, 1/256 tile from the start of the line, how it was removed] of the stacks taken from the line */
    taken?: [number, number, string][];
}

/** A stack near the drop spot: [0 for the hand's iron or 1 for copper, first tick, place in that tick, then again and again a number of ticks and the 1/256 tile it moved in each] */
export type KeptStack = number[];

/** What the runs that keep the lane have of it besides the hands (lane.ts says what a place is) */
export interface KeptLane {
    /** Length of the drop line, the transport line with the drop spot, in 1/256 tile */
    length: number;
    stacks: KeptStack[];
    /** How many lines of the lane come before the drop line */
    before?: number;
    /** [tick, for each pair of neighbouring lines of the lane 1 when the game holds them as one], a row each time it changes */
    joins?: [number, string][];
    /** [tick, place] of the stacks taken from the lane; a tick's log is written after it, so that stack is no longer among `stacks` */
    taken?: [number, number][];
}

/**
 * What `recordings/` keeps of a run: only what the offline checks read, made from the full recording by trim-recordings.ts.
 * Per scenario: how many rows the log had, and each hand with the stacks it put down.
 */
export interface TrimmedRecording {
    info: {
        scenarios: TrimmedScenarioInfo[];
        force: {belt_stack_size_bonus: number};
        research_unchanged: boolean;
        factorio: string;
    };
    scenarios: Record<string, TrimmedScenario>;
}

export interface TrimmedScenario {
    rows: number;
    hands: TrimmedHand[];
    lane?: KeptLane;
    /** In place of the hands of a scenario watched for long, whose log has no stacks: hands in a row that emptied alike */
    repeated?: RepeatedHand[];
}

/** `emptied`: the ticks after the pickup in which a stack left the hand; `times` hands in a row did so, the first picked up at `pickup` */
export interface RepeatedHand {pickup: number; times: number; emptied: number[]}

export type TrimmedScenarioInfo = Pick<DropScenarioInfo, "name" | "flows" | "pickup" | "drop_target" | "allow_custom_vectors"> & {drop: {u: number}};

/** `drops`: [tick, slot, line, position in 1/256 tile, count, 1 on a belt piece (whose landing has a path along the line)] */
export interface TrimmedHand {
    pickup: number;
    held: number;
    drops: [number, number, number, number, number, number][];
}

export const RECORDINGS_DIR = path.join(__dirname, "recordings");

/** The game writes an empty list of stacks as `{}` */
export function parseRecording(text: string): DropRecording {
    const recording = JSON.parse(text) as DropRecording;
    for (const rows of Object.values(recording.runs)) for (const row of rows) if (!Array.isArray(row[3])) row[3] = [];
    return recording;
}

/** A full recording, as the game wrote it (zstd or plain) */
export function loadFullRecording(file: string): DropRecording {
    return parseRecording(file.endsWith(".zst") ? decompressed(file) : fs.readFileSync(file, "utf8"));
}

/** The kept recording of a run */
export function loadRecording(run: string): TrimmedRecording {
    return readCommittedJson<TrimmedRecording>(path.join(RECORDINGS_DIR, `${run}.json.zst`));
}
