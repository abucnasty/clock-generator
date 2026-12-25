import {describe, expect, test} from "vitest";
import {BETTER_CELLS, LATE_CELLS, LAUNCH, type Quality} from "./cases";
import {at, between, countOf, loadRecording, type SiloRecording} from "./recording";

/**
 * The retained launches ordered before the next 50 rocket parts are made and those of better silos (rocket-silo.game.test.ts,
 * probe.lua), read offline. Row t is the state before the game's update of tick t, counted from the order. See README.md.
 */
const late = loadRecording("late-parts");
const better = loadRecording("better-silos");
const LEVEL: Record<Quality, number> = {normal: 0, uncommon: 1, rare: 2, epic: 3, legendary: 5};
const QUALITIES = Object.keys(LEVEL) as Quality[];

/** The silo's status changes from `from` on, in rows after `order` */
const steps = (recording: SiloRecording, cell: string, from: number, to: number, order = 0) => between(recording, cell, "silo_status", from, to)
    .map(([t, status]) => [t - order, recording.info.silo_status[String(status)]]);
/** The rows from `from` to `to` in which the hand holds more than in the row before */
const takes = (recording: SiloRecording, cell: string, inserter: string, from: number, to: number) => between(recording, cell, `${inserter}.hand`, from, to)
    .filter(([t, hand]) => hand !== "" && at(recording, cell, `${inserter}.hand`, t - 1) === "").map(([t]) => t);
const cellNames = (recording: SiloRecording) => recording.info.cells.map(cell => cell.name);

/**
 * The launch calculated from the game's data: launch_wait_time 120, engine_starting_speed 1 / 330, 32 frames of the
 * arms at 0.3 a tick, rising_speed 1 / 420, rocket_quick_relaunch_start_offset -0.625, and for each quality level +45% for
 * the engine, +20% for the arms and +15% for the rise. The 482 ticks from the arms' start to the next rocket are measured.
 */
function calculated(quality: Quality) {
    const level = LEVEL[quality], arms = 1 + 0.2 * level, rise = 1 + 0.15 * level;
    const retract = 121 + Math.ceil(330 / (1 + 0.45 * level)), flying = retract + Math.ceil(31 / 0.3 / arms);
    const made = retract + 482;
    // the arms start as late as they can to be done with the rise
    const advance = (distance: number) => Math.ceil(distance * 420 / rise - 32 / 0.3 / arms);
    const closing = Math.ceil(32 / 0.3 / arms);
    return {retract, flying, made, advance: made + 1 + advance(1.625), ready: made + 1 + advance(1.625) + closing,
        /** From the tick a rocket is created behind closed doors to the ready rocket */
        behind_doors: 1 + 181 + 256 + 31 + advance(1) + closing};
}

test.each([["late-parts", late, LATE_CELLS], ["better-silos", better, BETTER_CELLS]] as const)("%s: the setup held and every silo launched when it was told to", (_, recording, cells) => {
    expect(recording.info.checks).toEqual([]);
    expect(recording.info.orders.filter(order => !order.launched)).toEqual([]);
    expect(recording.info.cells.map(({name, quality}) => [name, quality])).toEqual(cells.map(({name, quality}) => [name, quality ?? "normal"]));
});

test("the four silos that stand in both runs give the same rows as in the launch's recording", () => {
    const launch = loadRecording("launch");
    for (const cell of ["full-one", "full-nine", "freed-chest", "crafting-loader"]) {
        const [before, now] = [launch.cells[cell], better.cells[cell]];
        expect(Object.keys(now).sort()).toEqual(Object.keys(before).sort());
        expect(Object.keys(now).filter(name => JSON.stringify(now[name]) !== JSON.stringify(before[name]))).toEqual([]);
    }
});

