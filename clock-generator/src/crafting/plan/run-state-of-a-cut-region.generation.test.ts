import { spawn } from "node:child_process";
import path from "node:path";
import { text } from "node:stream/consumers";
import { expect, it } from "vitest";
import { twoFoundries } from "../../../tests/configs/foundry-takers";
import { gearsOfThree } from "../../../tests/configs/gears-of-three";
import type { Config } from "../../config";

/** Generates builds one after the other in a process of its own, and gives of each its clocks, the requests it made and the hash of its result */
const script = `
    require("./data/factorio-data-file");
    const { createHash } = require("node:crypto");
    const { text } = require("node:stream/consumers");
    const { generateClockAlternatives } = require("./crafting/alternatives/alternatives");
    const { toPortable } = require("./crafting/sequence/compact-history");
    const { currentRunBackend } = require("./crafting/plan/run-backend");
    const logger = { log() {}, warn() {}, error() {}, debug() {} };
    require("./node").openNativeSession();
    const backend = currentRunBackend();
    const { core } = backend;
    let requests = 0;
    backend.core = { run(request) { requests++; return core.run(request); } };
    text(process.stdin).then(given => process.stdout.write(JSON.stringify(JSON.parse(given).map(config => {
        requests = 0;
        const result = generateClockAlternatives(config, { logger, search_stage: "improve" });
        // the numbers of the reasons are the process's own (state/reason-table.ts): read as their texts
        const read = JSON.stringify(result, (key, value) => key.endsWith("state_transition_history") ? toPortable(value) : ArrayBuffer.isView(value) ? value.join() : value);
        return { clocks: result.alternatives.map(clock => clock.id), requests, result: createHash("sha256").update(read).digest("hex") };
    }))));`;

async function generatedInTurn(...configs: Config[]): Promise<{ clocks: string[]; requests: number; result: string }[]> {
    const child = spawn(process.execPath, ["-e", script], { cwd: path.resolve(__dirname, "../../../dist"), stdio: ["pipe", "pipe", "inherit"] });
    child.stdin.end(JSON.stringify(configs));
    return JSON.parse(await text(child.stdout));
}

it("a build with the clock of a cut region and a build without one leave nothing for each other, in both orders", async () => {
    const [groups, gears] = [await twoFoundries(), await gearsOfThree()];
    // the first build of an order is the build alone, since nothing ran before it in its process
    const [[groups_first, gears_second], [gears_first, groups_second]] = await Promise.all([generatedInTurn(groups, gears), generatedInTurn(gears, groups)]);
    expect(groups_first.clocks).toContainEqual(expect.stringMatching(/_region$/));
    expect(gears_first.clocks).not.toContainEqual(expect.stringMatching(/_region$/));
    expect([groups_second, gears_second]).toEqual([groups_first, gears_first]);
});
