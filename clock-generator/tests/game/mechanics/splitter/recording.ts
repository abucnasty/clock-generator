import fs from "fs";
import path from "path";
import type { LineEnd } from "../../../../src/entities/belt/join/join-model";
import { STRAIGHT_LINE_LENGTH } from "../../../../src/entities/belt/join/join-rules";
import { EndAction, endLinesOf, JoinCopy, streamTicks, TICKS } from "../belt-join/cases";
import { compressed, CopyRows, decompressed, JoinInfo, KeptCopy, keptCopy } from "../belt-join/recording";
import type { ExtraStep, SplitterCopy } from "./cases";
import { MeasuredCut, Rule, RULE, Stack } from "./reference";
import { Reference, referenceOf } from "./row-reference";

/** A stack in a tick: its line's index in `lines`, its position, and its number: the place of its put-on in `put_ons`, from 1. The stacks of a tick are in no order. */
export type StackRow = [number, number, number];

/**
 * What recordings/ keeps of a copy: the belt join family's form (../belt-join/recording.ts) with each stack's number, so
 * that two stacks that change places are told apart, and the splitter's priorities as the game reads them back.
 */
export interface SplitterRecording extends Omit<KeptCopy, "rows"> {
    priority: [string, string];
    rows: StackRow[][];
}

export const RECORDINGS_DIR = path.join(__dirname, "recordings");

/** The belt join family's helpers read a copy's name, streams and hands alone */
const asJoinCopy = (copy: SplitterCopy): JoinCopy =>
    ({ name: copy.name, about: copy.about, shape: "splitter", kept: false, streams: copy.streams, ends: copy.ends, hands: copy.hands, drop_line: copy.drops?.line });

export function recordingOf(copy: SplitterCopy, info: JoinInfo, game: CopyRows): SplitterRecording {
    const own = info.copies.find(c => c.name === copy.name)!;
    const kept = keptCopy(asJoinCopy(copy), info, game);
    const index = new Map(kept.lines.map(([line], i) => [line, i]));
    const put_on = new Map(kept.put_ons.map(([t, line], i) => [`${t}:${line}`, i + 1]));
    const numbers = new Map<number, number>();
    const rows = game.map((stacks, t) => stacks.map(([line, id, position]): StackRow => {
        if (!numbers.has(id)) {
            const number = put_on.get(`${t}:${line}`);
            if (number === undefined) throw new Error(`${copy.name}: a stack is first seen on line ${line} in tick ${t}, where none was put on`);
            numbers.set(id, number);
        }
        return [index.get(line)!, position, numbers.get(id)!];
        // front first on each line, the order in which landingsOf (judge.ts) puts them on
    }).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]));
    if (new Set(numbers.values()).size !== numbers.size) throw new Error(`${copy.name}: two stacks have the same put-on`);
    return { ...kept, ends: own.actions.filter(({ action }) => action !== "hand").flatMap(({ t, action, chest }) => endChanges(copy, { t, action: action as EndAction["action"], chests: [chest!] })),
        priority: own.splitter!, rows };
}

/** What an action at the end chests does to the lines of the loaders before them */
const endChanges = (copy: SplitterCopy, { t, action, chests }: EndAction): KeptCopy["ends"] => chests.flatMap(chest =>
    (copy.end_loaders ? [1, 2].map(lane => `${copy.end_loaders![chest.join()]}/${lane}`) : endLinesOf(chest))
        .map((line): KeptCopy["ends"][number] => [t, line, action === "block" ? "shut" : "loader"]));

/**
 * A file holds the rows stack by stack, a thirtieth of the size: for each put-on, the line and the position of its stack in
 * each tick from the put-on's on, one after the other, until the loader takes it.
 */
