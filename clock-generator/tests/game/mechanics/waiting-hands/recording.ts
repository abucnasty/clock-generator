import path from "path";
import {decompressed} from "../../../committed-data.cjs";
import {movesOf, type Stack} from "../waiting-inserters/recording";
import {EVENT, FIRST, type Arm, type BeltCase, type ContainerCase, type HandsRun} from "./cases";

/** What probe.lua writes: the run's facts and, for each cell, each series as its changes [t, value] */
export interface HandsRecording {
    info: {
        game_version: string;
        /** defines.entity_status by number */
        status: Record<string, string>;
        /** What of the setup did not hold */
        checks: string[];
        cells: {name: string; arms: Record<string, {quality: string; stack: number; from: string; to: string}>}[];
    };
    first: number;
    last: number;
    cells: Record<string, Record<string, [number, number | string][]>>;
}

export function parseRecording(text: string): HandsRecording {
    const recording = JSON.parse(text) as HandsRecording;
    // an empty list comes out of the game's JSON as an object
    return {...recording, info: {...recording.info, checks: Array.isArray(recording.info.checks) ? recording.info.checks : []}};
}
export const loadRecording = (run: string): HandsRecording => parseRecording(decompressed(path.join(__dirname, "recordings", `${run}.json.zst`)));

/** One series of a cell, a value for every row */
export function seriesOf<T extends number | string = number>(recording: HandsRecording, cell: string, name: string): T[] {
    const changes = recording.cells[cell]?.[name];
    if (changes === undefined) throw new Error(`no series ${name} of cell ${cell}`);
    let next = 0;
    return Array.from({length: recording.last + 1}, (_, row) => {
        while (next < changes.length && changes[next][0] <= row) next++;
        return changes[next - 1][1] as T;
    });
}
export const statusOf = (recording: HandsRecording, cell: string, arm: string): string[] =>
    seriesOf(recording, cell, `${arm}.status`).map(status => recording.info.status[String(status)]);

/** Every stack of single items on a lane, from the end of the belt on, row by row */
export const laneOf = (recording: HandsRecording, cell: string, lane: 1 | 2): Stack[][] =>
    seriesOf<string>(recording, cell, `lane${lane}`).map(row => row.split(" ").filter(word => word !== "").flatMap(word => {
        const [, place, item, count, stacks] = /^(-?\d+)(\D)(\d+)x(\d+)$/.exec(word)!;
        return Array.from({length: Number(stacks)}, (_, k) => ({place: Number(place) + 64 * k, item, count: Number(count)}));
    }));

/** The tick in which a machine starts its one craft: a plate goes. The three cables are used in the tick they come in, so no row shows them */
export const craftOf = (recording: HandsRecording, cell: string, machine: "M" | "N"): number =>
    seriesOf(recording, cell, `${machine}:A`).findIndex((plates, row, all) => row > 412 && plates < all[row - 1]) - 1;

type Winner = "V" | "W" | "nobody" | "both";
const winnerOf = (v: boolean, w: boolean): Winner => v ? w ? "both" : "V" : w ? "W" : "nobody";

/** Who gets the item or the place that comes to a container in tick 80 */
export function atContainer(recording: HandsRecording, {name, what}: ContainerCase): Winner {
    const hand = (arm: string) => seriesOf(recording, name, `${arm}.hand`), v = hand("V"), w = hand("W");
    if (what.includes("-items-")) return winnerOf(v[EVENT + 2] === 1, w[EVENT + 2] === 1);
    if (what.endsWith("-part")) return winnerOf(v[EVENT + 2] < 16, w[EVENT + 2] < 8);
    // both fetch a plate in tick 81 and are back with it in tick 85
    return winnerOf(v[EVENT + 7] === 0, w[EVENT + 7] === 0);
}

/** Who takes a plate from the belt in the tick after the craft. Where V brings a plate of its own, W takes one only if it acts before V */
export function atBelt(recording: HandsRecording, {name, arms, craft}: BeltCase): {first: Winner; pair?: "P" | "Q"} {
    const took = (arm: string) => {
        if (!arms.some(({id}) => id === arm)) return false;
        const hand = seriesOf(recording, name, `${arm}.hand`);
        return hand[craft + 2] === hand[craft + 1] + 1;
    };
    if (arms.some(({id}) => id === "P")) return {first: winnerOf(took("V"), took("W")), pair: took("P") === took("Q") ? undefined : took("P") ? "P" : "Q"};
    return {first: took("W") ? "W" : arms.some(({id}) => id === "V") ? "V" : "nobody"};
}

/** Rows from which on a lane of a belt is one line in every build */
export const SETTLED = 435;
/**
 * Why a cell is not counted, undefined when it is. The line in front of W has to stay the same until the contest, since a split or
 * a join could wake an inserter, and the lane that X starts has to be one line from X to W for as long as it runs
 */
