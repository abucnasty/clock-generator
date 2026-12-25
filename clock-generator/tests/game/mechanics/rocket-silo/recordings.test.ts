import {describe, expect, test} from "vitest";
import {CELLS, FREED, LAUNCH} from "./cases";
import {at, between, changesOf, countOf, loadRecording} from "./recording";

/**
 * The retained launch of rocket silos (rocket-silo.game.test.ts, probe.lua), read offline: what the cargo, the hands and a
 * mining drill do from the order to the next ready rocket. Row t is the state before the game's update of tick t, so what
 * that update does is first seen in row t + 1. See README.md.
 */
const recording = loadRecording("launch");
const ORDERS = [0, LAUNCH.second];
/** The steps of a launch, in ticks after the order */
const STEPS: [number, string][] = [[0, "launch_starting"], [1, "launch_started"], [121, "engine_starting"], [451, "arms_retract"],
    [555, "rocket_flying"], [933, "doors_opened"], [934, "rocket_rising"], [1510, "arms_advance"], [1617, "rocket_ready"]];
/** The next rocket is made from the finished parts: from here on inserters take new hands for the cargo */
const OPENS = 933;
const READY = 1617;

const cellOf = (name: string) => CELLS.find(cell => cell.name === name)!;
const handsIn = (name: string) => cellOf(name).inserters!.map((_, k) => `i${k + 1}`);
const count = (hand: unknown) => Number(String(hand).split("=")[1] ?? 0);
/** The rows from `from` to `to` in which the hand holds more than in the row before */
const takes = (cell: string, inserter: string, from: number, to: number) => between(recording, cell, `${inserter}.hand`, from, to)
    .filter(([t, hand]) => count(hand) > count(at(recording, cell, `${inserter}.hand`, t - 1))).map(([t]) => t);
/** The rows from `from` to `to` in which the hand holds less than in the row before */
const drops = (cell: string, inserter: string, from: number, to: number) => between(recording, cell, `${inserter}.hand`, from, to)
    .filter(([t, hand]) => count(hand) < count(at(recording, cell, `${inserter}.hand`, t - 1))).map(([t]) => t);
const cargo = (cell: string, t: number) => at(recording, cell, "cargo", t);

test("the setup held and every silo launched when it was told to", () => {
    expect(recording.info.checks).toEqual([]);
    expect(recording.info.orders.filter(order => !order.launched)).toEqual([]);
    expect(recording.info.cells.map(cell => cell.name)).toEqual(CELLS.map(cell => cell.name));
    expect(recording.info.cells.every(cell => cell.crafting_speed === 1 && cell.quality === "normal")).toBe(true);
});

test.each(CELLS)("$name: every step of the launch comes at its tick", cell => {
    for (const order of cell.second === false ? [0] : ORDERS) {
        const steps = between(recording, cell.name, "silo_status", order, order + READY).map(([t, status]) => [t - order, recording.info.silo_status[String(status)]]);
        expect(steps).toEqual(STEPS);
    }
});

describe("the old cargo", () => {
    test.each(CELLS.filter(cell => cell.second !== false))("$name: is in the rocket's pod in the order itself, and the silo's cargo is empty", cell => {
        for (const order of ORDERS) {
            const before = cell.set_cargo?.some(change => change.t === order - 1) ? "iron-ore=50" : cargo(cell.name, order - 1);
            const pod = at(recording, cell.name, "pod_cargo", order);
            expect(cargo(cell.name, order)).toBe("");
            if (cell.name === "drill-dropping" && order === 0) expect(pod).toBe(before);
            // the update of the tick before the order may still bring a hand or an ore in or take a hand out
            else for (const item of ["iron-plate", "copper-plate", "iron-ore"]) expect(Math.abs(countOf(pod, item) - countOf(before, item))).toBeLessThanOrEqual(64);
        }
    });

    test("the pod keeps what it got: nothing that comes later goes with this rocket, and an empty taker beside it gets nothing", () => {
        for (const cell of CELLS) expect(between(recording, cell.name, "pod_cargo", 1, OPENS - 1), cell.name).toEqual([]);
        expect(at(recording, "take-only", "pod_cargo", 0)).toBe("iron-plate=872");
        expect(takes("take-only", "i1", 0, LAUNCH.second - 101)).toEqual([]);
    });
});

describe("what is in a hand or a drill goes into the next rocket's cargo during the whole launch", () => {
    test("one waiting hand and nine drop in the order's tick, all 16 plates of each", () => {
        expect(drops("full-one", "i1", 0, OPENS)).toEqual([1]);
        for (const inserter of handsIn("full-nine")) expect(drops("full-nine", inserter, 0, OPENS)).toEqual([1]);
        expect(between(recording, "full-nine", "cargo", 0, OPENS)).toEqual([[0, ""], [1, "iron-plate=144"]]);
    });

    test("hands on their way drop when they arrive", () => {
        expect(handsIn("half-loading").map(inserter => drops("half-loading", inserter, 0, OPENS))).toEqual([[], [], [], [0], [1], [2], [3], [4], []]);
        expect(cargo("half-loading", OPENS)).toBe("iron-plate=64");
    });

    test("so do hands freed at the order and at 60, 300 and 700 ticks, four ticks later", () => {
        const drop_rows = handsIn("partly-loaded").map(inserter => drops("partly-loaded", inserter, -9, OPENS));
        expect(drop_rows).toEqual([[-4, 4], [0], [4], [64], [304], [704]]);
        expect(at(recording, "partly-loaded", "pod_cargo", 0)).toBe("copper-plate=32,iron-plate=300");
        expect(cargo("partly-loaded", OPENS)).toBe("copper-plate=80");
    });

    test.each(["drill-waiting", "drill-dropping"])("%s: the drill drops through the launch until the cargo is full by weight", name => {
        for (const order of ORDERS) {
            expect(cargo(name, order + 1)).toBe("iron-ore=1");
            expect(cargo(name, order + OPENS)).toBe("iron-ore=397");
            // no gap between two drops longer than the four ticks of its bar
            const rows = between(recording, name, "cargo", order + 1, order + 1170).map(([t]) => t);
            expect(Math.max(...rows.slice(1).map((t, k) => t - rows[k]))).toBe(4);
        }
        expect(cargo(name, 1200)).toBe("iron-ore=500");
        expect(recording.info.status[String(at(recording, name, "drill.status", 1200))]).toBe("waiting_for_space_in_destination");
        expect(recording.info.status[String(at(recording, name, "drill.status", 1801))]).toBe("working");
    });
});