export function writeRecording(dir: string, { rows, ...rest }: SplitterRecording): void {
    const tracks = rest.put_ons.map((): number[] => []);
    rows.forEach((stacks, t) => {
        for (const [line, position, id] of stacks) {
            if (rest.put_ons[id - 1][0] + tracks[id - 1].length / 2 !== t) throw new Error(`${rest.name}: stack ${id} is missing before tick ${t}`);
            tracks[id - 1].push(line, position);
        }
    });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${rest.name}.json.zst`), compressed(JSON.stringify({ ...rest, last_tick: rows.length - 1, tracks })));
}

export function loadRecording(name: string, dir = RECORDINGS_DIR): SplitterRecording {
    const { tracks, last_tick, ...rest } = JSON.parse(decompressed(path.join(dir, `${name}.json.zst`))) as
        Omit<SplitterRecording, "rows"> & { tracks: number[][]; last_tick: number };
    const rows = Array.from({ length: last_tick + 1 }, (): StackRow[] => []);
    tracks.forEach((track, i) => {
        for (let at = 0; at < track.length; at += 2) rows[rest.put_ons[i][0] + at / 2].push([track[at], track[at + 1], i + 1]);
    });
    return { ...rest, rows };
}

/** Line, position, and 1 for an inserter's drop, which comes after the tick's movement */
type PutOnAt = [line: string, position: number, drop: 0 | 1];
type Run = Pick<SplitterRecording, "lines" | "put_ons" | "ends" | "rows">;

function run(copy: SplitterCopy, rule: Rule, lines: KeptCopy["lines"], ends: KeptCopy["ends"], ticks: number,
    putOnsAt: (t: number, reference: Reference) => PutOnAt[], extra: ExtraStep[] = [], cuts: MeasuredCut[] = []): Run {
    const reference = referenceOf(copy.layout, rule);
    const index = new Map(lines.map(([line], i) => [line, i]));
    const put_ons: KeptCopy["put_ons"] = [];
    const rows: StackRow[][] = [];
    for (let t = 0; t <= ticks; t++) {
        const now: Record<0 | 1, Stack[]> = { 0: [], 1: [] };
        for (const [line, position, drop] of putOnsAt(t, reference)) {
            put_ons.push([t, line, position, drop]);
            now[drop].push({ line, position, id: put_ons.length });
        }
        const stacks = reference.tick({ put_ons: now[0], drops: now[1], cuts: cuts.filter(cut => cut.from === t), ends: ends.filter(e => e[0] === t).map(([, line, end]): { line: string; end: LineEnd } => ({ line, end })),
            extra_step: extra.find(step => step.t === t)?.stack });
        rows.push(stacks.map(({ line, position, id }): StackRow => [index.get(line)!, position, id]));
    }
    return { lines, put_ons, ends, rows };
}

/** The reference fed with a recording's put-ons and end changes */
export function replay(copy: SplitterCopy, recording: Pick<KeptCopy, "lines" | "put_ons" | "ends"> & { rows: ArrayLike<unknown> }, rule: Rule = RULE, extra: ExtraStep | ExtraStep[] = [], cuts: MeasuredCut[] = []): Run {
    const at = new Map<number, PutOnAt[]>();
    for (const [t, line, position, drop] of recording.put_ons) at.set(t, [...(at.get(t) ?? []), [line, position, drop]]);
    return run(copy, rule, recording.lines, recording.ends, recording.rows.length - 1, t => at.get(t) ?? [], [extra].flat(), cuts);
}

/** The rows of a copy before any game run: an insert that finds no room on its belt is not done, as the game does it */
export function predict(copy: SplitterCopy, rule: Rule = RULE): Run {
    const ends = (copy.ends ?? []).flatMap(action => endChanges(copy, action));
    const streams = copy.streams.map(s => ({ line: s.line, position: s.spot ?? STRAIGHT_LINE_LENGTH - 1, ticks: new Set(streamTicks(s)) }));
    return run(copy, rule, copy.layout.lines.map(({ id, length }) => [id, length]), ends, copy.ticks ?? TICKS, (t, reference) => streams
        .filter(s => s.ticks.has(t) && reference.hasRoom(s.line, s.position)).map(({ line, position }): PutOnAt => [line, position, 0]));
}

export interface LaneDifference {
    lane: 1 | 2;
    /** The first tick that differs, how many of the ticks differ, and the stacks of the first one that only one side has */
    t: number;
    ticks: number;
    game: string[];
    model: string[];
}

/** The ticks in which two runs with the same `lines` do not have the same stacks, each on the same line at the same position */
function otherTicks(a: StackRow[][], b: StackRow[][]): number[] {
    // where each stack is in `a` in tick t, by its number: tick, line and position in one number
    const places: number[] = [];
    const place = (t: number, line: number, position: number) => (t * 1000 + line) * 1000 + position;
    return Array.from({ length: Math.max(a.length, b.length) }, (_, t) => t).filter(t => {
        if (a[t]?.length !== b[t]?.length) return true;
        for (const [line, position, id] of a[t]) places[id] = place(t, line, position);
        return b[t].some(([line, position, id]) => {
            const other = places[id] !== place(t, line, position);
            places[id] = -1; // found once: the same number again is a difference
            return other;
        });
    });
}

/** Every stack's line, position and number in every tick, lane by lane: a lane's stacks never leave it, so each lane has its own first difference */
export function differences(game: Pick<Run, "lines" | "rows">, model: Pick<Run, "lines" | "rows">): LaneDifference[] {
    const text = (run: Pick<Run, "lines" | "rows">, t: number, lane: number) => {
        const stacks: string[] = [];
        for (const [line, position, id] of run.rows[t] ?? []) {
            const name = run.lines[line][0];
            if ((Number(name.slice(name.indexOf("/") + 1)) - 1) % 2 === lane - 1) stacks.push(`${name}@${position}#${id}`);
        }
        return stacks.sort();
    };
    if (JSON.stringify(game.lines) !== JSON.stringify(model.lines)) throw new Error("The runs have other lines");
    const ticks = otherTicks(game.rows, model.rows);
    return ([1, 2] as const).flatMap((lane): LaneDifference[] => {
        let first: LaneDifference | undefined;
        for (const t of ticks) {
            const g = text(game, t, lane), m = text(model, t, lane);
            if (g.join() === m.join()) continue;
            first ??= { lane, t, ticks: 0, game: g.filter(s => !m.includes(s)), model: m.filter(s => !g.includes(s)) };
            first.ticks++;
        }
        return first ? [first] : [];
    });
}
