import {describe, expect, test} from "vitest";
import {BARE, CELLS, CRAFTS, PREDICTIONS, RELEASED_AT, TICKS, TRIAL_CLEARED_AT, TRIALS} from "./cases";
import {loadRecording, type CellInfo} from "./recording";
import {recyclerThrough, refusesItem} from "./simulation";

/** The recording of recycler-stop.game.test.ts, read offline: when a recycler with a nearly full output stops. See README.md. */
const recording = loadRecording();
const infoOf = (name: string) => recording.info.cells.find(it => it.name === name)!;

type Row = Record<string, number>;
/** The rows of a cell as objects by column */
const rowsOf = (name: string): Row[] => {
    const {columns} = infoOf(name);
    return recording.logs[name].map(row => Object.fromEntries(columns.map((column, k) => [column, row[k]])));
};
const status = (row: Row) => recording.info.status[String(row.status)];

/** The rule: the products of one more craft, each at its full amount, one more where the recipe gives a fraction, over the stack */
const stack_of = Object.fromEntries(PREDICTIONS.map(it => [it.product, it.stack]));
const noRoom = (info: CellInfo, row: Row) => info.products.some(it =>
    row[`out:${it.name}`] + it.amount + (it.extra_count_fraction ? 1 : 0) > (stack_of[it.name] ?? 100));

test("the game version, and a log of every cell", () => {
    expect(recording.info.version).toBe("2.1.24");
    expect(recording.info.cells.map(it => it.name)).toEqual(CELLS.map(it => it.name));
});

describe("an inserter brings a recycler nothing while its next results might not fit", () => {
    test.each(PREDICTIONS)("$item: from $stops_from $product of a stack of $stack", ({item, product, stops_from}) => {
        const trials = TRIALS.filter(it => it.item === item && product in it.output!);
        expect(trials.length).toBeGreaterThan(1);
        for (const {name, output} of trials) {
            const first = rowsOf(name).find(row => row.feed > 0)!;
            // with room the hand comes at once; without, only after the script emptied the output
            expect.soft(first.t > TRIAL_CLEARED_AT, name).toBe(output![product] >= stops_from);
        }
    });

    test("a crafting recycler with items left in its input is brought none", () => {
        const rows = rowsOf("craft-fed");
        rows.slice(1).forEach((row, k) => {
            if (row.feed > rows[k].feed) expect.soft(noRoom(infoOf("craft-fed"), rows[k]), `a new hand at tick ${row.t}`).toBe(false);
        });
    });
});

describe("a recycler starts a craft whose results might not fit, and holds it finished", () => {
    test.each(CRAFTS)("$name", ({name, input, predicted: {product, crafts, stops_with}}) => {
        const info = infoOf(name), rows = rowsOf(name);
        const released = rows.findIndex(row => row.t >= RELEASED_AT), stopped = rows[released - 1];
        // the predictions written before the run; a product that comes by chance ends the crafts by luck
        if (crafts !== null) expect(stopped.finished).toBe(crafts);
        expect(stopped[`out:${product}`]).toBe(stops_with);
        expect([stopped.progress, status(stopped)]).toEqual([1, "waiting_for_space_in_destination"]);
        // the held craft has taken its item
        if (name !== "craft-fed") expect(input! - stopped.in).toBe(stopped.finished + 1);
        // it waits exactly where one more craft might not fit, and nothing changes until there is room
        expect(noRoom(info, stopped)).toBe(true);
        // (the status alone also shows for a tick between two crafts, at progress 0)
        for (const row of rows) if (row.progress >= 1 && status(row) === "waiting_for_space_in_destination") expect.soft(noRoom(info, row), `tick ${row.t}`).toBe(true);
        expect(rows[released].t).toBeLessThanOrEqual(RELEASED_AT + 1);
        expect(rows.at(-1)!.finished).toBeGreaterThan(stopped.finished);
    });

    test("processing units stop with 198 of 200 circuits", () => {
        const stopped = rowsOf("craft-processing-unit-electronic-circuit-188").filter(row => row.t < RELEASED_AT).at(-1)!;
        expect([stopped.t, stopped.finished, stopped["out:electronic-circuit"]]).toEqual([39, 2, 198]);
    });

    test("a slower hand makes room for whole crafts only", () => {
        // 200 less a hand of 4 is 196, one too many for 5 more; the craft comes out with the second hand
        const rows = rowsOf("craft-processing-unit-electronic-circuit-200").filter(row => row.t > RELEASED_AT);
        expect(rows.slice(0, 3).map(row => [row.finished, row["out:electronic-circuit"]])).toEqual([[0, 196], [0, 196], [1, 197]]);
    });
});

