import path from "path";
import {decompressed} from "../../../committed-data.cjs";
import {FIRST, SETTLED, type Contest, type WaitingArm, type WaitingCell, type WaitingRun} from "./cases";

interface ArmFacts {
    name: string;
    quality: string;
    unit: number;
    stack: number;
    /** A box of the cell or `tile <n>` */
    from: string;
    to: string;
    pickup: [number, number];
    drop: [number, number];
}

/** What probe.lua writes: the run's facts and, for each cell, each series as its changes [t, value] */
export interface WaitingRecording {
    info: {
        game_version: string;
        mods: Record<string, string>;
        /** defines.entity_status by number */
        status: Record<string, string>;
        force: Record<string, number>;
        belt_stack: Record<string, number>;
        /** What of the setup did not hold */
        checks: string[];
        cells: {name: string; slots: Record<string, number>; arms: Record<string, ArmFacts>}[];
    };
    first: number;
    last: number;
    cells: Record<string, Record<string, [number, number | string][]>>;
}

export function parseRecording(text: string): WaitingRecording {
    const recording = JSON.parse(text) as WaitingRecording;
    // an empty list comes out of the game's JSON as an object
    const checks = Array.isArray(recording.info.checks) ? recording.info.checks : [];
    return {...recording, info: {...recording.info, checks}};
}

export const loadRecording = (run: string): WaitingRecording =>
    parseRecording(decompressed(path.join(__dirname, "recordings", `${run}.json.zst`)));

/** The run as the probe takes it: the inserters as a list, because their order is the build order */
export const probeOptions = (run: WaitingRun) => ({...run,
    cells: run.cells.map(cell => ({...cell, arms: Object.entries(cell.arms).map(([id, arm]) => ({...arm, id}))}))});

/** One series of a cell, a value for every row */
function seriesOf(recording: WaitingRecording, cell: string, name: string): (number | string)[] {
    const changes = recording.cells[cell]?.[name];
    if (changes === undefined) throw new Error(`no series ${name} of cell ${cell}`);
    let next = 0;
    return Array.from({length: recording.last - recording.first + 1}, (_, k) => {
        while (next < changes.length && changes[next][0] <= recording.first + k) next++;
        return changes[next - 1][1];
    });
}
const numbers = (recording: WaitingRecording, cell: string, name: string) => seriesOf(recording, cell, name) as number[];

export const handOf = (recording: WaitingRecording, cell: string, arm: string): number[] => numbers(recording, cell, `${arm}.hand`);
/** The names the game gives the status of an inserter, row by row */
export const statusOf = (recording: WaitingRecording, cell: string, arm: string): string[] =>
    numbers(recording, cell, `${arm}.status`).map(status => recording.info.status[String(status)]);

export interface Stack {place: number; item: string; count: number}
/** Every stack on a lane, from the end of the line on, row by row */
export const laneOf = (recording: WaitingRecording, cell: string, lane: 1 | 2): Stack[][] =>
    (seriesOf(recording, cell, `lane${lane}`) as string[]).map(row => row === "" ? [] : row.split(" ").flatMap(word => {
        const [, place, item, count, stacks] = /^(-?\d+)(\D)(\d+)x(\d+)$/.exec(word)!;
        return Array.from({length: Number(stacks)}, (_, k) => ({place: Number(place) + 64 * k, item, count: Number(count)}));
    }));

/**
 * The ticks in whose update a stack of the lane moved. Stacks keep their order, and at most the ones taken or put on differ:
 * a lane moved when no way of leaving those out makes the two rows equal
 */
export function movesOf(lane: Stack[][]): number[] {
    return lane.slice(1).flatMap((row, t) => {
        const places = new Set(lane[t].map(({place}) => place)), now = row.map(({place}) => place);
        const added = now.filter(place => !places.has(place)).length;
        // a drop puts one stack on, and only where the lane is otherwise unchanged is it no motion
        return added > 1 || (added === 1 && row.length <= lane[t].length) ? [t] : [];
    });
}

/** The first row from which on the hand rests over the place it takes from or drops at, from row `from` on */
export function restsFrom(recording: WaitingRecording, cell: string, arm: string, over: Contest["over"], from: number): number | undefined {
    const facts = recording.info.cells.find(({name}) => name === cell)!.arms[arm], [to_x, to_y] = facts[over];
    const x = numbers(recording, cell, `${arm}.x`), y = numbers(recording, cell, `${arm}.y`);
    for (let row = from; row < x.length; row++) {
        const near = Math.hypot(x[row] - to_x, y[row] - to_y) < NEAR;
        // the winner turns round at once, so its hand need not rest: the row in which it comes no nearer counts
        if (near && (row + 1 === x.length || Math.hypot(x[row + 1] - to_x, y[row + 1] - to_y) > Math.hypot(x[row] - to_x, y[row] - to_y) - 1e-3)) return row;
    }
    return undefined;
}
/** Hands rest within 0.36 tiles of the two places */
const NEAR = 0.4;

/** The first tick from `from` on whose update makes the hand fuller or emptier */
export function acts(hand: number[], change: "takes" | "drops", from: number): number | undefined {
    for (let t = from; t + 1 < hand.length; t++) if (change === "takes" ? hand[t + 1] > hand[t] : hand[t + 1] < hand[t]) return t;
    return undefined;
}

export interface Outcome {
    winner: "W" | "V" | undefined;
    /** The tick whose update brings each hand to the place */
    w: number | undefined;
    v: number | undefined;
    /** Both hands came in one tick and one of them acted in it: only then does the winner say who stood in front */
    met: boolean;
}

