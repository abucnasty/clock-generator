import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { expect, it } from "vitest";
import { goodCapture } from "./samples";

const { judge } = createRequire(__filename)("../../scripts/fluid-rate-recording/judge.cjs");

function capturePhases() {
    const run = goodCapture("iron");
    const fixture = readFileSync(path.join(__dirname, "iron-capture-1-phases.ndjson.zst"));
    for (const line of zstdDecompressSync(fixture).toString().trimEnd().split("\n")) {
        const { copy, data } = JSON.parse(line);
        const samples = copy === "supply" ? run.supply.samples : run.samples;
        // Use the recorded phase values at their original offsets in otherwise valid traces.
        const { progress, bonus } = data.caster;
        Object.assign(samples[data.phase].caster, { progress, bonus });
    }
    run.samples.length = 808;
    run.supply.samples.length = 282;
    return run;
}

it("accepts phase drift at the capture's bonus payout and after the supply caster stops", () => {
    expect(judge(capturePhases())).toMatchObject({
        healthy: { reason: "truncated", observed_ticks: 807 },
        supply: { reason: "truncated", observed_ticks: 281 },
    });
});

it("refuses phase drift just beyond the elapsed tick bound", () => {
    const run = capturePhases();
    const row = run.samples[807];
    row.caster.bonus = -808 * 2 ** -53;
    expect(judge(run)).toMatchObject({ healthy: { reason: "machine-sample", tick: row.tick } });
});
