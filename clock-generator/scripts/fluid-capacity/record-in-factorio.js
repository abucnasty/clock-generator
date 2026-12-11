"use strict";

// Use the guarded hub invocation in the run notes.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { deflateSync } = require("node:zlib");
const { engine, reference, verifiedFixtures, probeSource } = require("./fixture.cjs");
const { resolveCapacities } = require("./judge.cjs");

const sha256 = data => createHash("sha256").update(data).digest("hex");
const fileHash = file => sha256(fs.readFileSync(file));
const json = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n");

function anchorBlueprint() {
    const version = 2 * 2 ** 48 + 2 ** 32 + 24 * 2 ** 16;
    const blueprint = {
        item: "blueprint", version,
        entities: [{ entity_number: 1, name: "assembling-machine-1", position: { x: 0.5, y: 0.5 }, recipe: "iron-gear-wheel" }],
    };
    return "0" + deflateSync(JSON.stringify({ blueprint })).toString("base64");
}

function harnessInputs(envFile, lockedBinary) {
    process.loadEnvFile(envFile);
    const { FACTORIO_PATH, FACTORIO_HARNESS_SAVE } = process.env;
    assert(FACTORIO_PATH && FACTORIO_HARNESS_SAVE, "Missing Factorio executable or harness save setting");
    const resolve = file => path.resolve(path.dirname(envFile), file);
    const install = resolve(FACTORIO_PATH);
    const factorio = fs.realpathSync(fs.statSync(install).isDirectory() ? path.join(install, "bin/x64/factorio") : install);
    assert.equal(factorio, fs.realpathSync(lockedBinary), "Harness executable must be the locked Factorio binary");
    return { factorio, save: resolve(FACTORIO_HARNESS_SAVE) };
}

function readTrace(trace) {
    const rows = fs.readFileSync(trace, "utf8").trim().split("\n").map(line => JSON.parse(line));
    for (const row of rows) assert.notEqual(row.kind, "stop", `Probe stopped at tick ${row.tick}: ${row.reason}`);
    const [header, ...snapshots] = rows;
    assert.equal(header.kind, "header", "Missing trace header");
    assert(snapshots.every(row => row.kind === "snapshot"), "Unexpected record in capacity trace");
    return { mods: header.mods, snapshots };
}

async function main() {
    const [envFile, lockedBinary, captureDir] = process.argv.slice(2);
    assert(envFile && lockedBinary && captureDir && process.argv.length === 5,
        "Usage: node record-in-factorio.js <harness .env> <locked executable> <fresh capture directory>");

    const { factorio, save } = harnessInputs(path.resolve(envFile), lockedBinary);
    const fixtures = verifiedFixtures();
    const lua = probeSource(fixtures);
    const harness = path.join(engine, "dist/harness/factorio-harness.js");
    const { recordInFactorio } = require(harness);
    fs.mkdirSync(captureDir);
    const output = name => path.resolve(captureDir, name);
    const workDir = output("game");
    const trace = path.join(workDir, "script-output/fluid-capacity.ndjson");
    const compressed = output("trace.ndjson.zst");
    const manifest = {
        expected_factorio: reference.game_version,
        expected_build: reference.game_build,
        executable_sha256: fileHash(factorio),
        save_sha256: fileHash(save),
        harness_commit: execFileSync("git", ["-C", engine, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
        harness_module_sha256: fileHash(harness),
        reference_sha256: fileHash(path.join(__dirname, "reference.json")),
        judge_sha256: fileHash(path.join(__dirname, "judge.cjs")),
        recorder_sha256: fileHash(__filename),
        probe_sha256: sha256(lua),
    };
    json(output("manifest.json"), manifest);
    json(output("static-import.json"), fixtures);
    fs.writeFileSync(output("probe.generated.lua"), lua);
    const blueprint = anchorBlueprint();
    fs.writeFileSync(output("harness-anchor.txt"), blueprint + "\n");

    let harnessError;
    try {
        await recordInFactorio({
            factorio, save, blueprint, lua, work_dir: workDir, out: path.join(workDir, "harness-recording.json"),
            ticks: reference.settled_after + 2, warmup_ticks: 0, settle_ticks: 0, seed: [],
            unclocked: true, record_at_once: true, game_speed: 64, watch: false,
            timeout_seconds: 120, cache: false, log: console.error,
        });
    } catch (error) {
        harnessError = error;
        manifest.harness_error = error.message;
    } finally {
        try {
            const log = path.join(workDir, "factorio-current.log");
            const version = fs.existsSync(log)
                ? fs.readFileSync(log, "utf8").match(/Factorio ([\d.]+) \(build (\d+),[^\n]*/) : null;
            manifest.factorio_build_line = version?.[0] ?? null;
            if (fs.existsSync(trace)) {
                execFileSync("zstd", ["-q", "-o", compressed, "--", trace]);
                manifest.trace_sha256 = fileHash(compressed);
            }
            if (harnessError) throw harnessError;
            assert.equal(version?.[1], reference.game_version, "Factorio version in native log");
            const capture = readTrace(trace);
            manifest.mods = capture.mods;
            const result = resolveCapacities(reference, { ...capture, game_build: Number(version[2]) });
            json(output("capacities.json"), { ...result, trace: path.basename(compressed), trace_sha256: manifest.trace_sha256 });
            console.log(output("capacities.json"));
        } catch (error) {
            manifest.unresolved = error.message;
            throw error;
        } finally {
            json(output("manifest.json"), manifest);
        }
    }
}

main().catch(error => {
    console.error(error.stack);
    process.exitCode = 1;
});
