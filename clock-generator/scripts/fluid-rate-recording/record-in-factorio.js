"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { deflateSync, zstdCompressSync } = require("node:zlib");
const { parseEnv } = require("node:util");
const { engine, fileHash, read, write } = require("./prepare.cjs");
const { replay } = require("./replay.cjs");
const { CLOCK_HEAD, TOTAL } = require("./protocol.cjs");

function harnessInputs(envFile, lockedBinary) {
    const { FACTORIO_PATH, FACTORIO_HARNESS_SAVE } = parseEnv(fs.readFileSync(envFile, "utf8"));
    assert(FACTORIO_PATH && FACTORIO_HARNESS_SAVE, "Harness .env needs the dedicated executable and save");
    const resolve = file => path.resolve(path.dirname(envFile), file);
    const install = resolve(FACTORIO_PATH);
    const factorio = fs.realpathSync(fs.statSync(install).isDirectory() ? path.join(install, "bin/x64/factorio") : install);
    assert.equal(factorio, fs.realpathSync(lockedBinary), "Harness .env must select the locked Factorio binary");
    return { factorio, save: resolve(FACTORIO_HARNESS_SAVE) };
}

function anchorBlueprint() {
    const blueprint = {
        item: "blueprint", version: 2 * 2 ** 48 + 2 ** 32 + 24 * 2 ** 16,
        entities: [{ entity_number: 1, name: "assembling-machine-1", position: { x: 0.5, y: 0.5 }, recipe: "iron-gear-wheel" }],
    };
    return "0" + deflateSync(JSON.stringify({ blueprint })).toString("base64");
}

function report(verdict) {
    return [
        `# ${verdict.metal} fluid recording on Factorio ${verdict.game_version ?? "unverified"}`, "",
        `Overall verdict **${verdict.status}**${verdict.reason ? ` (${verdict.reason})` : ""}.`, "",
        `One copy at ${verdict.target_fluid_per_second} fluid/s. Period ${verdict.period} ticks. Model \`${verdict.clock_head}\`.`, "",
        ...["healthy", "supply", "draw"].map(name => `- ${name}: ${verdict[name]?.status ?? "unresolved"}`),
        ...(verdict.threshold ? [`- threshold cells: ${verdict.threshold.status} (${verdict.threshold.cell_count ?? 0} cells)`] : []),
        ...(verdict.healthy?.pre_repeat ? ["", `First repeat ${verdict.healthy.first_repeat ?? "unobserved"}. Startup delivery loss ${verdict.healthy.pre_repeat.plates_lost} plates.`] : []),
        ...(verdict.healthy?.periods?.length ? ["",
            "| Cycle | Ticks | Made | Draw | Plates made | Plates delivered |",
            "| --- | --- | ---: | ---: | ---: | ---: |",
            ...verdict.healthy.periods.map(p => `| ${p.cycle} | ${p.from}–${p.to} | ${p.counts.made} | ${p.counts.draw} | ${p.counts.plates} | ${p.counts.delivered_plates} |`)] : []),
        "", "See verdict.json for calibration, the live caster connection, control boundaries, stock and timing.", "",
    ].join("\n");
}

async function capture(metal, prepared, envFile, lockedBinary, destination) {
    const { factorio, save } = harnessInputs(path.resolve(envFile), lockedBinary);
    const plan = read(path.join(prepared, "plan.json"));
    assert.equal(plan.metal, metal);
    assert.equal(plan.clock_head, CLOCK_HEAD);
    assert.equal(plan.setup_ticks + plan.healthy_ticks + plan.control_ticks + 2, TOTAL);
    const harness = path.join(engine, "dist/harness/factorio-harness.js");
    const { recordInFactorio } = require(harness);
    const output = name => path.resolve(destination, name);
    fs.mkdirSync(destination);
    for (const file of ["plan.json", "clock.json", "prediction.json", "input-hashes.json", "static-import.json", "probe.generated.lua"]) {
        fs.copyFileSync(path.join(prepared, file), output(file), fs.constants.COPYFILE_EXCL);
    }
    const lua = fs.readFileSync(output("probe.generated.lua"), "utf8");
    const workDir = output("game");
    const manifest = {
        checked_clock_head: CLOCK_HEAD,
        harness_commit: execFileSync("git", ["-C", engine, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
        harness_sha256: fileHash(harness),
        executable_sha256: fileHash(factorio),
        save_sha256: fileHash(save),
        plan_sha256: fileHash(output("plan.json")),
        probe_sha256: fileHash(output("probe.generated.lua")),
        clock_sha256: fileHash(output("clock.json")),
        prediction_sha256: fileHash(output("prediction.json")),
        judge_sha256: fileHash(path.join(__dirname, "judge.cjs")),
        requested_ticks: TOTAL,
    };
    try {
        await recordInFactorio({
            factorio, save, blueprint: anchorBlueprint(), lua, work_dir: workDir,
            out: path.join(workDir, "harness-recording.json"), ticks: TOTAL, warmup_ticks: 0, settle_ticks: 0,
            seed: [], unclocked: true, record_at_once: true, game_speed: 64, watch: false, timeout_seconds: 300, cache: false,
            log: console.error,
        });
    } catch (error) {
        manifest.harness_error = error.message;
    }
    const log = path.join(workDir, "factorio-current.log");
    const version = fs.existsSync(log) && fs.readFileSync(log, "utf8").match(/Factorio ([\d.]+) \(build (\d+),[^\n]*/);
    manifest.factorio_build_line = version?.[0] ?? null;
    manifest.game_version = version?.[1] ?? null;
    manifest.game_build = version ? Number(version[2]) : null;
    const raw = path.join(workDir, "script-output/fluid-rate.ndjson");
    if (fs.existsSync(raw)) {
        const compressed = output("trace.ndjson.zst");
        fs.writeFileSync(compressed, zstdCompressSync(fs.readFileSync(raw)), { flag: "wx" });
        manifest.trace_sha256 = fileHash(compressed);
    }
    write(output("manifest.json"), manifest);
    const verdict = replay(destination);
    write(output("verdict.json"), verdict);
    fs.writeFileSync(output("REPORT.md"), report(verdict), { flag: "wx" });
    return verdict;
}

if (require.main === module) {
    const { test } = require("node:test");
    const { FLUID_RATE_METAL: metal, FLUID_RATE_PREPARED: prepared, FLUID_RATE_ENV: envFile,
        FLUID_RATE_BINARY: lockedBinary, FLUID_RATE_CAPTURE: destination } = process.env;
    assert(["iron", "copper"].includes(metal) && prepared && envFile && lockedBinary && destination,
        "Use the guarded invocation in the fixture's RUN.md");
    test(`fluid rate recording: ${metal}`, async () => {
        const result = await capture(metal, prepared, envFile, lockedBinary, destination);
        assert.equal(result.status, "pass", `${result.reason ?? "native verdict"}; see ${destination}/verdict.json`);
    });
}
