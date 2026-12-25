import fs from "fs";
import path from "path";
import zlib from "zlib";
import { JoinModel, PutOn, TickInput } from "../../../../src/entities/belt/join/join-model";
import { endLinesOf, JoinCopy, layoutOf } from "./cases";
import type { PckCopy } from "./pck-cases";

/** What probe.lua writes of the copies besides their rows (info.json) */
export interface JoinInfo {
    factorio: string;
    ticks: number;
    belt_stack_size_bonus: number;
    research_unchanged: boolean;
    research_unchanged_at_end: boolean;
    problems: unknown[];
    copies: {
        name: string;
        /** Each belt piece: its top-left tile in the copy and its lines' lengths in 1/256 tile */
        pieces: { key: string; name: string; lines: number[] }[];
        splitter?: [string, string];
        hand?: number;
        built?: number;
        inserters?: {
            name: string;
            hand: number;
            quality: string;
            override: number;
            pickup_target: string | false;
            drop_target: string | false;
            unpowered_ticks: number[];
            refills: { t: number; requested: number; inserted: number }[];
        }[];
        r085?: {
            loader_type: string;
            loader_filters: unknown[];
            loader_container: string | false;
            chest_filters: unknown[];
            remove_unfiltered_items: boolean;
            loader_line_lengths: number[];
            chest_item_counts: number[];
        };
        streams: { line: string; done: number[]; failed: number[] }[];
        actions: { t: number; action: "block" | "release" | "hand"; chest?: [number, number] }[];
    }[];
}

/** A copy's rows: for each tick, every stack as [line, unique id in order of first sight, position] */
export type CopyRows = [string, number, number][][];

/**
 * What recordings/ keeps of a copy: the game's facts the replay needs and every stack's line and position in every tick.
 * `put_ons`: [tick, line, position, 0 for a script insert (before the movement) or 1 for an inserter's drop (after it)].
 * `ends`: [tick, line, "shut" | "loader"], the tick the script changed the end chest. `rows`: for each tick, the stacks
 * as [line index into `lines`, position], by line and position.
 */
export interface KeptCopy {
    name: string;
    factorio: string;
    belt_stack_size: number;
    belt_tier?: PckCopy["tier"];
    drop_lines?: string[];
    /** Every line of the copy's pieces and its length */
    lines: [string, number][];
    put_ons: [number, string, number, 0 | 1][];
    ends: [number, string, "shut" | "loader"][];
    rows: [number, number][][];
}

export const RECORDINGS_DIR = path.join(__dirname, "recordings");

/** The game writes an empty list as `{}` */
const list = <T>(value: T[] | Record<string, never>): T[] => (Array.isArray(value) ? value : []);

export function parseInfo(text: string): JoinInfo {
    const info = JSON.parse(text) as JoinInfo;
    for (const copy of info.copies = list(info.copies ?? [])) {
        copy.actions = list(copy.actions ?? []);
        for (const s of copy.streams = list(copy.streams ?? [])) { s.done = list(s.done); s.failed = list(s.failed); }
        if (copy.inserters) for (const arm of copy.inserters = list(copy.inserters)) {
            arm.refills = list(arm.refills);
            arm.unpowered_ticks = list(arm.unpowered_ticks);
        }
        if (copy.r085) {
            copy.r085.loader_filters = list(copy.r085.loader_filters);
            copy.r085.chest_filters = list(copy.r085.chest_filters);
            copy.r085.chest_item_counts = list(copy.r085.chest_item_counts);
        }
    }
    info.problems = list(info.problems as never);
    return info;
}

/** The rows of every copy from the log, by copy name */
export function parseLog(text: string, info: JoinInfo): Map<string, CopyRows> {
    const rows = new Map<string, CopyRows>(info.copies.map(copy => [copy.name, []]));
    for (const line of text.split("\n")) {
        if (!line) continue;
        const [head, body] = line.split("|");
        const [t, index] = head.split(",").map(Number);
        const copy = info.copies[index - 1];
        const stacks: [string, number, number][] = [];
        if (body) for (const part of body.split(";")) {
            const [piece, n, id, position] = part.split(",").map(Number);
            stacks.push([`${copy.pieces[piece - 1].key}/${n}`, id, position]);
        }
        rows.get(copy.name)![t] = stacks;
    }
    return rows;
}

const byLineAndPosition = (a: [string, number], b: [string, number]) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1]);

/** The put-on events of a copy: its script inserts that were done, and on the turned shape the inserter's drops (the first row of each stack on the drop belt) */
/** The explicit drop lanes of Piece 6 and the original turned copy's two candidate lanes. */
export function dropLinesOf(copy: JoinCopy | PckCopy): string[] {
    return "inserters" in copy ? copy.inserters.map(arm => arm.drop_line) : copy.drop_line ? [copy.drop_line] : copy.hands ? ["8,2/1", "8,2/2"] : [];
}

