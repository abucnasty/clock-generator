import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import type { Config } from "../../../src/config/schema";
import { SIDE_LOAD_POINT } from "../../../src/entities/belt/join/join-rules";
import { outputLineOf } from "../../../src/entities/belt/join/output-line";
import { EM480 } from "./electromagnetic-science-480-clock-fixtures";

export const EM480_REPLAY = "electromagnetic-science-480-output-belt.json.zst";

export type ReplayLayout = ReturnType<typeof replayLayout>;
type PutOn = [tick: number, line: string, position: number, time: "after-movement"];
type Piece = {lines: {id: string; index: number}[]};
type ObservedDrop = [tick: number, line: string, position: number, uid: number, count: number];
export type Em480Replay = ReplayLayout & {
    name: string; put_ons: PutOn[]; rows: number[][];
};

export function replayLayout(config: Config) {
    const output = outputLineOf(config);
    if (!output || output.layout.splitters?.length || output.fallbacks.length) throw new Error("Expected EM 480's complete output belt without splitters");
    return {
        lines: output.layout.lines.map(line => ({id: line.id, length: line.length, feeds: line.feeds ?? null, end: line.end ?? null})),
        side_loads: (output.layout.side_loads ?? []).map(load => ({...load, point: SIDE_LOAD_POINT[load.entity][load.lane]})),
        splitters: [],
        ends: [],
    };
}

/** Preserve every position in the capture. Sort each row into the order shared with the Rust test. */
export function replayRows(log: string, pieces: Piece[], layout: ReplayLayout): number[][] {
    const index = new Map(layout.lines.map((line, i) => [line.id, i]));
    const lines = pieces.map(piece => new Map(piece.lines.map(line => [line.index, index.get(line.id)])));
    return log.trimEnd().split("\n").map((row, t) => {
        const separator = row.indexOf("|");
        if (separator < 0 || row.slice(0, separator) !== String(t)) throw new Error(`Missing or repeated output belt tick ${t}`);
        const stacks = row.slice(separator + 1);
        if (!stacks) return [];
        return stacks.split(";").map(stack => {
            const [piece, line, uid, position, ...extra] = stack.split(",").map(Number);
            const line_index = lines[piece - 1]?.get(line);
            if (line_index === undefined || !Number.isSafeInteger(uid) || uid < 1 || !Number.isSafeInteger(position) || position < 0 || extra.length) {
                throw new Error(`Invalid stack at tick ${t}: ${stack}`);
            }
            return [line_index, position];
        }).sort((a, b) => a[0] - b[0] || a[1] - b[1]).flat();
    });
}

export function writeEm480Replay(directory: string, config: Config, pieces: Piece[], observed: ObservedDrop[]) {
    const layout = replayLayout(config);
    const rows = replayRows(fs.readFileSync(path.join(directory, "output-belt.txt"), "utf8"), pieces, layout);
    if (rows.length !== EM480.stagedTicks + 1 || rows[0].length !== 0 || observed.length === 0) {
        throw new Error("EM 480 replay needs an empty tick 0, every staged tick and observed drops");
    }
    const fixture: Em480Replay = {
        name: "electromagnetic-science-480-output-belt", ...layout, rows,
        put_ons: observed.map(([tick, line, position]) => [tick, line, position, "after-movement"]),
    };
    const compressed = zlib.zstdCompressSync(Buffer.from(JSON.stringify(fixture)), {
        params: {[zlib.constants.ZSTD_c_compressionLevel]: 19},
    });
    fs.writeFileSync(path.join(directory, EM480_REPLAY), compressed);
}
