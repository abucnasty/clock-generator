import fs from "node:fs";
import path from "node:path";

/** What the probe wrote in the game, below the case's folder */
export const reportFile = (directory: string) => path.join(directory, "game", "script-output", "clock-speed.json");

/**
 * What the recorder left in the case's folder, as one object: the game's own report, and what was judged from it. A part is null where
 * a check stopped the recorder before it: a run that never got steady has no verdict. Undefined when the run gave no result.
 */
export function lossesOf(directory: string) {
    const read = (file: string) => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
    const report = read(reportFile(directory));
    if (report?.protocol?.result === undefined) return undefined;
    const part = (name: string) => read(path.join(directory, `${name}.json`));
    return {report, opening: part("opening"), summary: part("summary"), verdict: part("verdict"), controls_entry: part("controls-entry")};
}