describe("better silos, the next 50 parts made", () => {
    const ROWS: Record<Quality, [retract: number, flying: number, made: number, advance: number, ready: number]> = {
        normal: [451, 555, 933, 1510, 1617], uncommon: [349, 436, 831, 1337, 1426], rare: [295, 369, 777, 1227, 1304],
        epic: [262, 327, 744, 1150, 1217], legendary: [223, 275, 705, 1043, 1097]};

    test.each(QUALITIES)("%s: every step comes at its tick, at both orders", quality => {
        const [retract, flying, made, advance, ready] = ROWS[quality];
        const expected = [[0, "launch_starting"], [1, "launch_started"], [121, "engine_starting"], [retract, "arms_retract"], [flying, "rocket_flying"],
            [made, "doors_opened"], [made + 1, "rocket_rising"], [advance, "arms_advance"], [ready, "rocket_ready"]];
        expect(steps(better, quality, 0, ready)).toEqual(expected);
        for (const order of [0, LAUNCH.second]) expect(steps(better, `${quality}-prodded`, order, order + ready, order)).toEqual(expected);
    });

    test.each(QUALITIES)("%s: the ticks calculated from the game's data are the recorded ones", quality => {
        const {retract, flying, made, advance, ready} = calculated(quality);
        expect([retract, flying, made, advance, ready]).toEqual(ROWS[quality]);
    });

    test.each(QUALITIES)("%s: new hands stop at the order and start when the next rocket is made", quality => {
        const made = ROWS[quality][2];
        for (const order of [0, LAUNCH.second]) {
            expect(takes(better, `${quality}-prodded`, "i1", order + 1, order + made + 1)).toEqual([order + made + 1]);
            expect(between(better, `${quality}-prodded`, "silo_can_insert", order, order + made)).toEqual([[order, false], [order + made, true]]);
        }
        // a hand that waits full drops in the order's tick, and both waiting inserters start with the craft of that tick
        expect(at(better, quality, "cargo", 1)).toBe("iron-plate=16");
        for (const inserter of ["i1", "i2"]) expect(takes(better, quality, inserter, 1, made + 1)).toEqual([made + 1]);
    });

    test("legendary, without ingredients: inserters that wait start only when the next rocket is ready", () => {
        for (const order of [0, LAUNCH.second]) for (const inserter of ["i1", "i2"]) {
            expect(takes(better, "legendary-no-ingredients", inserter, order + 1, order + 1098)).toEqual([order + 1098]);
        }
    });
});

describe("ingredients at a silo with both rockets made and empty slots", () => {
    test("inserters freed again in every tick take none before the launch and up to the tick the next rocket is made, 933", () => {
        for (const inserter of ["i1", "i2", "i3"]) expect(takes(better, "refused-prodded", inserter, -199, LAUNCH.end)).toEqual([934]);
    });

    test("inserters that wait stay in sleep until the next rocket is ready, 1,617", () => {
        for (const inserter of ["i1", "i2", "i3"]) expect(takes(better, "refused", inserter, -199, LAUNCH.end)).toEqual([1618]);
        // 16 of each go in, and the silo takes one of each for a craft in the same tick
        for (const slot of ["fuel", "processors", "structures"]) expect([at(better, "refused", slot, 1621), at(better, "refused", slot, 1622)]).toEqual([0, 15]);
        expect(at(better, "refused", "parts", 1802)).toBe(1);
    });
});

