import fs from "fs";
import os from "os";
import path from "path";
import { expect } from "vitest";
import { FactorioBlueprintFile } from "../../../../src/blueprints/blueprint";
import { encodeBlueprintFile } from "../../../../src/blueprints/serde";
import { recordInFactorio } from "../../../../src/harness/factorio-harness";
import { composeProbeSource } from "../../helpers/probe-source";
import { JoinCopy, streamTicks, TICKS } from "../belt-join/cases";
import { CopyRows, JoinInfo, keptCopy, loadKept, parseInfo, parseLog } from "../belt-join/recording";
import { CONTROLS, SplitterCopy } from "./cases";
import { strangeMoves } from "./judge";
import type { SplitterRecording } from "./recording";

/** What the game tests of this family share: one game with some copies beside the controls, recorded by the belt join family's probe */

/** The configured Factorio and harness save, or null */
export function harness(): { factorio: string; save: string } | null {
    const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE;
    return factorio && save && fs.existsSync(save) ? { factorio, save } : null;
}

/** SPLITTER_COPIES (names, comma-separated) takes some of the copies */
export function wantedOf(copies: SplitterCopy[]): SplitterCopy[] {
    const wanted = process.env.SPLITTER_COPIES?.split(",").map(name => name.trim());
    if (wanted?.some(name => !copies.some(copy => copy.name === name))) throw new Error("Unknown SPLITTER_COPIES entry");
    return copies.filter(copy => !wanted || wanted.includes(copy.name));
}

/** A folder for the run: SPLITTER_CAPTURE_DIR, which is kept, or a temporary one */
export async function withScratch(run: (scratch: string) => Promise<void>): Promise<void> {
    const retained = process.env.SPLITTER_CAPTURE_DIR;
    const scratch = retained ? path.resolve(retained) : fs.mkdtempSync(path.join(os.tmpdir(), "splitter-"));
    if (retained && fs.existsSync(scratch) && fs.readdirSync(scratch).length) throw new Error("Choose a new empty SPLITTER_CAPTURE_DIR");
    fs.mkdirSync(scratch, { recursive: true });
    try {
        await run(scratch);
    } finally {
        if (!retained) fs.rmSync(scratch, { recursive: true, force: true });
    }
}

type Controls = Record<string, { equal: boolean; first_other_tick: number }>;

/** Writes where each copy's splitter stands in the game. It goes behind the probe, which holds the copies in `runs` */
export const PLACES_LUA = `
local places = {}
for _, run in ipairs(runs) do
    for _, piece in ipairs(run.pieces) do
        if piece.entity.type == "splitter" then
            places[#places + 1] = {name = run.copy.name, x = piece.entity.position.x, y = piece.entity.position.y}
        end
    end
end
helpers.write_file("belt-join/places.json", helpers.table_to_json(places), false)
`;

/** Records the copies, the controls among them, in one game, and sets the controls against their committed recordings. `more_lua` goes behind the probe */
export async function recordCopies(all: SplitterCopy[], scratch: string, join_controls: JoinCopy[] = CONTROLS, more_lua = ""): Promise<{ info: JoinInfo; rowsOf: (name: string) => CopyRows; controls: Controls }> {
    const ticks = Math.max(...all.map(copy => copy.ticks ?? TICKS));
    // The recorder starts only with a machine or an inserter in the build. Place an idle assembler away from the copies.
    const blueprint = encodeBlueprintFile({ blueprint: { item: "blueprint", label: "Splitter", version: 562949955649536,
        entities: [{ entity_number: 1, name: "assembling-machine-1", position: { x: 0.5, y: 0.5 }, recipe: "rail" }] } } as unknown as FactorioBlueprintFile);
    const lua = composeProbeSource(path.join(__dirname, "../belt-join/probe.lua"), { ticks, copies: all.map(copy => ({
        name: copy.name, entities: copy.entities, priority: copy.priority, ends: copy.ends, hands: copy.hands,
        streams: copy.streams.map(s => ({ line: s.line, spot: s.spot, ticks: streamTicks(s) })),
        // the probe logs a copy to its own last tick
        ...((copy.ticks ?? TICKS) !== ticks && { ticks: copy.ticks ?? TICKS }),
    })) }) + more_lua;
    await recordInFactorio({ ...harness()!, blueprint, lua, out: path.join(scratch, "recording.json"),
        work_dir: path.join(scratch, "game"), ticks: ticks + 30, warmup_ticks: 1, settle_ticks: 0,
        seed: [], unclocked: true, game_speed: 1000, watch: false, timeout_seconds: 900, log() {} });
    const output = path.join(scratch, "game/script-output/belt-join");
    const info = parseInfo(fs.readFileSync(path.join(output, "info.json"), "utf8"));
    const rows = parseLog(fs.readFileSync(path.join(output, "log.txt"), "utf8"), info);
    const rowsOf = (name: string): CopyRows => {
        const own = rows.get(name) ?? [];
        const count = (all.find(copy => copy.name === name)!.ticks ?? TICKS) + 1;
        if (own.length !== count || own.filter(Boolean).length !== count) throw new Error(`${name}: rows are missing`);
        return own;
    };
    const controls = Object.fromEntries(join_controls.map(copy => {
        const committed = loadKept(copy.name);
        const now = keptCopy(copy, info, rowsOf(copy.name));
        const first = now.rows.findIndex((row, t) => JSON.stringify(row) !== JSON.stringify(committed.rows[t]));
        return [copy.name, { equal: JSON.stringify(now) === JSON.stringify(committed), first_other_tick: first }];
    }));
    return { info, rowsOf, controls };
}

/** The setup of a copy as the game reads it back: the priorities, and what differs from the layout */
export function setupOf(copy: SplitterCopy, recording: SplitterRecording) {
    const lengths = new Map(recording.lines);
    return { priority: recording.priority, strange_moves: strangeMoves(copy, recording),
        other_lengths: copy.layout.lines.filter(line => lengths.get(line.id) !== line.length).map(line => `${line.id}: ${lengths.get(line.id)}, not ${line.length}`) };
}
export const SOUND_SETUP = { priority: ["none", "none"], strange_moves: [], other_lengths: [] };

/** A run counts only when the game gives the controls again */
export function expectSound(info: JoinInfo, controls: Controls): void {
    expect.soft(info.problems).toEqual([]);
    expect.soft(info.belt_stack_size_bonus).toBe(3);
    for (const [name, control] of Object.entries(controls)) expect.soft(control, name).toEqual({ equal: true, first_other_tick: -1 });
}
