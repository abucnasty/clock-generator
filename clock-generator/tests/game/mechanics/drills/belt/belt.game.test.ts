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
import {dropsOf, firstInPlace, heldAfterDrop, laneOf, readGame, stacksOf, strayLandings, takesInFront, turns} from "./recording";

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
            if (cell.arm) {
                // inserters act before drills, whichever was built first
                if (cell.arm.job === "drops") {
                    const first = firstInPlace(recording);
                    expect(first.length, `${cell.name}: places both waited for`).toBeGreaterThan(12);
                    expect(first.filter(({by}) => by !== "inserter"), `${cell.name}: the drill first`).toEqual([]);
                } else {
                    const takes = takesInFront(recording);
                    expect(takes.length, `${cell.name}: stacks taken in front of the waiting drill`).toBeGreaterThan(12);
                    expect(takes.filter(({refilled}) => !refilled), `${cell.name}: the drill dropped later`).toEqual([]);
                }
                continue;
            }
            // every item on the belt is dropped or fed, and stays until the cell takes it
            const drops = dropsOf(recording);
            let stock = 0, next = 0;
            for (const [t, , lanes, took, put] of rows) {
                while (next < drops.length && drops[next].t === t) stock += drops[next++].count;
                expect(lanes.flatMap(stacksOf).reduce((sum, stack) => sum + stack.count, 0), `${cell.name}: the belt's items at ${t}`).toBe(stock);
                stock += put - took;
            }
            // the item that lay on the ground is on the belt after the belt's first update
            if (cell.belt_after) expect(drops.shift(), `${cell.name}: the item from the ground`).toMatchObject({t: cell.belt_after + 1, count: 1, onto: 0});
            // the lane under the drop spot; a stack of its own, never on top of another; less than a full one only after the last ore
            for (const drop of drops) {
                const stack = cell.drills[drop.drill].type === "big-mining-drill" ? cell.capacity : 1;
                const gone = rows[drop.t][1][drop.drill][3] === 0 && drop === drops.at(-1);
                expect([drop.lane, gone ? drop.count <= stack : drop.count === stack, drop.onto], `${cell.name}: the drop at ${drop.t}`)
                    .toEqual([laneOf(recording, drop.drill), true, 0]);
            }
            // a drill reads its circuit condition two updates late
            for (const [from, to] of cell.off ?? []) expect(drops.filter(drop => drop.t >= from + 2 && drop.t <= to + 2), `${cell.name}: off`).toEqual([]);
            // both bars filled in one update: single items leave a second drop, which goes on the belt in the next update; a stack of 4 never does
            if (name === "both-bars") {
                const held = heldAfterDrop(recording, drops);
                expect(held.length > 0, `${cell.name}: held a second drop`).toBe(cell.capacity === 1);
                expect(held.filter(t => !drops.some(drop => drop.t === t + 1)), `${cell.name}: held for more than an update`).toEqual([]);
            }
            // of two drills at one place that both wait, the one that has waited longer drops first
            if (name === "same-update" && cell.drills.length === 2) {
                const order = turns(recording, 1000), places = cell.open.reduce((sum, [from, to]) => sum + (to - from) / 2 + 1, 0);
                expect(order, `${cell.name}: in turn`).toEqual(Array.from({length: places}, (_, i) => i % 2));
            }
            if (cell.drills.length === 1 && !cell.frozen) expect(strayLandings(recording, drops)).toEqual([]);
        }
        const control = recordings.find(({cell}) => cell.name === "control");
        if (control) {
            const drops = dropsOf(control).map(drop => [drop.t, drop.lane, drop.count]);
            const committed = decompressed(CONTROL_DROPS).trim().split("\n").slice(1).map(line => [Number(line.split(",")[0]), 2, Number(line.split(",")[3])]);
            expect(drops, "the drops of the first recording").toEqual(committed);
        }
    } finally {if (!retained) fs.rmSync(scratch, {recursive: true, force: true});}
}, 1_000_000);
