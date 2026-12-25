import path from "path";
import { type OutputLines, OutputLinesSchema } from "../../../../src/config/output-lines";
import { JoinModel, type PutOn } from "../../../../src/entities/belt/join/join-model";
import { TILE_MIDDLE } from "../../../../src/entities/belt/join/join-rules";
import { outputLineOf } from "../../../../src/entities/belt/join/output-line";
import type { SplitterCopy } from "./cases";
import { loadRecording, type SplitterRecording, type StackRow } from "./recording";
import type { MeasuredCut } from "./reference";
import { SHUT_PRIORITY_KEPT } from "./shut-priority-cases";
import { SHAPE_COPIES_KEPT, SIDE_BELT_CUTS } from "./shut-priority-shape-cases";
import { SIDE_LOAD_CUTS, SIDE_LOAD_KEPT } from "./side-load-cases";

/**
 * The simulator's own join model (src/entities/belt/join/join-model.ts, and the core's copy of it) against the recordings of
 * splitters with priorities. Each copy's layout goes in as a config's `output_lines`, the way an imported build does, so the
 * model works out the cuts of the lanes itself. It has them from the first tick on. The game makes them some time after the
 * first side load or drop, so each copy with a cut is also started from the game's stacks in the tick by which it is made.
 */
export interface SimulatedCopy {
    copy: SplitterCopy;
    /** The recording's folder beside this file */
    dir: "shut-priority-recordings" | "side-load-recordings";
    /** The tick by which the game has made the last cut; 0 without one */
    cut_by: number;
    /** The first tick of each lane that differs, run from the build on and run from the game's stacks at `cut_by` */
    from_build: LaneTick[];
    from_cut: LaneTick[];
}
interface LaneTick { lane: 1 | 2; t: number }

/** Before the game has made the cut, the simulator's lane is cut already, so other stacks hold a front stack back there */
const BEFORE_THE_CUT: Record<string, LaneTick[]> = {
    "side-belt-right-input-chosen": [{ lane: 2, t: 268 }],
    "side-belt-left-input-drawn-1": [{ lane: 1, t: 268 }],
    "side-load-drawn-3": [{ lane: 1, t: 300 }],
    "side-load-drawn-inner-turn": [{ lane: 2, t: 276 }],
    "drop-drawn-4-belts": [{ lane: 1, t: 277 }],
    "side-load-1-belt": [{ lane: 2, t: 281 }],
    "side-load-then-nearer": [{ lane: 1, t: 285 }],
    "sample-way-side-load-both-inputs": [{ lane: 1, t: 355 }],
};
/** The splitter chooses there as if an output that starts to move again in that tick still stood; the simulator moves the output first */
const RESTART: Record<string, LaneTick[]> = { "moving-slow-both-inputs-drawn-2": [{ lane: 1, t: 397 }, { lane: 2, t: 343 }] };
/** A stack is one step further on at a place where two belts join, and no choice at the splitter differs in that tick */
const ONE_STEP: Record<string, LaneTick[]> = { "sample-way-side-load-both-inputs": [{ lane: 1, t: 1133 }] };

const simulated = (dir: SimulatedCopy["dir"], cuts: Record<string, MeasuredCut[]>) => (copy: SplitterCopy): SimulatedCopy => ({
    copy, dir, cut_by: Math.max(0, ...(cuts[copy.name] ?? []).map(cut => cut.to)),
    from_build: BEFORE_THE_CUT[copy.name] ?? RESTART[copy.name] ?? [], from_cut: RESTART[copy.name] ?? ONE_STEP[copy.name] ?? [],
});
export const SIMULATED: SimulatedCopy[] = [
    ...[...SHUT_PRIORITY_KEPT, ...SHAPE_COPIES_KEPT].map(simulated("shut-priority-recordings", SIDE_BELT_CUTS)),
    ...SIDE_LOAD_KEPT.map(simulated("side-load-recordings", SIDE_LOAD_CUTS)),
];

export const recordingOfCopy = ({ copy, dir }: SimulatedCopy): SplitterRecording => loadRecording(copy.name, path.join(__dirname, dir));

/** The copy's layout as a config states it */
function outputLinesOf({ layout, drops }: SplitterCopy): OutputLines {
    return {
        copies: 1,
        lines: layout.lines,
        side_loads: (layout.side_loads ?? []).map(load => ({ sender: load.sender, receiver: load.receiver, side: load.lane, onto: load.entity })),
        splitters: layout.splitters ?? [],
        drops: drops ? [{ inserter: 1, copy: 1, entity: 1, line: drops.line, spot: TILE_MIDDLE }] : [],
        terminal_lanes: [],
        fallbacks: [],
    };
}

/** The simulator's rows for a recording's put-ons and end changes; from tick `from` on, started with the game's stacks of that tick */
export function simulate(copy: SplitterCopy, { lines, put_ons, ends, rows }: SplitterRecording, from = 0): StackRow[][] {
    const line = outputLineOf({ setpoint: { item: { name: "iron-plate", quality: "normal" }, copies: 1 }, inserters: [], belts: [], output_lines: OutputLinesSchema.parse(outputLinesOf(copy)) })!;
    const model = new JoinModel(line.layout);
    const index = new Map(lines.map(([id], i) => [id, i]));
    /** The recording's number of each stack of the model */
    const numbers = new Map<number, number>();
    const planned = put_ons.map(([tick, id, position, drop], i) =>
        ({ tick, put_on: { number: i + 1, line: id, position, time: drop ? "after-movement" as const : "before-movement" as const } }));
    return rows.map((game, t) => {
        let now: (PutOn & { number: number })[] = [];
        if (from > 0 && t === from) now = game.map(([at, position, number]) => ({ number, line: lines[at][0], position, time: "after-movement" }));
        else if (t >= from) now = planned.filter(({ tick }) => tick === t).map(({ put_on }) => put_on);
        const ids = model.tick({ put_ons: now, end_changes: ends.filter(end => end[0] === t).map(([, id, end]) => ({ line: id, end })) });
        ids.forEach((id, i) => numbers.set(id, now[i].number));
        // before `from` the model has no stacks: the game's own rows stand there, so no tick of them is a difference
        return t < from ? game : model.stacks().map((stack): StackRow => [index.get(stack.line)!, stack.position, numbers.get(stack.id)!]);
    });
}

/** What the core's test reads (output_belt_splitter_replay.rs): each copy's layout and first differences; it takes the rows from the recordings */
export const CORE_FIXTURE = path.join(__dirname, "core-fixture.json.zst");
const firstTick = (lanes: LaneTick[]) => lanes.length ? Math.min(...lanes.map(({ t }) => t)) : null;
export const coreFixtureText = (): string => `[\n${SIMULATED.map(each => JSON.stringify({
    recording: `${each.dir}/${each.copy.name}.json.zst`, cut_by: each.cut_by, from_build: firstTick(each.from_build), from_cut: firstTick(each.from_cut),
    output_lines: outputLinesOf(each.copy),
})).join(",\n")}\n]\n`;
