import path from "path";
import {describe, expect, test} from "vitest";
import {decompressed} from "../../../committed-data.cjs";
import {OverloadMultiplier} from "../../../../src/entities/machine/traits/overload-multiplier";
import {loadRecording as loadLimitRecording} from "../insertion-limit/recording";
import {CONTROL, CRAFTS, PREDICTIONS, TRIALS} from "./cases";
import {loadRecording, type MachineInfo} from "./recording";
import {FULL_OUTPUT, machineThrough, refusesIngredient} from "./simulation";

/**
 * The recording of output-block.game.test.ts, read offline: machines with several item products, one of them left in the
 * output. What the game does, and that the simulator does the same. See README.md.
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

    test("a full productivity bar waits for the room of every product, in the middle of a craft", () => {
        const [, first, waits, taker, released] = rowsOf("jellynut-bonus-seed-at-10").slice(1);
        expect([first.t, first.finished]).toEqual([2, 0]);
        // the bar was at 0.9 and gains 0.4 a craft, so it is full after a quarter of it
        expect(waits.progress).toBeCloseTo(0.25, 9);
        expect([waits.t, waits.finished, status(waits), waits["out:jelly"]]).toEqual([31, 0, "full_output", 0]);
        expect(taker.t).toBe(3000);
        expect([released.t, released.finished, released["out:jelly"], released["out:jellynut-seed"]]).toEqual([3008, 1, 4, 6]);
        expect(released.progress).toBeGreaterThan(0.25);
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

describe("the simulator follows both rules", () => {
    test.each(several)("$name: every product keeps ingredients out at its own output block", ({name, ingredient}) => {
        const info = infoOf(name);
        for (const trial of recording.trials[name]) {
            expect.soft(refusesIngredient(info, ingredient, trial.output!), JSON.stringify(trial.output)).toBe(!trial.dropped);
        }
    });

    test.each([
        ["kovarex-uranium-238-at-100", "uranium-238"],
        ["kovarex-uranium-238-at-99", "uranium-238"],
        ["kovarex-uranium-238-at-98", "uranium-238"],
        ["kovarex-uranium-235-at-60", "uranium-235"],
        ["kovarex-uranium-235-at-59", "uranium-235"],
        ["uranium-235-at-100", "uranium-235"],
        ["jellynut-seed-at-10", "jellynut-seed"],
    ])("%s: the craft without room starts, waits finished and comes out whole once there is room", (name, product) => {
        const info = recording.info.crafts.find(it => it.name === name)!, craft = CRAFTS.find(it => it.name === name)!;
        const rows = rowsOf(name), k = rows.findIndex(row => row.progress >= 1);
        const waits = rows[k], until = rows.findIndex(row => row.finished > waits.finished), released = rows[until];
        const outputs = (row: Record<string, number>) => Object.fromEntries(info.products.map(it => [it.name, row[`out:${it.name}`]]));
        // what the hands took until the craft came out: the column shows the hand as it is
        const hands = rows.slice(k, until + 1).map(row => row[`take:${product}`]);
        const taken = hands.slice(1).reduce((sum, count, i) => sum + Math.max(0, count - hands[i]), 0);

        const [waiting, later, after] = machineThrough(info, craft.inputs ?? {jellynut: craft.refill!.to}, craft.output!,
            [waits.t + 5, waits.t + 500], {[product]: taken});
        expect(waiting).toMatchObject({status: FULL_OUTPUT, started: waits.finished + 1, finished: waits.finished, progress: waits.progress, output: outputs(waits)});
        expect(later).toEqual(waiting);
        expect(after.finished).toBe(waits.finished + 1);
        expect(after.progress).toBeCloseTo(released.progress, 9);
        // uranium-238 comes by chance, so the simulator's amount in one craft is not the recorded one
        if (info.recipe !== "uranium-processing") expect(after.output).toEqual(outputs(released));
    });

    test("jellynut-bonus-seed-at-10: the bar pays with the first room, and the craft goes on", () => {
        const name = "jellynut-bonus-seed-at-10";
        const info = recording.info.crafts.find(it => it.name === name)!, craft = CRAFTS.find(it => it.name === name)!;
        const [, , , waits, taker, released] = rowsOf(name), hand = released["take:jellynut-seed"];
        const [waiting, later, after] = machineThrough(info, {jellynut: craft.refill!.to}, craft.output!, [waits.t + 5, taker.t], {"jellynut-seed": hand}, craft.bonus);
        expect(waiting).toMatchObject({status: FULL_OUTPUT, started: 1, finished: 0, output: {jelly: 0, "jellynut-seed": 10}});
        expect(waiting.progress).toBeCloseTo(waits.progress, 9);
        expect(later).toEqual(waiting);
        expect(after).toMatchObject({started: 1, finished: 1, output: {jelly: released["out:jelly"], "jellynut-seed": released["out:jellynut-seed"]}});
        expect(after.progress).toBeCloseTo(released.progress, 9);
    });

    test("crafts go on while the seeds have room for one more", () => {
        const info = recording.info.crafts.find(it => it.name === "jellynut-seed-at-9")!;
        const [ran] = machineThrough(info, {jellynut: 40}, {"jellynut-seed": 9}, [200], {});
        expect(ran.finished).toBeGreaterThan(5);
    });
});

describe("a machine with one product counts a craft without room when its product comes out", () => {
    // electric furnaces in a build of inserters, a sample for every tick, the bars to four decimals
    const built = JSON.parse(decompressed(path.join(__dirname,
        "../../builds/inserter-crafting-240-shared-signal-clock-recordings/generated-backed-up-one-copy.json.zst"))) as {
        config: {machines: {id: number; crafting_speed: number; productivity: number}[]};
        machines: {id: number; name: string; recipe: string; samples: {crafting_progress: number[]; bonus_progress: number[];
            products_finished: number[]; inputs: Record<string, number[]>; outputs: Record<string, number[]>}}[];
    };

    // [furnace, what comes out with the first room]
    test.each([
        [6, "the craft", 1],
        [2, "the full productivity bar and the craft", 2],
    ])("furnace %i: %s", (id, _, comes_out) => {
        const furnace = built.machines.find(it => it.id === id)!, {crafting_speed, productivity} = built.config.machines.find(it => it.id === id)!;
        const {crafting_progress: bar, bonus_progress: bonus, products_finished: finished, inputs, outputs} = furnace.samples;
        const ore = inputs["iron-ore"], plates = outputs["iron-plate"];
        // the craft under way after sample 62 finishes in the next tick, and waits until a hand of 16 leaves in tick 69
        for (let t = 63; t <= 68; t++) expect([bar[t], finished[t], plates[t]]).toEqual([1, finished[62], 100]);
        expect([finished[69] - finished[68], plates[69]]).toEqual([comes_out, 100 - 16 + comes_out]);

        const info: MachineInfo = {name: `furnace-${id}`, entity: furnace.name, recipe: furnace.recipe, crafting_speed, productivity_bonus: productivity / 100,
            energy_required: 3.2, ingredients: [], products: [{type: "item", name: "iron-plate", amount: 1}]};
        const [finish, waiting, later, after] = machineThrough(info, {"iron-ore": ore[62]}, {"iron-plate": plates[62]}, [1, 2, 6], {"iron-plate": 16}, bonus[62], bar[62]);
        const held = {progress: 1, finished: 0, output: {"iron-plate": 100}};
        // the simulator's status says so a tick after the game's
        expect(finish).toMatchObject(held);
        expect(waiting).toMatchObject({status: FULL_OUTPUT, ...held});
        expect(later).toEqual(waiting);
        expect(after).toMatchObject({finished: comes_out, output: {"iron-plate": plates[69]}});
        expect(after.progress).toBeCloseTo(bar[69], 3);
    });
});
