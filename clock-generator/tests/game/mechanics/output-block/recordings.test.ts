import {describe, expect, test} from "vitest";
import {OverloadMultiplier} from "../../../../src/entities/machine/traits/overload-multiplier";
import {loadRecording as loadLimitRecording} from "../insertion-limit/recording";
import {CONTROL, CRAFTS, PREDICTIONS, TRIALS} from "./cases";
import {loadRecording, type MachineInfo} from "./recording";
import {machineAfter, refusesIngredient} from "./simulation";

/**
 * The recording of output-block.game.test.ts, read offline: machines with several item products, one of them left in the
 * output. What the game does, and where the simulator still differs. See README.md.
 */
const recording = loadRecording();
const infoOf = (name: string) => recording.info.trials.find(it => it.name === name)!;
const several = TRIALS.filter(it => it.outputs);

/** The rule: a product keeps ingredients out from its amount in the recipe times the overload multiplier */
function blocksOf(info: MachineInfo): Record<string, number> {
    const {overload_multiplier} = OverloadMultiplier.fromCraftingSpeed(info.crafting_speed, info.energy_required);
    return Object.fromEntries(info.products.map(it => [it.name, it.amount * overload_multiplier]));
}
const atABlock = (info: MachineInfo, output: Record<string, number>) => {
    const blocks = blocksOf(info);
    return Object.entries(output).some(([name, count]) => count >= blocks[name]);
};

/** The rows of a craft case as objects by column */
function rowsOf(name: string): Record<string, number>[] {
    const {columns} = recording.info.crafts.find(it => it.name === name)!;
    return recording.crafts[name].map(row => Object.fromEntries(columns.map((column, k) => [column, row[k]])));
}
const status = (row: Record<string, number>) => recording.info.status[String(row.status)];

test("the game version, and the committed insertion limit case with the same result in this run", () => {
    expect(recording.info.version).toBe("2.1.24");
    expect(recording.finished).toBe(true);
    expect(recording.trials[CONTROL]).toEqual(loadLimitRecording("hand-large").trials[CONTROL]);
});

describe("every product keeps ingredients out at its own output block", () => {
    test.each(several)("$name: an inserter starts a hand only while every product is under its block", ({name, outputs}) => {
        const info = infoOf(name), trials = recording.trials[name];
        expect(trials.map(it => it.output)).toEqual(outputs);
        for (const trial of trials) {
            const label = JSON.stringify(trial.output);
            expect.soft(trial.products, `${label}: what the script put in stayed`).toEqual(info.products.map(it => trial.output![it.name] ?? 0));
            expect.soft(trial.dropped, label).toBe(!atABlock(info, trial.output!));
            expect.soft(trial.held > 0, label).toBe(trial.dropped);
        }
    });

    test.each(PREDICTIONS)("$trial, $product: the block predicted before the run ($game)", ({trial, product, game}) => {
        const alone = recording.trials[trial].filter(it => Object.keys(it.output!).join() === product);
        const refused = alone.filter(it => !it.dropped).map(it => it.output![product]);
        expect(refused.length ? Math.min(...refused) : null).toBe(game);
        if (game !== null) expect(alone.some(it => it.dropped && it.output![product] === game - 1)).toBe(true);
    });

    test.each(CRAFTS.filter(it => it.feeds))("$name: a crafting machine is brought ingredients by the same rule", ({name, feeds}) => {
        const info = recording.info.crafts.find(it => it.name === name)!, rows = rowsOf(name);
        for (const {item} of feeds!) rows.slice(1).forEach((row, k) => {
            const before = rows[k];
            if (row[`feed:${item}`] <= before[`feed:${item}`]) return;
            const output = Object.fromEntries(info.products.map(it => [it.name, before[`out:${it.name}`]]));
            expect.soft(atABlock(info, output), `a new hand of ${item} at tick ${row.t} with ${JSON.stringify(output)}`).toBe(false);
        });
    });

    test("the crafts go on past the block from what the machine holds, then stop for good", () => {
        const kovarex = rowsOf("kovarex-238-stays").at(-1)!;
        expect([kovarex.finished, kovarex["out:uranium-238"], status(kovarex)]).toEqual([4, 8, "full_output"]);
        const crushing = rowsOf("crushing-copper-stays").at(-1)!;
        expect([crushing.finished, crushing["out:copper-ore"], status(crushing)]).toEqual([3, 12, "full_output"]);
        expect(rowsOf("uranium-235-stays-from-2").at(-1)!.finished).toBe(0);
        // the same machine with both products taken away
        expect(rowsOf("kovarex-both-leave").at(-1)!.finished).toBe(11);
    });
});

