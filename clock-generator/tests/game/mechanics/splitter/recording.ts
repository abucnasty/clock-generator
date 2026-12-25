import fs from "fs";
import path from "path";
import type { LineEnd } from "../../../../src/entities/belt/join/join-model";
import { STRAIGHT_LINE_LENGTH } from "../../../../src/entities/belt/join/join-rules";
import { JoinCopy, streamTicks } from "../belt-join/cases";
import { compressed, CopyRows, decompressed, JoinInfo, KeptCopy, keptCopy } from "../belt-join/recording";
import { SplitterCopy, TICKS } from "./cases";
import { Rule, RULE, SplitterReference, Stack } from "./reference";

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
export const asJoinCopy = (copy: SplitterCopy): JoinCopy =>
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
    return { ...kept, priority: own.splitter!, rows };
}

const sorted = (rows: StackRow[]) => rows.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);

export const writeRecording = (dir: string, recording: SplitterRecording) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${recording.name}.json.zst`), compressed(JSON.stringify(recording)));
};
export const loadRecording = (name: string, dir = RECORDINGS_DIR): SplitterRecording =>
    JSON.parse(decompressed(path.join(dir, `${name}.json.zst`))) as SplitterRecording;

type Run = Pick<SplitterRecording, "lines" | "put_ons" | "ends" | "rows">;

function run(copy: SplitterCopy, rule: Rule, lines: KeptCopy["lines"], ends: KeptCopy["ends"], ticks: number,
    putOnsAt: (t: number, reference: SplitterReference) => [string, number][]): Run {
    const reference = new SplitterReference(copy.layout, rule);
    const index = new Map(lines.map(([line], i) => [line, i]));
    const put_ons: KeptCopy["put_ons"] = [];
    const rows: StackRow[][] = [];
    for (let t = 0; t <= ticks; t++) {
        const now = putOnsAt(t, reference).map(([line, position]): Stack => {
            put_ons.push([t, line, position, 0]);
            return { line, position, id: put_ons.length };
        });
        const stacks = reference.tick({ put_ons: now, ends: ends.filter(e => e[0] === t).map(([, line, end]): { line: string; end: LineEnd } => ({ line, end })) });
        rows.push(sorted(stacks.map(({ line, position, id }): StackRow => [index.get(line)!, position, id])));
    }
    return { lines, put_ons, ends, rows };
}

/** The reference fed with a recording's put-ons and end changes */
export function replay(copy: SplitterCopy, recording: Pick<KeptCopy, "lines" | "put_ons" | "ends"> & { rows: ArrayLike<unknown> }, rule: Rule = RULE): Run {
    const at = new Map<number, [string, number][]>();
    for (const [t, line, position] of recording.put_ons) at.set(t, [...(at.get(t) ?? []), [line, position]]);
    return run(copy, rule, recording.lines, recording.ends, recording.rows.length - 1, t => at.get(t) ?? []);
}

/** The rows of a copy before any game run: an insert that finds no room on its belt is not done, as the game does it */
export function predict(copy: SplitterCopy, rule: Rule = RULE): Run {
    const ends = (copy.ends ?? []).flatMap(({ t, action, chests }) => chests.flatMap(([x, y]) => [1, 2].map((lane): KeptCopy["ends"][number] =>
        [t, `${x - 2},${y}/${lane}`, action === "block" ? "shut" : "loader"])));
    const streams = copy.streams.map(s => ({ line: s.line, position: s.spot ?? STRAIGHT_LINE_LENGTH - 1, ticks: new Set(streamTicks(s)) }));
    return run(copy, rule, copy.layout.lines.map(({ id, length }) => [id, length]), ends, TICKS, (t, reference) => streams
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
