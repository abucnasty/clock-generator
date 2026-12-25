import type {CraftCase} from "./cases";

/**
 * When does a by-product's share of the productivity bonus come out, and which room is asked for it? Two rules, each with
 * what it predicts for these machines. Written down before the game run.
 *
 * - "bar": a craft gives the recipe's amounts and a full productivity bar gives them once more, by-products included. Each
 *   of the two asks for the room of the recipe's amount: 4 copper ore.
 * - "spread": a craft gives a by-product's amount with the bonus in it (4 copper ore at +50% are 6), fractions carried on,
 *   and a full bar gives the main product alone. Each of the two asks for the room of that larger amount.
 *
 * The chunk that a craft gives back in 1 of 10 takes no bonus: under both rules it comes with crafts only.
 */
export type Rule = "bar" | "spread";

/** Two productivity modules: a crusher of speed 0.7, so a craft of 5 s takes 428.6 ticks */
const PLUS_50 = {name: "productivity-module-3", quality: "legendary", count: 2};
const PLUS_20 = {name: "productivity-module-3", quality: "normal", count: 2};

const crusher = (name: string, asteroid: "metallic" | "carbonic" | "oxide", rest: Partial<CraftCase>): CraftCase => ({
    name, entity: "crusher", recipe: `advanced-${asteroid}-asteroid-crushing`, modules: PLUS_50,
    refill: {name: `${asteroid}-asteroid-chunk`, below: 1, to: 1}, ...rest,
});

/** An output the script empties in every tick, so that each row shows what one tick gave */
export interface EmptyCase extends CraftCase {
    main: string;
    by_product: string;
    /** How many of the by-product a craft and a full bar give under each rule; the spread one as an average */
    predicted: Record<Rule, {craft: number; bar: number}>;
}
const empty = (name: string, asteroid: "metallic" | "carbonic" | "oxide", main: string, by_product: string, bonus: number,
    predicted: EmptyCase["predicted"], rest: Partial<CraftCase> = {}): EmptyCase => ({
    ...crusher(name, asteroid, {bonus, ticks: 5_000, removes: [main, by_product, `${asteroid}-asteroid-chunk`], ...rest}), main, by_product, predicted,
});

/** The bars fill in the middle of a craft, apart from the case that says otherwise, and each machine fills 5 or more */
export const EMPTY_CASES: EmptyCase[] = [
    // the bars fill after 1.5, 3.5, 5.5, 7.5, 9.5 and 11.5 crafts
    empty("metallic-plus-50", "metallic", "iron-ore", "copper-ore", 0.25, {bar: {craft: 4, bar: 4}, spread: {craft: 6, bar: 0}}),
    // after 2, 4, 6, 8 and 10 crafts, in the tick in which the craft ends or the one beside it
    empty("metallic-plus-50-together", "metallic", "iron-ore", "copper-ore", 0, {bar: {craft: 4, bar: 4}, spread: {craft: 6, bar: 0}}),
    // after 2.5, 7.5, 12.5, 17.5 and 22.5 crafts; spread, the crafts give 4, 5, 5, 5 and 5 in turn
    empty("metallic-plus-20", "metallic", "iron-ore", "copper-ore", 0.5, {bar: {craft: 4, bar: 4}, spread: {craft: 4.8, bar: 0}}, {modules: PLUS_20, ticks: 10_500}),
    empty("carbonic-plus-50", "carbonic", "carbon", "sulfur", 0.25, {bar: {craft: 2, bar: 2}, spread: {craft: 3, bar: 0}}),
    empty("oxide-plus-50", "oxide", "ice", "calcite", 0.25, {bar: {craft: 2, bar: 2}, spread: {craft: 3, bar: 0}}),
];

/**
 * A number of copper ore in the output at the start, of 50; the iron ore and the chunk always have room. What the copper ore
 * is after each payout of the first craft, null where the payout waits for room, and with it all that comes after it. A
 * copper ore taker is let go at tick 1000: whatever waits then goes on.
 */
export interface RoomCase extends CraftCase {
    copper: number;
    /** When the bar is full: in the middle of the first craft, at its end, or a craft later (then `bar` is left out) */
    full: "half" | "end" | "later";
    predicted: Record<Rule, {bar?: number | null; craft: number | null}>;
}
const START = {half: 0.75, end: 0.5, later: 0};
export const TAKEN_FROM = 1_000;
const room = (full: RoomCase["full"], copper: number, bar: (number | null)[], spread: (number | null)[]): RoomCase => {
    const payouts = (it: (number | null)[]) => full === "later" ? {craft: it[0]} : {bar: it[0], craft: it[1]};
    return {
        ...crusher(`copper-at-${copper}-bar-${full}`, "metallic", {output: {"copper-ore": copper}, bonus: START[full], ticks: 2_000,
            removes: ["iron-ore", "metallic-asteroid-chunk"], takers: [{item: "copper-ore", inserter: "inserter", from: TAKEN_FROM}]}),
        copper, full, predicted: {bar: payouts(bar), spread: payouts(spread)},
    };
};

export const ROOM_CASES: RoomCase[] = [
    // the copper ore after [the bar, the craft]: under "bar", then under "spread"
    room("half", 41, [45, 49], [41, 47]),
    room("half", 42, [46, 50], [42, 48]),
    room("half", 43, [47, null], [43, 49]),
    room("half", 44, [48, null], [44, 50]),
    room("half", 45, [49, null], [null, null]),
    room("half", 46, [50, null], [null, null]),
    room("half", 47, [null, null], [null, null]),
    // the bar pays before the craft
    room("end", 42, [46, 50], [42, 48]),
    room("end", 43, [47, null], [43, 49]),
    room("end", 46, [50, null], [null, null]),
    room("end", 47, [null, null], [null, null]),
    // [the craft]
    room("later", 44, [48], [50]),
    room("later", 45, [49], [null]),
    room("later", 46, [50], [null]),
    room("later", 47, [null], [null]),
];

export const BONUS_CRAFTS: CraftCase[] = [...EMPTY_CASES, ...ROOM_CASES];
export const BONUS_TICKS = 10_500;
