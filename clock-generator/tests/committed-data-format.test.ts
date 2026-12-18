import fs from "fs";
import path from "path";
import { expect, it } from "vitest";

const ENGINE = path.resolve(__dirname, "..");
const REPO = path.resolve(ENGINE, "..");
const MECHANICS = path.join(ENGINE, "tests/game/mechanics");

/** The plain wake-up captures that are kept compressed */
const CAPTURES = new Set([
    "wake-ups-capture-2.1.24.json",
    "wake-ups-capture-agricultural-science-2.1.24.json",
    "wake-ups-capture-electromagnetic-science-2.1.24.json",
    "wake-ups-capture-metallurgic-science-2.1.24.json",
]);

/** A file under tests/game/mechanics/ that a game run produced: observations, clips, hands, measured expectations and the like */
const RECORDED = [
    /(observations|clips|hands|expectations|events|visible-window|validation|allocations)\.json$/,
    /^activation-order\/fixtures\/[^/]+\.json$/,
];

function files(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === "node_modules" ? [] : files(file);
        return [file];
    });
}

it("keeps recorded and generated data as zstd, never gzip or plain JSON", () => {
    const all = [path.join(ENGINE, "src"), path.join(ENGINE, "tests"), path.join(REPO, "clock-generator-ui/src")].flatMap(dir => files(dir));
    const wrong = all.filter(file => {
        if (file.endsWith(".gz")) return true;
        if (CAPTURES.has(path.basename(file))) return true;
        const in_mechanics = path.relative(MECHANICS, file).split(path.sep).join("/");
        return !in_mechanics.startsWith("..") && RECORDED.some(pattern => pattern.test(in_mechanics));
    }).map(file => path.relative(REPO, file).split(path.sep).join("/")).sort();
    expect(wrong).toEqual([]);
});
