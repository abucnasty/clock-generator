"use strict";

const assert = require("node:assert/strict");
const { zstdDecompressSync } = require("node:zlib");
const fs = require("node:fs");
const path = require("node:path");
const { judge } = require("./judge.cjs");
const { CLOCK_HEAD, VERSION, BUILD, TOTAL } = require("./protocol.cjs");
const { cells: thresholdCells } = require("./threshold-plan.cjs");
const { fileHash, read, write } = require("./prepare.cjs");

function assemble(trace, plan) {
    const copies = {
        healthy: { samples: [] },
        supply: { samples: [], cut: "supply" },
        draw: { samples: [], cut: "draw" },
    };
    const thresholds = [];
    const hasThresholds = Object.hasOwn(plan, "threshold_cells");
    if (hasThresholds) assert.deepEqual(plan.threshold_cells, thresholdCells, "Unexpected threshold cell plan");
    let header, calibration, end, stop;
    for (const line of trace.trimEnd().split("\n")) {
        if (!line) continue;
        const row = JSON.parse(line);
        assert(!end && !stop, "Unexpected record after the probe stopped");
        const copy = copies[row.copy];
        switch (row.kind) {
        case "header":
            assert(!header, "Duplicate trace header");
            header = row;
            break;
        case "calibration":
            assert(header && !calibration, "Missing header or duplicate calibration");
            calibration = row.data;
            break;
        case "layout":
            assert(copy && !copy.layout, "Unexpected fixture layout");
            copy.layout = row.data;
            break;
        case "wired":
            assert(copy?.layout && copy.start === undefined, "Unexpected wiring mark");
            copy.layout = row.data;
            copy.start = row.tick;
            copy.before = row.before;
            copy.opening = row.opening;
            break;
        case "sample":
            assert(copy?.start !== undefined, "Sample outside the wired phase");
            copy.samples.push(row.data);
            break;
        case "threshold":
            assert(hasThresholds && copies.draw.start !== undefined, "Threshold sample outside the draw phase");
            thresholds.push(row);
            break;
        case "end":
            end = row.tick;
            break;
        case "stop":
            stop = row;
            break;
        default:
            throw new Error(`Unknown trace record: ${row.kind}`);
        }
    }
    const { healthy, supply, draw } = copies;
    const run = {
        metal: plan.metal, period: plan.period, ticks: plan.healthy_ticks, expected: plan.expected, calibration,
        wired_tick: healthy.start, layout: healthy.layout, samples: healthy.samples, supply, draw,
    };
    if (hasThresholds) run.threshold = { start: draw.start, rows: thresholds };
    if (header?.mods?.base !== VERSION) return { status: "inconclusive", reason: "game-version", header };
    if (stop) {
        const port = stop.reason.includes("caster-port:");
        return {
            status: port ? "mismatch" : "inconclusive", reason: port ? "caster-port" : "probe-stop",
            stop, layouts: Object.fromEntries(Object.entries(copies).map(([name, copy]) => [name, copy.layout ?? null])),
        };
    }
    if (healthy.samples.length === 0 && !end) return { status: "inconclusive", reason: "empty" };
    if (end !== header.tick + plan.setup_ticks + plan.healthy_ticks + plan.control_ticks || end - header.tick > TOTAL
        || healthy.start !== header.tick + plan.setup_ticks
        || supply.start !== healthy.start + plan.healthy_ticks || draw.start !== supply.start) {
        return { status: "inconclusive", reason: "trace-bounds", end, start: header.tick };
    }
    return { ...judge(run), opening_tick: header.tick, closing_tick: end, elapsed_ticks: end - header.tick };
}

function replay(capture) {
    const plan = read(path.join(capture, "plan.json"));
    const manifest = read(path.join(capture, "manifest.json"));
    const trace = path.join(capture, "trace.ndjson.zst");
    const identity = {
        metal: plan.metal, period: plan.period, copy: 1, target_fluid_per_second: plan.target, clock_head: CLOCK_HEAD,
        game_version: manifest.game_version, game_build: manifest.game_build,
    };
    try {
        assert.equal(fileHash(path.join(capture, "plan.json")), manifest.plan_sha256, "Plan hash changed after capture");
        assert.equal(fileHash(path.join(capture, "clock.json")), manifest.clock_sha256, "Clock hash changed after capture");
        if (manifest.game_version !== VERSION || manifest.game_build !== BUILD) {
            return { ...identity, status: "inconclusive", reason: "game-build", manifest_error: manifest.harness_error };
        }
        if (!fs.existsSync(trace)) return { ...identity, status: "inconclusive", reason: "missing-trace", manifest_error: manifest.harness_error };
        assert.equal(fileHash(trace), manifest.trace_sha256, "Trace hash changed after capture");
        const raw = zstdDecompressSync(fs.readFileSync(trace), { maxOutputLength: 256 * 1024 * 1024 }).toString("utf8");
        const verdict = { ...identity, ...assemble(raw, plan) };
        if (manifest.harness_error && verdict.status === "pass") {
            return { ...verdict, status: "inconclusive", reason: "harness", manifest_error: manifest.harness_error };
        }
        return verdict;
    } catch (error) {
        return { ...identity, status: "inconclusive", reason: "invalid-trace", message: error.message };
    }
}

if (require.main === module) {
    const [capture, output] = process.argv.slice(2);
    assert(capture && output, "Usage: node replay.cjs <capture directory> <fresh verdict file>");
    write(output, replay(capture));
}

module.exports = { replay };
