import fs from "fs";
import os from "os";
import path from "path";
import {expect, test} from "vitest";
import {FactorioBlueprintFile} from "../../../../../src/blueprints/blueprint";
import {encodeBlueprintFile} from "../../../../../src/blueprints/serde";
import {recordInFactorio} from "../../../../../src/harness/factorio-harness";
import {decompressed, writeCommitted} from "../../../../committed-data.cjs";
import {composeProbeSource} from "../../../helpers/probe-source";
import {BELT_GAMES} from "./cases";
import {dropsOf, readGame, stacksOf, strayLandings} from "./recording";

/**
 * Drills dropping onto turbo belts, logged every tick (probe.lua), many cells in a game. DRILLS_CAPTURE_DIR/<game>/<cell>.json.zst keeps
 * each cell's recording. See README.md.
 */
const CONTROL_DROPS = path.join(__dirname, "../../../../../../clock-generator-core/crates/core/tests/fixtures/drill-belt-b5-placements.csv.zst");

for (const {name, cells} of BELT_GAMES) test(`drills onto a belt: ${name}`, async context => {
    const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE;
    context.skip(!factorio || !save || !fs.existsSync(save), "Factorio harness is not configured");
    const retained = process.env.DRILLS_CAPTURE_DIR;
    const scratch = retained ? path.resolve(retained, name) : fs.mkdtempSync(path.join(os.tmpdir(), "drills-belt-"));
    if (retained && fs.existsSync(scratch) && fs.readdirSync(scratch).length) throw new Error("Choose a new empty DRILLS_CAPTURE_DIR");
    fs.mkdirSync(scratch, {recursive: true});
    const work = path.join(scratch, "game");
    try {
        // the recorder starts only with a machine or an inserter in the build: an idle assembler on the save's own surface
        const blueprint = encodeBlueprintFile({blueprint: {item: "blueprint", label: `Drills onto a belt ${name}`, version: 562949955649536,
            entities: [{entity_number: 1, name: "assembling-machine-1", position: {x: 0.5, y: 0.5}, recipe: "rail"}]}} as unknown as FactorioBlueprintFile);
        const lua = composeProbeSource(path.join(__dirname, "probe.lua"), {scenarios: cells});
        await recordInFactorio({factorio: factorio!, save: save!, blueprint, lua, out: path.join(scratch, "recording.json"), work_dir: work,
            ticks: Math.max(...cells.map(cell => cell.ticks)) + 30, warmup_ticks: 1, settle_ticks: 0, seed: [], unclocked: true, game_speed: 1000,
            watch: false, timeout_seconds: 900, log() {}});
        const recordings = readGame(path.join(work, "script-output/drill-belt"), cells);
        if (retained) for (const recording of recordings) writeCommitted(path.join(scratch, `${recording.cell.name}.json.zst`), JSON.stringify(recording));
        for (const recording of recordings) {
            const {cell, rows} = recording;
            expect(rows.map(row => row[0]), `${cell.name}: a row an update`).toEqual(Array.from({length: cell.ticks + 1}, (_, t) => t));
            // every item on the belt is dropped or fed, and stays until the cell takes it
            const drops = dropsOf(recording);
            let stock = 0, next = 0;
            for (const [t, , lanes, took, put] of rows) {
                while (next < drops.length && drops[next].t === t) stock += drops[next++].count;
                expect(lanes.flatMap(stacksOf).reduce((sum, stack) => sum + stack.count, 0), `${cell.name}: the belt's items at ${t}`).toBe(stock);
                stock += put - took;
            }
            // the lane on the drill's own side, or the right one from the belt's ends; a stack of its own, never on top of another
            for (const drop of drops) {
                const {side, type} = cell.drills[drop.drill];
                expect([drop.lane, drop.count, drop.onto], `${cell.name}: the drop at ${drop.t}`)
                    .toEqual([side === "left" ? 1 : 2, type === "big-mining-drill" ? cell.capacity : 1, 0]);
            }
            if (cell.drills.length === 1 && !cell.frozen) expect(strayLandings(recording, drops)).toEqual([]);
        }
        if (name === "control") {
            const drops = dropsOf(recordings[0]).map(drop => [drop.t, drop.lane, drop.count]);
            const committed = decompressed(CONTROL_DROPS).trim().split("\n").slice(1).map(line => [Number(line.split(",")[0]), 2, Number(line.split(",")[3])]);
            expect(drops, "the drops of the first recording").toEqual(committed);
        }
    } finally {if (!retained) fs.rmSync(scratch, {recursive: true, force: true});}
}, 1_000_000);
