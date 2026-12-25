import { createHash } from "crypto";
import fs from "fs";
import path from "path";

/** A file of this folder, to be stored beside the rows it predicts */
export const source = (file: string): [string, Buffer] => [file, fs.readFileSync(path.join(__dirname, file))];

/** Stores what is predicted before a game run in the new or empty folder that `variable` names, with the files' SHA-256 sums and the time */
export function storePredictions(variable: string, files: [name: string, data: Buffer][]): void {
    const out = process.env[variable]!;
    fs.mkdirSync(out, { recursive: true });
    if (fs.readdirSync(out).length) throw new Error(`Choose a new empty ${variable}`);
    const sums = files.map(([name, data]) => {
        fs.writeFileSync(path.join(out, name), data);
        return `${createHash("sha256").update(data).digest("hex")}  ${name}\n`;
    });
    fs.writeFileSync(path.join(out, "SHA256SUMS"), sums.join(""));
    fs.writeFileSync(path.join(out, "stored-at.txt"), `${new Date().toISOString()}\n`);
}