describe("launches ordered before the next 50 parts are made", () => {
    /** The rows in which the last part is counted, new hands are allowed again and the next rocket is ready */
    const CLOSING: [cell: string, last_part: number, opens: number, ready: number][] = [
        ["late-0", 9000, 1370, 9890], ["late-25", 4500, 1370, 5390], ["late-43", 1260, 1370, 2260], ["late-43-at-1118", 1119, 1370, 2260],
        ["late-legendary-0", 3600, 1142, 4310], ["late-legendary-37", 936, 1142, 1852]];
    const OPEN: typeof CLOSING = [
        ["late-44", 1080, 1085, 1769], ["late-43-at-1110", 1111, 1114, 1798], ["late-legendary-38", 864, 886, 1278]];
    const OPEN_IN_BETTER: typeof CLOSING = [["late-44-at-950", 951, 982, 1666], ["late-44-at-1000", 1001, 1034, 1718], ["late-44-at-1040", 1041, 1085, 1769]];
    const IN_TIME: typeof CLOSING = [["late-45", 900, 933, 1617], ["late-49", 180, 933, 1617]];
    const qualityOf = (cell: string): Quality => cell.includes("legendary") ? "legendary" : "normal";
    /** The next part's row: the count reaches 50, or falls to 0 in the row in which the 50 parts become a rocket */
    const lastPart = (recording: SiloRecording, cell: string) => between(recording, cell, "parts", 0, recording.last).find(([, parts]) => parts === 50 || parts === 0)![0];

    test.each(CLOSING)("%s: last part at %i, after the lights: the doors close, and the rocket starts behind them", (cell, last_part, opens, ready) => {
        const {made, behind_doors} = calculated(qualityOf(cell));
        expect(lastPart(late, cell)).toBe(last_part);
        const seen = steps(late, cell, made, ready);
        expect(seen.slice(0, 2)).toEqual([[made, "lights_blinking_close"], [made + 181, "doors_closing"]]);
        expect(seen[2][0]).toBe(made + 181 + 256);
        const created = Math.max(last_part, opens);
        expect(seen.slice(-6)).toEqual([[created + 1, "lights_blinking_open"], [created + 182, "doors_opening"], [created + 438, "doors_opened"], [created + 469, "rocket_rising"],
            [ready - (qualityOf(cell) === "normal" ? 107 : 54), "arms_advance"], [ready, "rocket_ready"]]);
        expect(ready).toBe(created + behind_doors);
    });

    test.each([...OPEN.map(row => [late, ...row] as const), ...OPEN_IN_BETTER.map(row => [better, ...row] as const)])("$1: last part at $2, while the lights blink: the doors stay open", (recording, cell, last_part, opens, ready) => {
        const {made, ready: in_time} = calculated(qualityOf(cell));
        expect(lastPart(recording, cell)).toBe(last_part);
        expect(steps(recording, cell, made, opens + 1)).toEqual([[made, "lights_blinking_close"], [opens, "doors_opened"], [opens + 1, "rocket_rising"]]);
        // the rest takes as long as with the parts made
        expect(ready - opens).toBe(in_time - made);
        expect(steps(recording, cell, ready, ready)).toEqual([[ready, "rocket_ready"]]);
    });

    test.each(IN_TIME)("%s: last part at %i, before the old rocket is gone: as with all parts made", (cell, last_part, opens, ready) => {
        expect(lastPart(late, cell)).toBe(last_part);
        expect(steps(late, cell, 555, ready)).toEqual([[555, "rocket_flying"], [opens, "doors_opened"], [934, "rocket_rising"], [1510, "arms_advance"], [ready, "rocket_ready"]]);
    });

    test("new hands start when the doors are closed, or when the next rocket is made if they stay open", () => {
        for (const [cell, , opens] of [...CLOSING, ...OPEN, ...IN_TIME]) {
            expect(between(late, cell, "silo_can_insert", 1, opens).at(-1), cell).toEqual([opens, true]);
            if (!cellNames(late).includes(`${cell}-prodded`)) continue;
            expect(takes(late, `${cell}-prodded`, "i1", 1, opens + 1), cell).toEqual([opens + 1]);
            for (const inserter of ["i1", "i2"]) expect(takes(late, cell, inserter, 1, opens + 1), cell).toEqual([opens + 1]);
        }
    });

    test("from then on nothing closes the cargo: a hand every 208 ticks goes in while the parts are made, the doors open and the rocket rises", () => {
        for (const cell of ["late-0-prodded", "late-25-prodded", "late-43-prodded", "late-legendary-0-prodded"]) {
            const rows = takes(late, cell, "i1", 1, late.last);
            expect(rows.slice(1).every((t, k) => t - rows[k] === 208), cell).toBe(true);
            expect(countOf(at(late, cell, "cargo", late.last), "iron-plate"), cell).toBe(16 * rows.filter(t => t + 204 <= late.last).length);
        }
    });
});
