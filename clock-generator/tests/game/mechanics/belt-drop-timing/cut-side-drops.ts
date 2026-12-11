import fs from "fs";
import path from "path";
import {decompressed, writeCommitted} from "../../../committed-data.cjs";
import {cutSideDrops, SIDE_DROPS_FILE, sideDropKey, type RawSideMeta, type RawSideTick, type SideDrops} from "./side-drops";

/**
 * Makes recordings/side-drops.json.zst from the recorder's runs, one directory a run (a belt tier and a belt stack size),
 * each with the run's `*-meta.json` and its ticks as `*.jsonl.zst`:
 *   node cut-side-drops.cjs <run directory>... [--out <file>]
 * See README.md for how to run it.
 */
const args = process.argv.slice(2);
const out = args.includes("--out") ? args.splice(args.indexOf("--out"), 2)[1]! : SIDE_DROPS_FILE;
if (args.length === 0) throw new Error("Usage: cut-side-drops <run directory>... [--out <file>]");
const made: SideDrops = {manifest: null as unknown as SideDrops["manifest"], cells: {}};
for (const directory of args.sort()) {
    const named = (end: string) => path.join(directory, fs.readdirSync(directory).find(name => name.endsWith(end))!);
    const meta = JSON.parse(fs.readFileSync(named("-meta.json"), "utf8")) as RawSideMeta;
    const ticks = decompressed(named(".jsonl.zst")).split("\n").filter(line => line !== "").map(line => JSON.parse(line) as RawSideTick);
    for (const tick of ticks) for (const cell of tick.c) if (!Array.isArray(cell[4])) cell[4] = [];
    const {manifest, cells} = cutSideDrops(meta, ticks);
    if (made.manifest !== null && JSON.stringify(made.manifest) !== JSON.stringify(manifest)) throw new Error(`${directory}: another manifest`);
    made.manifest = manifest;
    for (const cell of cells) {
        if (made.cells[sideDropKey(cell)] !== undefined) throw new Error(`${sideDropKey(cell)}: twice`);
        made.cells[sideDropKey(cell)] = cell;
    }
    console.log(directory, cells.length);
}
writeCommitted(out, JSON.stringify(made));
console.log(out, Object.keys(made.cells).length, "cells");
