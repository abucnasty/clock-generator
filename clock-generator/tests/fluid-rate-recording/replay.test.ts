import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { expect, it } from "vitest";
import { goodCapture } from "./samples";

const fromScript = createRequire(__filename);
const { replay } = fromScript("../../scripts/fluid-rate-recording/replay.cjs");
const { judge } = fromScript("../../scripts/fluid-rate-recording/judge.cjs");
const { write, fileHash } = fromScript("../../scripts/fluid-rate-recording/prepare.cjs");
const { cells } = fromScript("../../scripts/fluid-rate-recording/threshold-plan.cjs");

it.each([["iron", false], ["copper", false], ["iron", true]] as const)(
    "replays the same %s verdict from a compressed capture (threshold rows: %s)", (metal, with_threshold) => {
    const run = goodCapture(metal);
    const opening = run.wired_tick - 120;
    const control_start = run.wired_tick + run.ticks;
    const control = (kind: "supply" | "draw") => {
        const { samples, before, opening, layout } = run[kind];
        return [
            { kind: "layout", copy: kind, data: layout },
            { kind: "wired", copy: kind, tick: control_start, before, opening, data: layout },
            ...samples.map(sample => ({ kind: "sample", copy: kind, data: { ...sample, tick: sample.tick + run.ticks } })),
        ];
    };
    const closing = control_start + 7200;
    const threshold_rows = with_threshold ? [{ kind: "threshold", cell: "fed-900", tick: control_start, data: {} }] : [];
    const records = [
        { kind: "header", tick: opening, mods: { base: "2.1.24" } },
        { kind: "calibration", data: run.calibration },
        { kind: "layout", copy: "healthy", data: run.layout },
        { kind: "wired", copy: "healthy", tick: run.wired_tick, data: run.layout },
        ...run.samples.map(data => ({ kind: "sample", copy: "healthy", data })),
        ...control("supply"), ...control("draw"),
        ...threshold_rows,
        { kind: "end", tick: closing },
    ];
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "fluid-rate-replay-"));
    const file = (name: string) => path.join(directory, name);
    try {
        write(file("plan.json"), {
            metal, period: run.period, expected: run.expected, healthy_ticks: run.ticks, control_ticks: 7200, setup_ticks: 120, target: 25,
            ...(with_threshold ? { threshold_cells: cells } : {}),
        });
        write(file("clock.json"), { synthetic: true });
        fs.writeFileSync(file("trace.ndjson.zst"), zlib.zstdCompressSync(records.map(row => JSON.stringify(row)).join("\n")));
        write(file("manifest.json"), {
            plan_sha256: fileHash(file("plan.json")), clock_sha256: fileHash(file("clock.json")),
            trace_sha256: fileHash(file("trace.ndjson.zst")), game_version: "2.1.24", game_build: 87808,
        });
        for (const sample of [...run.supply.samples, ...run.draw.samples]) sample.tick += run.ticks;
        const first = judge({
            ...run, ...(with_threshold ? { threshold: { start: control_start, rows: threshold_rows } } : {}),
        });
        if (with_threshold) {
            expect(first.threshold.cells["fed-900"]).toMatchObject({ status: "inconclusive", reason: "threshold-samples", observed: 1 });
        } else {
            expect(first.status, first.reason).toBe("pass");
        }
        expect(replay(directory)).toMatchObject({
            ...first, opening_tick: opening, closing_tick: closing,
            game_version: "2.1.24", game_build: 87808, target_fluid_per_second: 25,
        });
        expect(replay(directory)).toEqual(replay(directory));
    } finally {
        fs.rmSync(directory, { recursive: true });
    }
});