export function putOnsOf(copy: JoinCopy | PckCopy, info: JoinInfo["copies"][number], rows: CopyRows): KeptCopy["put_ons"] {
    const lengths = new Map(info.pieces.flatMap(p => p.lines.map((length, i): [string, number] => [`${p.key}/${i + 1}`, length])));
    const put_ons: KeptCopy["put_ons"] = [];
    // the probe gives the streams in the copy's order; one line can have several, each with its spot
    info.streams.forEach((s, i) => { for (const t of s.done) put_ons.push([t, s.line, copy.streams[i].spot ?? lengths.get(s.line)! - 1, 0]); });
    const drop_lines = new Set(dropLinesOf(copy));
    if (drop_lines.size) {
        const scripted = new Set(put_ons.map(([t, line]) => `${t}:${line}`));
        const seen = new Set<number>();
        rows.forEach((stacks, t) => {
            for (const [line, id, position] of stacks) {
                if (seen.has(id)) continue;
                seen.add(id);
                if (drop_lines.has(line) && !scripted.has(`${t}:${line}`)) put_ons.push([t, line, position, 1]);
            }
        });
    }
    return put_ons.sort((a, b) => a[0] - b[0] || a[3] - b[3]);
}

/** What recordings/ keeps of one copy of a run */
export function keptCopy(copy: JoinCopy | PckCopy, info: JoinInfo, rows: CopyRows): KeptCopy {
    const own = info.copies.find(c => c.name === copy.name)!;
    const lines = own.pieces.flatMap(p => p.lines.map((length, i): [string, number] => [`${p.key}/${i + 1}`, length]));
    const index = new Map(lines.map(([line], i) => [line, i]));
    return {
        name: copy.name, factorio: info.factorio, belt_stack_size: info.belt_stack_size_bonus + 1, lines,
        ...("tier" in copy && { belt_tier: copy.tier, drop_lines: dropLinesOf(copy) }),
        put_ons: putOnsOf(copy, own, rows),
        ends: own.actions.filter(a => a.action !== "hand").flatMap(a => endLinesOf(a.chest!).map((line): [number, string, "shut" | "loader"] =>
            [a.t, line, a.action === "block" ? "shut" : "loader"])),
        rows: rows.map(stacks => stacks.map(([line, , position]): [string, number] => [line, position]).sort(byLineAndPosition)
            .map(([line, position]): [number, number] => [index.get(line)!, position])),
    };
}

/** The form this family commits its files in: zstd at level 19, through Node's zlib */
export const compressed = (text: string): Buffer =>
    zlib.zstdCompressSync(Buffer.from(text), { params: { [zlib.constants.ZSTD_c_compressionLevel]: 19 } });

/** The text of a file written by `compressed` */
export const decompressed = (file: string): string => zlib.zstdDecompressSync(fs.readFileSync(file)).toString("utf8");

export const writeKept = (dir: string, kept: KeptCopy) =>
    fs.writeFileSync(path.join(dir, `${kept.name}.json.zst`), compressed(JSON.stringify(kept)));

export const loadKept = (name: string, dir = RECORDINGS_DIR): KeptCopy =>
    JSON.parse(decompressed(path.join(dir, `${name}.json.zst`))) as KeptCopy;

/** The model's inputs of a copy, tick by tick, from its put-ons and end changes */
export function inputsOf(put_ons: KeptCopy["put_ons"], ends: KeptCopy["ends"]): Map<number, TickInput> {
    const inputs = new Map<number, TickInput>();
    const at = (t: number) => { if (!inputs.has(t)) inputs.set(t, { put_ons: [], end_changes: [] }); return inputs.get(t)!; };
    for (const [t, line, position, drop] of put_ons) at(t).put_ons!.push({ line, position, time: drop ? "after-movement" : "before-movement" } satisfies PutOn);
    for (const [t, line, end] of ends) at(t).end_changes!.push({ line, end });
    return inputs;
}

/**
 * The model fed with a copy's put-ons and end changes, tick by tick, set against its rows: the first tick where a
 * stack's line or position differs, with the stacks only the game has and only the model has; null when every tick agrees.
 */
export function replay(copy: JoinCopy | PckCopy, kept: KeptCopy) {
    const model = new JoinModel(layoutOf(copy));
    return compareRows(kept, input => {
        model.tick(input);
        return model.stacks().map(s => [s.line, s.position]);
    });
}

export function compareRows(kept: KeptCopy, tick: (input: TickInput) => [string, number][]): { t: number; game: string[]; model: string[] } | null {
    const inputs = inputsOf(kept.put_ons, kept.ends);
    for (let t = 0; t < kept.rows.length; t++) {
        const mine = tick(inputs.get(t) ?? {}).sort(byLineAndPosition).map(([l, p]) => `${l}@${p}`);
        const game = kept.rows[t].map(([line, position]) => `${kept.lines[line][0]}@${position}`);
        if (mine.join() !== game.join()) {
            const m = new Set(mine), g = new Set(game);
            return { t, game: game.filter(s => !m.has(s)), model: mine.filter(s => !g.has(s)) };
        }
    }
    return null;
}