export function splitAt(recording: HandsRecording, {name, craft, arms}: BeltCase): string | undefined {
    // where the belt has stopped again and W is always on, only the rows from the one before V is set free on count
    const from = arms.some(({switched}) => switched) || craft < STANDS_AGAIN ? SETTLED : craft - 3;
    // digit k stands between tile k and tile k + 1
    const joins = (lane: 1 | 2) => seriesOf<string>(recording, name, `joins${lane}`);
    if (arms.some(({id}) => id === "X")) {
        const last = movesOf(laneOf(recording, name, 2)).filter(tick => tick <= craft).at(-1)!;
        for (let row = SETTLED; row <= last; row++) if (joins(2)[row].slice(4, 10).includes("0")) return `lane 2 is split between X and W in row ${row}`;
    }
    for (const lane of [1, 2] as const) {
        const rows = joins(lane).map(row => row.slice(1, 7));
        for (let row = from + 1; row < craft + 2; row++) if (rows[row] !== rows[from]) return `lane ${lane} is split or joined in front of W in row ${row}`;
    }
    return undefined;
}
/** The lane that X starts has closed its gap long before this row */
const STANDS_AGAIN = 482;

/** What a cell does not do as it is meant to, up to its contest */
export function setupFaults(recording: HandsRecording, {containers, belts}: HandsRun): string[] {
    return [...containers, ...belts].flatMap(cell => {
        const faults: string[] = [], hold = (ok: boolean, what: string) => {if (!ok) faults.push(`${cell.name} (${cell.what}): ${what}`);};
        const end = "craft" in cell ? cell.craft + 2 : EVENT + 7;
        for (const arm of cell.arms) switchFaults(statusOf(recording, cell.name, arm.id), arm, end, hold);
        const hand = (arm: string) => seriesOf(recording, cell.name, `${arm}.hand`);
        if (!("craft" in cell)) {
            // V and W wait since long before the last item or place comes, over the place they take from
            if (!cell.what.endsWith("-part")) for (const id of ["V", "W"]) hold(stays(hand(id), 31, EVENT) && hand(id)[31] === 0, `${id} does not wait with an empty hand`);
            else hold(stays(hand("W"), 31, EVENT) && hand("W")[31] === 8 && stays(hand("V"), 0, EVENT), "W does not wait with 8, V with 16");
            return faults;
        }
        const crafts = cell.machines.map(({id}) => craftOf(recording, cell.name, id)), {craft} = cell;
        hold(crafts.every(tick => tick === craft), `the craft starts in tick ${crafts.join(" and ")}`);
        const plates = cell.machines.map(({id}) => seriesOf(recording, cell.name, `${id}:A`));
        hold(plates.every(row => stays(row, 412, craft) && row[412] === 3 && row[craft + 1] === 2), "a machine does not hold 3 plates until its craft");
        const waits = cell.arms.filter(({id}) => ["W", "P", "Q"].includes(id) || id === "V" && cell.machines.length > 1);
        for (const {id, stack} of waits) hold(stays(hand(id), 412, craft + 1) && hand(id)[412] === stack - 1, `the hand of ${id} changes before the contest`);
        // V with a plate of its own drops it in the tick after the craft, whoever is first
        if (cell.machines.length === 1 && cell.arms.some(({id}) => id === "V")) hold(stays(hand("V"), 0, craft + 1) && hand("V")[0] === 1 && hand("V")[craft + 2] === 0, "V does not drop in the tick after the craft");
        const lane = laneOf(recording, cell.name, 2), front = lane.map(row => JSON.stringify(row.filter(({place}) => place < 9 * 256)));
        hold(stays(front, SETTLED, craft + 1), "the stacks in front of W move");
        hold(movesOf(laneOf(recording, cell.name, 1)).every(tick => tick < SETTLED || tick > craft), "the other lane moves");
        const moves = movesOf(lane).filter(tick => tick >= SETTLED && tick <= craft);
        if (cell.arms.every(({id}) => id !== "X")) hold(moves.length === 0, "the lane moves");
        else {
            hold(moves[0] === FIRST + 1 && moves.every((tick, k) => tick === moves[0] + k), "the lane does not run from tick 451 on without a pause");
            hold(craft < STANDS_AGAIN ? moves.at(-1) === craft : moves.at(-1)! < STANDS_AGAIN, "the lane does not run, or stand again, at the craft");
        }
        return faults;
    });
}
const stays = <T>(rows: T[], from: number, to: number) => rows.slice(from, to + 1).every(value => value === rows[from]);

/** Held by the script until its tick, and off from the update of `off` until the one of `on`. The first rows show the start of the game */
function switchFaults(status: string[], {id, held = 0, once, switched}: Arm, end: number, hold: (ok: boolean, what: string) => void) {
    const rows = (name: string) => status.flatMap((value, row) => row >= 3 && row <= end && value === name ? [row] : []);
    const script = rows("disabled_by_script").filter(row => !once || row <= held), circuit = rows("disabled_by_control_behavior");
    hold(script.length === Math.max(0, held - 3) && (held <= 3 || script.at(-1) === held - 1), `${id} is not set free in tick ${held}`);
    const {off, on} = switched ?? {off: 0, on: 0};
    hold(circuit.length === on - off && (on === off || circuit[0] === off), `${id} is not switched off from ${off} to ${on}`);
}