describe("new hands for the cargo", () => {
    const loading = CELLS.filter(cell => cell.inserters?.some(({source}) => source !== "silo") && !cell.name.startsWith("ingredient"));

    test.each(loading)("$name: none is taken from the order to the tick the next rocket is made", cell => {
        for (const order of cell.second === false ? [0] : ORDERS) cell.inserters!.forEach(({source}, k) => {
            if (source !== "silo") expect(takes(cell.name, `i${k + 1}`, order + 1, order + OPENS), `i${k + 1}`).toEqual([]);
        });
    });

    test("a hand half filled from the belt stops where it is, and is filled after the launch", () => {
        expect(between(recording, "belt-loading", "i3.hand", -2, 1630)).toEqual([[-1, "iron-plate=4"], [0, "iron-plate=8"],
            [1618, "iron-plate=12"], [1619, "iron-plate=16"], [1623, ""], [1627, "iron-plate=4"], [1628, "iron-plate=8"], [1629, "iron-plate=12"], [1630, "iron-plate=16"]]);
    });

    test("the silo's can_insert says the same: no from the order on, yes from 933", () => {
        for (const order of ORDERS) expect(between(recording, "empty", "silo_can_insert", order, order + READY)).toEqual([[order, false], [order + OPENS, true]]);
    });

    test("an inserter freed at 800 takes none; freed at 940 or 1,300 it takes one in that tick, from a chest and from a belt", () => {
        const [early, after, rising] = FREED;
        for (const cell of ["freed-chest", "freed-belt"]) {
            expect(takes(cell, "i1", early, OPENS)).toEqual([]);
            expect(takes(cell, "i2", 0, after + 1)).toEqual([after + 1]);
            expect(takes(cell, "i3", 0, rising + 1)).toEqual([rising + 1]);
        }
    });

    test("one that waits needs something to wake it: at a silo that crafts, the craft that starts at 933", () => {
        expect(at(recording, "crafting-loader", "fuel", OPENS - 1)).toBe(Number(at(recording, "crafting-loader", "fuel", OPENS)) + 1);
        expect(takes("crafting-loader", "i1", 0, OPENS + 9)).toEqual([OPENS + 1, OPENS + 9]);
    });

    test("at a silo without ingredients, only the next ready rocket at 1,617", () => {
        for (const name of ["full-one", "full-nine", "full-empty-hand", "half-loading", "partly-loaded"]) {
            for (const inserter of handsIn(name)) for (const order of ORDERS) expect(takes(name, inserter, order + 1, order + READY + 1)).toEqual([order + READY + 1]);
        }
        for (const name of ["belt-empty-hand", "belt-full"]) for (const inserter of handsIn(name)) expect(takes(name, inserter, 1, READY + 1)).toEqual([READY + 1]);
    });
});

test("an inserter takes the next rocket's cargo out in any tick there is some", () => {
    // the loader's hand of the order's tick, taken by an inserter on its way back and by one freed at 500
    expect(cargo("take-out", 2)).toBe("iron-plate=16");
    expect(takes("take-out", "i2", 0, OPENS)).toEqual([5]);
    expect(cargo("take-late", 500)).toBe("iron-plate=16");
    expect(takes("take-late", "i2", 0, OPENS)).toEqual([501]);
    expect(cargo("take-late", 501)).toBe("");
});

describe("ingredients", () => {
    test("a hand goes in at any time of the launch while the slot has room", () => {
        const rows = {i1: ["fuel", 104, 1], i2: ["processors", 504, 1], i3: ["structures", 1004, 0]} as const;
        for (const [inserter, [slot, row, before]] of Object.entries(rows)) {
            expect(drops("ingredient-room", inserter, 0, READY)).toEqual([row]);
            expect([at(recording, "ingredient-room", slot, row - 1), at(recording, "ingredient-room", slot, row)]).toEqual([before, before + 16]);
        }
    });

    test("at full slots a hand waits for the crafts, one item a craft and the first a tick after 933", () => {
        for (const inserter of handsIn("ingredient-full")) {
            const rows = drops("ingredient-full", inserter, 0, LAUNCH.end);
            expect(rows[0]).toBe(OPENS + 1);
            expect(rows.slice(1).every((t, k) => t - rows[k] === 180)).toBe(true);
        }
        expect(changesOf(recording, "ingredient-full", "parts").slice(0, 3)).toEqual([[LAUNCH.log_from, 50], [OPENS, 0], [OPENS + 180, 1]]);
    });
});
