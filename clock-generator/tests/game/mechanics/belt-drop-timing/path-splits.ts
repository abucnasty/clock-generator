import path from "path";
import {readCommittedJson} from "../../../committed-data.cjs";
import type {DropRun, PathTouch} from "./cases";
import {DropRecording, RECORDINGS_DIR} from "./recording";

/** What recordings/ keeps of a line of any pieces: its touches and which neighbouring lines the game held as one. Ticks count from the line's `go` */
export interface KeptPath {
    name: string;
    ends: string;
    pieces: string[];
    /** `first`: the tick in which its first stack is on the line */
    touches: (Pick<PathTouch, "kind" | "piece" | "lane" | "inline"> & {first: number})[];
    /** The transport lines of each lane along the travel, in 1/256 tile: a tunnel comes after its entrance, the loader or the splitter's input last */
    lengths: [number[], number[]];
    /** [tick, for each pair of neighbouring lines 1 when the game holds them as one: lane 1, lane 2], a row each time it changes */
    joins: [number, string][];
    /** The last tick of the log of `joins` */
    end: number;
}
export interface KeptPaths {factorio: string; belt_stack: number; paths: KeptPath[]}

export function keepPaths(full: DropRecording, run: DropRun): KeptPaths {
    const last = Math.max(...run.scenarios.map(it => (it.go ?? run.go) + (it.ticks ?? run.ticks)));
    const paths = run.scenarios.flatMap((scenario): KeptPath[] => {
        if (!scenario.path) return [];
        const {pieces, ends, touches} = scenario.path, go = scenario.go!;
        const info = full.info.scenarios.find(it => it.name === scenario.name) as unknown as {pieces: {u: number}[]; held: [number, number, number][]; joins: [number, string][]; lane_lengths: [number[], number[]]};
        // the slot of a side belt says which touch it is
        const from = new Map<number, number>(), landed = new Map<number, number>();
        for (const [tick, , , stacks] of full.runs[scenario.name]!) for (const [code, id] of stacks) {
            const slot = info.pieces[(code! >> 3) - 1]!.u;
            if (slot > 100 && slot < 190) from.set(id!, slot - 100);
            else if (slot <= pieces.length && from.has(id!) && !landed.has(from.get(id!)!)) landed.set(from.get(id!)!, tick);
        }
        for (const [tick, touch, count] of Object.values(info.held)) if (count === 0 && !landed.has(touch)) landed.set(touch, tick);
        return [{name: scenario.name, ends, pieces, lengths: info.lane_lengths, end: last - go, joins: info.joins.map(([tick, pairs]) => [tick - go, pairs]),
            touches: touches.map(({kind, piece, lane, inline}, index) => ({kind, piece, lane, ...(inline && {inline}), first: landed.get(index + 1)! - go}))}];
    });
    return {factorio: full.info.factorio, belt_stack: full.info.force.belt_stack_size_bonus + 1, paths};
}
export const loadPaths = (run: string): KeptPaths => readCommittedJson<KeptPaths>(path.join(RECORDINGS_DIR, `${run}.json.zst`));

/** The pairs of a lane at a tick, "1" where two neighbours are one line */
export const pairsAt = (kept: KeptPath, lane: 1 | 2, tick: number): string => kept.joins.filter(([at]) => at <= tick).at(-1)![1].split(" ")[lane - 1]!;

/**
 * A lane at a tick as words along the travel, with | where the game splits it: b a belt, L and R a turn (in or out: this lane is the inner or the outer one), i<n> an
 * entrance and t<n> its tunnel with n free tiles, o an exit, then the loader or the splitter's input. Behind a piece what has touched it by then: d a hand beside the
 * line, D a hand in the tunnel, s a side belt.
 */
export function laneText(kept: KeptPath, lane: 1 | 2, tick: number): string {
    const words = kept.pieces.flatMap((piece, index) => {
        const touched = kept.touches.filter(it => it.piece === index + 1 && it.lane === lane && it.first <= tick).map(it => it.kind === "side" ? "s" : it.inline ? "D" : "d").join("");
        const turn = piece === "L" || piece === "R" ? ((piece === "R") === (lane === 2) ? "in" : "out") : "";
        return [piece + turn + touched, ...(piece.startsWith("i") ? [`t${piece.slice(1)}`] : [])];
    });
    if (kept.ends === "loader") words.push("loader");
    else if (kept.ends.startsWith("splitter")) words.push("splitter");
    const pairs = pairsAt(kept, lane, tick);
    if (pairs.length !== words.length - 1) throw new Error(`${kept.name}: ${pairs.length} pairs for ${words.length} lines`);
    return words.map((word, index) => index ? `${pairs[index - 1] === "1" ? " " : " | "}${word}` : word).join("");
}

/** The ticks in which the pairs of a lane change after the line's `go` */
export function changesOf(kept: KeptPath, lane: 1 | 2): number[] {
    return kept.joins.filter(([tick], index) => index > 0 && tick >= 0 && pairsAt(kept, lane, tick) !== pairsAt(kept, lane, kept.joins[index - 1]![0])).map(([tick]) => tick);
}
