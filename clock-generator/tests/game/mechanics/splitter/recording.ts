import fs from "fs";
import path from "path";
import type { LineEnd } from "../../../../src/entities/belt/join/join-model";
import { STRAIGHT_LINE_LENGTH } from "../../../../src/entities/belt/join/join-rules";
import { EndAction, endLinesOf, JoinCopy, streamTicks, TICKS } from "../belt-join/cases";
import { compressed, CopyRows, decompressed, JoinInfo, KeptCopy, keptCopy } from "../belt-join/recording";
import type { ExtraStep, SplitterCopy } from "./cases";
import { Rule, RULE, Stack } from "./reference";
import { Reference, referenceOf } from "./row-reference";

/** A stack in a tick: its line's index in `lines`, its position, and its number: the place of its put-on in `put_ons`, from 1 */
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
    ({ name: copy.name, about: copy.about, shape: "splitter", kept: false, streams: copy.streams, ends: copy.ends });

export function recordingOf(copy: SplitterCopy, info: JoinInfo, game: CopyRows): SplitterRecording {
    const own = info.copies.find(c => c.name === copy.name)!;
    const kept = keptCopy(asJoinCopy(copy), info, game);
    const index = new Map(kept.lines.map(([line], i) => [line, i]));
    const put_on = new Map(kept.put_ons.map(([t, line], i) => [`${t}:${line}`, i + 1]));
    const numbers = new Map<number, number>();
    const rows = game.map((stacks, t) => sorted(stacks.map(([line, id, position]): StackRow => {
        if (!numbers.has(id)) {
            const number = put_on.get(`${t}:${line}`);
            if (number === undefined) throw new Error(`${copy.name}: a stack is first seen on line ${line} in tick ${t}, where none was put on`);
            numbers.set(id, number);
        }
        return [index.get(line)!, position, numbers.get(id)!];
    })));
    if (new Set(numbers.values()).size !== numbers.size) throw new Error(`${copy.name}: two stacks have the same put-on`);
    return { ...kept, ends: own.actions.flatMap(({ t, action, chest }) => endChanges(copy, { t, action: action as EndAction["action"], chests: [chest!] })),
        priority: own.splitter!, rows };
}

/** What an action at the end chests does to the lines of the loaders before them */
const endChanges = (copy: SplitterCopy, { t, action, chests }: EndAction): KeptCopy["ends"] => chests.flatMap(chest =>
    (copy.end_loaders ? [1, 2].map(lane => `${copy.end_loaders![chest.join()]}/${lane}`) : endLinesOf(chest))
        .map((line): KeptCopy["ends"][number] => [t, line, action === "block" ? "shut" : "loader"]));

/** By line, then position, then number: the order of every tick's rows */
export const sorted = (rows: StackRow[]) => rows.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);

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
    return { ...rest, rows: rows.map(sorted) };
}

type Run = Pick<SplitterRecording, "lines" | "put_ons" | "ends" | "rows">;

function run(copy: SplitterCopy, rule: Rule, lines: KeptCopy["lines"], ends: KeptCopy["ends"], ticks: number,
    putOnsAt: (t: number, reference: Reference) => [string, number][], extra: ExtraStep[] = []): Run {
    const reference = referenceOf(copy.layout, rule);
    const index = new Map(lines.map(([line], i) => [line, i]));
    const put_ons: KeptCopy["put_ons"] = [];
    const rows: StackRow[][] = [];
    for (let t = 0; t <= ticks; t++) {
        const now = putOnsAt(t, reference).map(([line, position]): Stack => {
            put_ons.push([t, line, position, 0]);
            return { line, position, id: put_ons.length };
        });
        const stacks = reference.tick({ put_ons: now, ends: ends.filter(e => e[0] === t).map(([, line, end]): { line: string; end: LineEnd } => ({ line, end })),
            extra_step: extra.find(step => step.t === t)?.stack });
        rows.push(sorted(stacks.map(({ line, position, id }): StackRow => [index.get(line)!, position, id])));
    }
    return { lines, put_ons, ends, rows };
}

/** The reference fed with a recording's put-ons and end changes */
export function replay(copy: SplitterCopy, recording: Pick<KeptCopy, "lines" | "put_ons" | "ends"> & { rows: ArrayLike<unknown> }, rule: Rule = RULE, extra: ExtraStep | ExtraStep[] = []): Run {
    const at = new Map<number, [string, number][]>();
    for (const [t, line, position] of recording.put_ons) at.set(t, [...(at.get(t) ?? []), [line, position]]);
    return run(copy, rule, recording.lines, recording.ends, recording.rows.length - 1, t => at.get(t) ?? [], [extra].flat());
}

/** The changes of a copy's ends as a recording has them, from what its script does */
export const endsOf = (copy: SplitterCopy): KeptCopy["ends"] => (copy.ends ?? []).flatMap(action => endChanges(copy, action));

/** The line, the insert spot and the ticks of each of a copy's streams */
export const streamsOf = (copy: SplitterCopy) =>
    copy.streams.map(s => ({ line: s.line, position: s.spot ?? STRAIGHT_LINE_LENGTH - 1, ticks: new Set(streamTicks(s)) }));

/** The rows of a copy before any game run: an insert that finds no room on its belt is not done, as the game does it */
export function predict(copy: SplitterCopy, rule: Rule = RULE): Run {
    const streams = streamsOf(copy);
    return run(copy, rule, copy.layout.lines.map(({ id, length }) => [id, length]), endsOf(copy), copy.ticks ?? TICKS, (t, reference) => streams
        .filter(s => s.ticks.has(t) && reference.hasRoom(s.line, s.position)).map(({ line, position }): [string, number] => [line, position]));
}

export interface LaneDifference {
    lane: 1 | 2;
    /** The first tick that differs, how many of the ticks differ, and the stacks of the first one that only one side has */
    t: number;
    ticks: number;
    game: string[];
    model: string[];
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
    return ([1, 2] as const).flatMap((lane): LaneDifference[] => {
        let first: LaneDifference | undefined;
        for (let t = 0; t < Math.max(game.rows.length, model.rows.length); t++) {
            const g = text(game, t, lane), m = text(model, t, lane);
            if (g.join() === m.join()) continue;
            first ??= { lane, t, ticks: 0, game: g.filter(s => !m.includes(s)), model: m.filter(s => !g.includes(s)) };
            first.ticks++;
        }
        return first ? [first] : [];
    });
}