test("a recycler that faces bare ground puts one item there, and one more when that is gone", () => {
    const on_ground = rowsOf(BARE.name).map(row => [row.t, row["out:electronic-circuit"], row["ground:electronic-circuit"], row["ground:advanced-circuit"]]);
    expect(on_ground[0]).toEqual([0, 200, 0, 0]);
    expect(on_ground[1]).toEqual([1, 199, 1, 0]);
    expect(on_ground.at(-1)).toEqual([RELEASED_AT + 1, 198, 1, 0]);
});

describe("the simulator stops in the same tick", () => {
    test.each(PREDICTIONS)("$item: its inserters bring nothing from $stops_from $product", ({item, product, stops_from}) => {
        for (const {name, output} of TRIALS.filter(it => it.item === item && product in it.output!)) {
            expect.soft(refusesItem(infoOf(name), output!), name).toBe(output![product] >= stops_from);
        }
    });

    /** The recorded cell and the simulator's recycler side by side, tick by tick from the first craft's, until `until` */
    const compare = (name: string, until: number) => {
        const {input, output, taker} = CRAFTS.find(it => it.name === name)!, info = infoOf(name), rows = rowsOf(name);
        const product = taker?.item ?? "electronic-circuit";
        // the first craft starts in the game's tick 2, the simulator's first
        const takes = new Map(rows.slice(1).flatMap((row, k) => row.taker > rows[k].taker ? [[row.t - 1, row.taker - rows[k].taker] as const] : []));
        const simulated = recyclerThrough(info, input!, output!, until - 1, {item: product, at: takes});
        const recorded = simulated.map((_, k) => rows.filter(row => row.t <= k + 2).at(-1)!);
        return {
            game: recorded.map((row, k) => [k + 2, row.finished, input! - row.in, row[`out:${product}`]]),
            simulator: simulated.map((it, k) => [k + 2, it.finished, it.started, it.output[product]]),
            // while a finished craft waits its bar is full and the machine has not counted it
            waiting: {
                game: recorded.flatMap((row, k) => row.progress === 1 ? [[k + 2, row.progress, row.finished]] : []),
                simulator: simulated.flatMap((it, k) => it.started > it.crafts && it.progress >= 1 ? [[k + 2, it.progress, it.crafts]] : []),
            },
        };
    };

    // one product that every craft gives in full stops the recycler, so luck plays no part in any tick of these
    const certain = ["processing-unit-electronic-circuit", "low-density-structure-copper-plate", "iron-chest-iron-plate"];
    test.each(CRAFTS.filter(it => certain.some(product => it.name.startsWith(`craft-${product}`))))("$name: every craft, in all 3,000 ticks", ({name}) => {
        const {game, simulator, waiting} = compare(name, TICKS);
        expect(simulator).toEqual(game);
        expect(waiting.game.length).toBeGreaterThan(1_000);
        expect(waiting.simulator).toEqual(waiting.game);
    });

    test.each(CRAFTS.filter(it => it.predicted.crafts === 0 || it.target))("$name: until the output is emptied", ({name}) => {
        const {game, simulator, waiting} = compare(name, RELEASED_AT - 1);
        expect(simulator).toEqual(game);
        expect(waiting.simulator).toEqual(waiting.game);
    });
});
