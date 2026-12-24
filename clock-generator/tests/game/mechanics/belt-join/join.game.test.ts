import fs from "fs";
import os from "os";
import path from "path";
import { expect, test } from "vitest";
import { FactorioBlueprintFile } from "../../../../src/blueprints/blueprint";
import { encodeBlueprintFile } from "../../../../src/blueprints/serde";
import { recordInFactorio } from "../../../../src/harness/factorio-harness";
import { composeProbeSource } from "../../helpers/probe-source";
import { checkPckSetup, InserterTrace } from "./pck-audit";
import { compressed, keptCopy, parseInfo, parseLog, replay, writeKept } from "./recording";
import { joinRun } from "./run-config";

/**
 * The legacy belt-join suite can record and immediately replay its kept cases. The two Piece 6 suites record evidence for
 * offline replay and require a retained directory. JOIN_COPIES filters within the selected suite.
 */
test("belt join: the game builds and records every selected copy", async context => {
    const run = joinRun(process.env);
    const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE;
    const configured = Boolean(factorio && save && fs.existsSync(save));
    if (run.pck && !configured) throw new Error("The Piece 6 Factorio harness must be configured");
    context.skip(!configured, "Factorio harness is not configured");

    const retained = process.env.JOIN_CAPTURE_DIR;
    if (run.pck && !retained) throw new Error("Piece 6 requires a retained JOIN_CAPTURE_DIR");
    const scratch = retained ? path.resolve(retained) : fs.mkdtempSync(path.join(os.tmpdir(), "belt-join-"));
    if (retained && fs.existsSync(scratch) && fs.readdirSync(scratch).length) throw new Error("Choose a new empty JOIN_CAPTURE_DIR");
    fs.mkdirSync(scratch, { recursive: true });
    const output = path.join(scratch, "game/script-output/belt-join");
    const info_file = path.join(output, "info.json");
    const trace_file = path.join(output, "inserters.jsonl");
    try {
        // The recorder starts only with a machine or an inserter in the build. Place an idle assembler away from the copies.
        const blueprint = encodeBlueprintFile({ blueprint: { item: "blueprint", label: "Belt join", version: 562949955649536,
            entities: [{ entity_number: 1, name: "assembling-machine-1", position: { x: 0.5, y: 0.5 }, recipe: "rail" }] } } as unknown as FactorioBlueprintFile);
        const lua = composeProbeSource(path.join(__dirname, "probe.lua"), run.probe);
        try {
            await recordInFactorio({ factorio: factorio!, save: save!, blueprint, lua, out: path.join(scratch, "recording.json"),
                work_dir: path.join(scratch, "game"), ticks: run.pck ? run.ticks : run.ticks + 30, warmup_ticks: 1, settle_ticks: 0,
                seed: [], unclocked: true, game_speed: 1000, watch: false, timeout_seconds: 900, log() {},
                ...(run.pck && { cache: false }) });
        } catch (error) {
            if (!run.pck) throw error;
            // Startup errors can contain installation and save paths. The detailed server log stays in the retained game directory.
            // eslint-disable-next-line preserve-caught-error -- a cause would print those paths
            throw new Error("Piece 6 recording failed. See the retained game directory and server log.");
        } finally {
            if (run.pck && fs.existsSync(info_file)) fs.copyFileSync(info_file, path.join(scratch, "info.json"));
            if (run.pck && fs.existsSync(trace_file)) {
                fs.writeFileSync(path.join(scratch, "inserters.jsonl.zst"), compressed(fs.readFileSync(trace_file, "utf8")));
            }
        }
        expect(fs.existsSync(info_file), "the probe wrote its log").toBe(true);
        const info = parseInfo(fs.readFileSync(info_file, "utf8"));
        expect.soft(info.problems).toEqual([]);
        expect.soft(info.research_unchanged && info.research_unchanged_at_end).toBe(true);
        expect.soft(info.belt_stack_size_bonus).toBe(run.beltStackSizeBonus);
        if (run.pck) {
            expect.soft(info.factorio).toBe("2.1.24");
            expect.soft(info.ticks).toBe(run.ticks);
        }
        const rows = parseLog(fs.readFileSync(path.join(output, "log.txt"), "utf8"), info);
        const traces = new Map<string, InserterTrace[]>();
        if (run.auditOnly) for (const row of fs.readFileSync(trace_file, "utf8").trim().split("\n").filter(Boolean)) {
            const sample = JSON.parse(row) as InserterTrace;
            if (!traces.has(sample.copy)) traces.set(sample.copy, []);
            traces.get(sample.copy)!.push(sample);
        }
        const differ: string[] = [];
        for (const copy of run.copies) {
            const copy_rows = rows.get(copy.name) ?? [];
            const last_tick = "ticks" in copy ? Math.min(run.ticks, copy.ticks) : run.ticks;
            const complete = copy_rows.length === last_tick + 1 && copy_rows.filter(Boolean).length === last_tick + 1;
            expect.soft(complete, `${copy.name}: complete rows from tick 0 to ${last_tick}`).toBe(true);
            if (!complete) continue;
            const kept = keptCopy(copy, info, copy_rows);
            if (retained && !run.auditOnly) writeKept(scratch, kept);
            if ("entities" in copy && run.auditOnly) {
                const own = info.copies.find(c => c.name === copy.name)!;
                differ.push(...checkPckSetup(copy, own, kept, traces.get(copy.name) ?? [], last_tick));
            } else if ("kept" in copy && copy.kept) {
                const first = replay(copy, kept);
                if (first) differ.push(`${copy.name} t${first.t}: game ${first.game.join(" ")}; model ${first.model.join(" ")}`);
            }
        }
        expect(differ, "setup or legacy replay discrepancies").toEqual([]);
    } finally {
        if (!retained) fs.rmSync(scratch, { recursive: true, force: true });
    }
}, 1_000_000);