describe("a craft whose product has no room starts, and waits when it is finished", () => {
    // [case, the ingredient, how many a craft takes, the product, the tick in which the finished craft waits, crafts before it, the taker's start]
    test.each([
        ["kovarex-uranium-238-at-100", "uranium-235", 40, "uranium-238", 1030, 0, 3500],
        ["kovarex-uranium-238-at-99", "uranium-235", 40, "uranium-238", 1030, 0, 3500],
        ["kovarex-uranium-238-at-98", "uranium-235", 40, "uranium-238", 2059, 1, 3500],
        ["kovarex-uranium-235-at-60", "uranium-235", 40, "uranium-235", 1030, 0, 3500],
        ["kovarex-uranium-235-at-59", "uranium-235", 40, "uranium-235", 2059, 1, 3500],
        ["uranium-235-at-100", "uranium-ore", 10, "uranium-235", 207, 0, 3000],
        ["jellynut-seed-at-10", "jellynut", 1, "jellynut-seed", 17, 0, 3000],
    ])("%s", (name, ingredient, amount, product, waits_at, crafts_before, taken_from) => {
        const rows = rowsOf(name);
        expect(rows[2].t).toBe(2);
        expect(rows[1][`in:${ingredient}`] - rows[2][`in:${ingredient}`], "the first craft took its ingredients").toBe(amount);
        const waits = rows.findIndex(row => row.progress >= 1);
        expect([rows[waits].t, rows[waits].finished, status(rows[waits])]).toEqual([waits_at, crafts_before, "full_output"]);
        // nothing changed until the product's inserter was let go
        expect(rows[waits + 1].t).toBe(taken_from);
        // the products of the whole craft come in one tick, in a tick in which a hand left the output
        const released = rows.findIndex(row => row.finished > crafts_before);
        expect(rows[released][`take:${product}`]).toBeGreaterThan(rows[released - 1][`take:${product}`]);
    });

    test("the room is asked for every product, also for one that a craft seldom gives", () => {
        // 98 of 100 jellynut crafts give no seed and 993 of 1000 uranium crafts no uranium-235; the first craft without room
        // for one waited in each of these four machines
        const first = (name: string) => rowsOf(name).find(row => row.progress >= 1)!;
        expect(first("uranium-235-at-100")["out:uranium-235"]).toBe(100);
        for (const name of ["jellynut-seed-at-10", "jellynut-seed-at-9", "jellynut-seed-at-9-again"]) {
            expect(first(name)["out:jellynut-seed"], name).toBe(10);
            const rows = rowsOf(name);
            // with 9 seeds the crafts go on: none waits while one more seed fits
            for (const row of rows) if (row.progress >= 1) expect.soft(row["out:jellynut-seed"], `${name}, tick ${row.t}`).toBe(10);
        }
    });
});

/**
 * Where the simulator does not follow the game yet. These hold what it does today, so that a repair has to change them.
 * Kovarex is left out: the simulator keeps one stock of an item that is an ingredient and a product.
 */
describe("the simulator's difference", () => {
    test.each(several.filter(it => it.name !== "kovarex"))("$name: only the main product keeps ingredients out", ({name, ingredient}) => {
        const info = infoOf(name), main = info.recipe === "advanced-metallic-asteroid-crushing" ? "iron-ore" : info.recipe === "uranium-processing" ? "uranium-238" : "jelly";
        for (const trial of recording.trials[name]) {
            const output = trial.output!;
            expect.soft(refusesIngredient(info, ingredient, output), JSON.stringify(output)).toBe((output[main] ?? 0) >= blocksOf(info)[main]);
        }
    });

    test.each([["uranium-235-at-100", {"uranium-ore": 40}], ["jellynut-seed-at-10", {jellynut: 40}]])("%s: the craft does not start", (name, inputs) => {
        const info = recording.info.crafts.find(it => it.name === name)!;
        expect(machineAfter(info, inputs, CRAFTS.find(it => it.name === name)!.output!, 500)).toMatchObject({progress: 0, finished: 0});
        expect(machineAfter(info, inputs, {}, 5).progress).toBeGreaterThan(0);
    });
});