/** Who of the two got the last item, or the last room. In the row after the tick both hands are there and only one has changed */
export function outcomeOf(recording: WaitingRecording, cell: WaitingCell, {w, v, over}: Contest): Outcome {
    const at = (arm: string): {came?: number; acted?: number} => {
        const hand = handOf(recording, cell.name, arm), held = cell.arms[arm].held;
        // W may have moved an item before the first take or drop, V moves only once it is free
        const free = arm === v && held !== undefined, start = free ? held : cell.first.tick;
        // over a chest both take from, a hand first drops what it holds
        const ready = over === "drop" ? (hand[start] > 0 && free ? start : acts(hand, "takes", start)) : acts(hand, "drops", start);
        if (ready === undefined) return {};
        const came = restsFrom(recording, cell.name, arm, over, ready + 1);
        return {came: came === undefined ? undefined : came - 1, acted: acts(hand, over === "drop" ? "drops" : "takes", ready + 1)};
    };
    const a = at(w), b = at(v), together = a.came !== undefined && a.came === b.came;
    const first = (one: typeof a, other: typeof a) => one.acted !== undefined && (other.acted === undefined || one.acted < other.acted);
    const winner = first(a, b) ? "W" : first(b, a) ? "V" : undefined;
    return {winner, w: a.came, v: b.came, met: together && winner !== undefined && (winner === "W" ? a : b).acted === a.came};
}

/** The tick in which W alone comes to the place of the contest and acts, in a run without rivals */
export function aloneAt(recording: WaitingRecording, cell: WaitingCell, {w, over}: Contest): number | undefined {
    const hand = handOf(recording, cell.name, w), ready = acts(hand, over === "drop" ? "takes" : "drops", cell.first.tick);
    return ready === undefined ? undefined : acts(hand, over === "drop" ? "drops" : "takes", ready + 1);
}

/** The first take or drop of the inserter that starts it all */
export const startOf = (recording: WaitingRecording, cell: WaitingCell): number | undefined => {
    const arm = cell.arms[cell.first.arm] as WaitingArm | undefined;
    return arm && acts(handOf(recording, cell.name, cell.first.arm), arm.once ? "takes" : "drops", Math.max(SETTLED, arm.held ?? 0));
};

/**
 * Why a contest says nothing, undefined when it counts. A lane that moves has to be one line between the inserters until W
 * leaves the belt, and the line W stands at has to stay the same, with no other line joined to it, until the contest
 */
export function voidBy(recording: WaitingRecording, cell: WaitingCell, {w, v, over, meet}: Contest): string | undefined {
    if (!cell.belt) return undefined;
    const {lanes, from, to} = cell.belt.line, free = cell.arms[v].held ?? FIRST, first = Math.min(free, FIRST - 1);
    const joins = (lane: 1 | 2) => seriesOf(recording, cell.name, `joins${lane}`) as string[];
    const left = acts(handOf(recording, cell.name, w), over === "drop" ? "takes" : "drops", cell.first.tick) ?? meet;
    // digit k stands between tile k and tile k + 1
    for (const lane of lanes) for (let t = first; t <= left; t++) if (joins(lane)[t].slice(from, to).includes("0")) return `lane ${lane} is split in row ${t}`;
    const facts = recording.info.cells.find(({name}) => name === cell.name)!.arms[w];
    const tile = Number((over === "drop" ? facts.from : facts.to).replace("tile ", ""));
    for (const lane of [1, 2] as const) for (let t = Math.min(free, FIRST) + 1; t <= meet; t++) {
        const before = joins(lane)[t - 1], now = joins(lane)[t];
        let low = tile, high = tile;
        while (now[low - 1] === "1") low--;
        while (now[high] === "1") high++;
        for (let k = low; k < high; k++) if (before[k] === "0") return `lane ${lane} is joined in row ${t}`;
    }
    return undefined;
}

const waits = (over: Contest["over"], stack: number) => over === "pickup" ? "waiting_for_space_in_destination" : stack > 1 ? "waiting_for_more_items" : "waiting_for_source_items";

/** What of the setup does not hold in the rows before the first take or drop */
export function setupFaults(recording: WaitingRecording, run: WaitingRun): string[] {
    return run.cells.flatMap(cell => {
        const faults: string[] = [], facts = recording.info.cells.find(({name}) => name === cell.name)!;
        const hold = (ok: boolean, what: string) => {if (!ok) faults.push(`${cell.name}: ${what}`);};
        for (const [id, arm] of Object.entries(cell.arms)) {
            hold(facts.arms[id].stack === arm.stack, `${id} has a hand of ${facts.arms[id].stack}`);
            hold(facts.arms[id].from !== "nothing" && facts.arms[id].to !== "nothing", `${id} goes from ${facts.arms[id].from} to ${facts.arms[id].to}`);
        }
        const start = startOf(recording, cell) ?? cell.first.tick;
        if (cell.belt && !cell.flows) for (const lane of [1, 2] as const) {
            const early = movesOf(laneOf(recording, cell.name, lane)).filter(t => t >= SETTLED && t < start);
            hold(early.length === 0, `lane ${lane} moves before the first take or drop, in ${early.join(", ")}`);
        }
        const waiting = cell.contests.length > 0 ? cell.contests.map(({w, over}) => ({w, over})) : [{w: "WA", over: "drop" as const}, {w: "WR", over: "pickup" as const}];
        for (const {w, over} of waiting) if (!cell.flows) {
            const status = statusOf(recording, cell.name, w).slice(SETTLED, start + 1);
            hold(status.every(name => name === waits(over, cell.arms[w].stack)), `${w} does not wait before the first take or drop: ${[...new Set(status)].join(", ")}`);
        }
        return faults;
    });
}
