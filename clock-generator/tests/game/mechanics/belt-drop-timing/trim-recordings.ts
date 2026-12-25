import fs from "fs";
import path from "path";
import {ALL_RUNS, NAMED_RUNS, PATH_RUNS} from "./cases";
import {keepPaths} from "./path-splits";
import {loadFullRecording, RECORDINGS_DIR} from "./recording";
import {trimRecording} from "./summary";
import {writeCommitted} from "../../../committed-data.cjs";

/**
 * Makes the recordings kept in recordings/ from full ones (timing.game.test.ts writes them with DROP_TIMING_CAPTURE_DIR):
 *   node trim-recordings.cjs <directory of the full <run>.json.zst files> [directory to write, default recordings/]
 * See README.md for how to run it.
 */
const [from, to = RECORDINGS_DIR] = process.argv.slice(2);
if (!from) throw new Error("Usage: trim-recordings <directory of full recordings> [output directory]");
fs.mkdirSync(to, {recursive: true});
for (const file of fs.readdirSync(from).filter(name => name.endsWith(".json.zst")).sort()) {
    const run = [...ALL_RUNS, ...NAMED_RUNS, ...PATH_RUNS].find(it => `${it.name}.json.zst` === file);
    if (!run) throw new Error(`${file}: no run of cases.ts`);
    const full = loadFullRecording(path.join(from, file)), trimmed = JSON.stringify(PATH_RUNS.includes(run) ? keepPaths(full, run) : trimRecording(full, run));
    writeCommitted(path.join(to, file), trimmed);
    console.log(file, trimmed.length);
}
