import fs from "fs";
import os from "os";
import path from "path";
import { expect, test } from "vitest";
import { FactorioBlueprintFile } from "../../../../src/blueprints/blueprint";
import { encodeBlueprintFile } from "../../../../src/blueprints/serde";
import { recordInFactorio } from "../../../../src/harness/factorio-harness";
import { composeProbeSource } from "../../helpers/probe-source";
import { streamTicks } from "../belt-join/cases";
import { CopyRows, keptCopy, loadKept, parseInfo, parseLog } from "../belt-join/recording";
import { controlCopy, CONTROLS, EXTRA_STEPS, NO_PRIORITY, SplitterCopy, TICKS } from "./cases";
import { differences, loadRecording, recordingOf, replay, writeRecording } from "./recording";
import { RULE } from "./reference";

/**
 * Records the copies without priority beside the controls in one game, with the probe of the belt join family.
 * SPLITTER_CAPTURE_DIR keeps the run; SPLITTER_COPIES (names, comma-separated) records some of the copies, always with
 * every control. comparison.json there has, for each copy and each first input, every lane's first difference from the rule
 * alone; the test allows for the two differences that cases.ts names (EXTRA_STEPS).
 */
test("splitter: the game gives the controls again and the rule's rows without priority", async context => {
    const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE;
    context.skip(!(factorio && save && fs.existsSync(save)), "Factorio harness is not configured");
    const wanted = process.env.SPLITTER_COPIES?.split(",").map(name => name.trim());
    if (wanted?.some(name => !NO_PRIORITY.some(copy => copy.name === name))) throw new Error("Unknown SPLITTER_COPIES entry");
    const copies = NO_PRIORITY.filter(copy => !wanted || wanted.includes(copy.name));
    const all: SplitterCopy[] = [...copies, ...CONTROLS.map(controlCopy)];

    const retained = process.env.SPLITTER_CAPTURE_DIR;
    const scratch = retained ? path.resolve(retained) : fs.mkdtempSync(path.join(os.tmpdir(), "splitter-"));
    if (retained && fs.existsSync(scratch) && fs.readdirSync(scratch).length) throw new Error("Choose a new empty SPLITTER_CAPTURE_DIR");
    fs.mkdirSync(scratch, { recursive: true });
    try {
        // The recorder starts only with a machine or an inserter in the build. Place an idle assembler away from the copies.
        const blueprint = encodeBlueprintFile({ blueprint: { item: "blueprint", label: "Splitter", version: 562949955649536,
            entities: [{ entity_number: 1, name: "assembling-machine-1", position: { x: 0.5, y: 0.5 }, recipe: "rail" }] } } as unknown as FactorioBlueprintFile);
        const lua = composeProbeSource(path.join(__dirname, "../belt-join/probe.lua"), { ticks: TICKS, copies: all.map(copy => ({
            name: copy.name, entities: copy.entities, priority: copy.priority, ends: copy.ends,
            streams: copy.streams.map(s => ({ line: s.line, spot: s.spot, ticks: streamTicks(s) })),
        })) });
        await recordInFactorio({ factorio: factorio!, save: save!, blueprint, lua, out: path.join(scratch, "recording.json"),
            work_dir: path.join(scratch, "game"), ticks: TICKS + 30, warmup_ticks: 1, settle_ticks: 0,
            seed: [], unclocked: true, game_speed: 1000, watch: false, timeout_seconds: 900, log() {} });
        const output = path.join(scratch, "game/script-output/belt-join");
        const info = parseInfo(fs.readFileSync(path.join(output, "info.json"), "utf8"));
        const rows = parseLog(fs.readFileSync(path.join(output, "log.txt"), "utf8"), info);
        const rowsOf = (name: string): CopyRows => {
            const own = rows.get(name) ?? [];
            if (own.length !== TICKS + 1 || own.filter(Boolean).length !== TICKS + 1) throw new Error(`${name}: rows are missing`);
            return own;
        };
        expect.soft(info.problems).toEqual([]);
        expect.soft(info.belt_stack_size_bonus).toBe(3);

        const controls = Object.fromEntries(CONTROLS.map(copy => {
            const committed = loadKept(copy.name);
            const now = keptCopy(copy, info, rowsOf(copy.name));
            const first = now.rows.findIndex((row, t) => JSON.stringify(row) !== JSON.stringify(committed.rows[t]));
            return [copy.name, { equal: JSON.stringify(now) === JSON.stringify(committed), first_other_tick: first }];
        }));
        const comparison = Object.fromEntries(copies.map(copy => {
            const recording = recordingOf(copy, info, rowsOf(copy.name));
            writeRecording(path.join(scratch, "recordings"), recording);
            const against = (first_input: "left" | "right") => differences(recording, replay(copy, recording, { ...RULE, first_input }));
            return [copy.name, { priority: recording.priority, first_input_left: against("left"), first_input_right: against("right") }];
        }));
        fs.writeFileSync(path.join(scratch, "comparison.json"), JSON.stringify({ factorio: info.factorio, controls, comparison }, null, 1));
        for (const [name, control] of Object.entries(controls)) expect.soft(control, name).toEqual({ equal: true, first_other_tick: -1 });
        for (const copy of copies) {
            const recording = loadRecording(copy.name, path.join(scratch, "recordings"));
            expect.soft(recording.priority, copy.name).toEqual(["none", "none"]);
            expect.soft(differences(recording, replay(copy, recording, RULE, EXTRA_STEPS[copy.name])), copy.name).toEqual([]);
        }
    } finally {
        if (!retained) fs.rmSync(scratch, { recursive: true, force: true });
    }
}, 1_000_000);
