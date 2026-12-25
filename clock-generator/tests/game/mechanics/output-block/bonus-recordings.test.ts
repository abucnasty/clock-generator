import {describe, expect, test} from "vitest";
import {loadRecording as loadLimitRecording} from "../insertion-limit/recording";
import {EMPTY_CASES, ROOM_CASES, TAKEN_FROM, type Rule} from "./bonus-cases";
import {payoutsOf, rowsOf} from "./bonus-reading";
import {CONTROL} from "./cases";
import {BONUS_RECORDING, loadRecording} from "./recording";
import {FULL_OUTPUT, machineRows} from "./simulation";

/**
 * The recording of "productivity bonus of a by-product" (output-block.game.test.ts), read offline: when a by-product's share
 * of the bonus comes out, and which room is asked for it. The predictions are those of bonus-cases.ts. See README.md.
 */
const recording = loadRecording(BONUS_RECORDING);

test("the game version, and the committed insertion limit case with the same result in this run", () => {
    expect(recording.info.version).toBe("2.1.24");
    expect(recording.finished).toBe(true);
    expect(recording.trials[CONTROL]).toEqual(loadLimitRecording("hand-large").trials[CONTROL]);
});

describe("a full bar gives the by-product's amount in the recipe, and a craft gives no more than that", () => {
    test.each(EMPTY_CASES)("$name", ({name, main, by_product, predicted, refill}) => {
        const amount = (item: string) => recording.info.crafts.find(it => it.name === name)!.products.find(it => it.name === item)!.amount;
        const chunk = refill!.name, payouts = payoutsOf(rowsOf(recording, name), [main, by_product, chunk], [main, by_product, chunk]);
        const bars = payouts.filter(it => it.by !== "craft");
        expect(bars.length).toBeGreaterThanOrEqual(5);
        for (const {t, by, gained} of payouts) {
            const crafts = by === "bar" ? 0 : 1, full = by === "craft" ? 0 : 1;
            expect.soft(gained[main], `${main}, tick ${t}`).toBe((crafts + full) * amount(main));
            expect.soft(gained[by_product], `${by_product}, tick ${t}`).toBe(crafts * predicted.bar.craft + full * predicted.bar.bar);
            // the chunk takes no bonus
            if (by === "bar") expect.soft(gained[chunk], `${chunk}, tick ${t}`).toBeUndefined();
        }
        // the bonus spread over the crafts gives another number in the first craft or the first bar
        const first = payouts.find(it => it.by === "bar") ?? bars[0];
        expect(first.gained[by_product]).not.toBe((first.by === "both" ? Math.floor(predicted.spread.craft) : 0) + predicted.spread.bar);
    });
});

describe("the bar and the craft each ask for the room of the recipe's amount", () => {
    /** The copper ore after the bar and after the first craft, null for the one that waited until the taker was let go */
    function read(name: string, full: string) {
        const rows = rowsOf(recording, name);
        const payouts = payoutsOf(rows, ["iron-ore", "copper-ore"], ["iron-ore"]).filter(it => it.t < TAKEN_FROM);
        const bar = payouts.find(it => it.by !== "craft"), craft = payouts.find(it => it.by !== "bar");
        const after = (it: typeof bar) => it ? rows.find(row => row.t === it.t)!["out:copper-ore"] : null;
        // paid in one tick, the bar came first: its copper ore is what the craft added to
        const together = bar && bar === craft;
        return full === "later" ? {craft: after(craft)} : {bar: together ? after(bar)! - 4 : after(bar), craft: after(craft)};
    }

    test.each(ROOM_CASES)("$name", ({name, full, predicted}) => {
        const seen = read(name, full);
        expect(seen).toEqual(predicted.bar);
        const waits = Object.values(seen).includes(null);
        const status = (t: number) => recording.info.status[String(rowsOf(recording, name).find(row => row.t === t)!.status)];
        if (waits) expect(status(TAKEN_FROM - 1)).toBe("full_output");
    });

    test("the bonus spread over the crafts predicts something else wherever a payout has room", () => {
        const same = (rule: Rule) => ROOM_CASES.filter(it => JSON.stringify(read(it.name, it.full)) === JSON.stringify(it.predicted[rule])).map(it => it.name);
        expect(same("bar")).toHaveLength(ROOM_CASES.length);
        expect(same("spread")).toEqual(["copper-at-47-bar-half", "copper-at-47-bar-end", "copper-at-47-bar-later"]);
    });
});

describe("the simulator gives a by-product's bonus with the bar and asks for the same room", () => {
    const infoOf = (name: string) => recording.info.crafts.find(it => it.name === name)!;
    /** The ticks of the payouts from the first on, with what each gave of the products; `finished` counts crafts and bars */
    const payouts = (rows: {t: number; finished: number; output: Record<string, number>}[], products: string[]) => {
        const all = rows.filter((row, k) => k > 0 && row.finished > rows[k - 1].finished);
        return all.map(row => [row.t - all[0].t, ...products.map(name => row.output[name])]);
    };
    const recorded = (name: string) => rowsOf(recording, name).map(row => ({t: row.t, finished: row.finished, status: row.status,
        progress: row.progress, output: Object.fromEntries(infoOf(name).products.map(it => [it.name, row[`out:${it.name}`]]))}));

    test.each(EMPTY_CASES)("$name: the same products in the same ticks", ({name, main, by_product, bonus, ticks, removes}) => {
        const game = payouts(recorded(name), [main, by_product]);
        const simulated = payouts(machineRows(infoOf(name), ticks!, {bonus}, removes!), [main, by_product]);
        expect(simulated).toEqual(game);
    });

    test.each(ROOM_CASES)("$name: the same copper ore, and the same wait", ({name, output, bonus, removes}) => {
        const until = TAKEN_FROM - 5, last = <T>(rows: T[]) => rows[until];
        const simulated = machineRows(infoOf(name), TAKEN_FROM, {output, bonus}, removes!), game = recorded(name);
        expect(payouts(simulated, ["copper-ore"])).toEqual(payouts(game.slice(0, TAKEN_FROM), ["copper-ore"]));
        expect(last(simulated).status === FULL_OUTPUT).toBe(recording.info.status[String(last(game).status)] === "full_output");
        // the simulator holds a finished craft beside its progress, the game keeps the progress at 1
        expect(last(simulated).progress).toBeCloseTo(last(game).progress % 1, 1);
    });
});
