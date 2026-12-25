type Items = Record<string, number>;

/** One recycler of probe.lua */
export interface Cell {
    name: string;
    /** What it recycles */
    item: string;
    quality?: string;
    modules?: {name: string; quality: string; count: number};
    input?: number;
    output?: Items;
    disabled?: boolean;
    feed?: {inserter: string};
    taker?: {item: string; inserter: string; from: number};
    target?: boolean;
    bare?: boolean;
    clear_at?: number;
}

export const TICKS = 3_000;
export const COLUMNS = 8;
/** The tick in which a blocked product's inserter is let go, or the full chest emptied */
export const RELEASED_AT = 2_000;
/** The tick in which the output of a trial is emptied, so that its inserter shows that it works */
export const TRIAL_CLEARED_AT = 200;

const SPEED = {name: "speed-module-3", quality: "legendary", count: 4};
/** Speed 3, and 7.5 at legendary quality: four crafts of 1/32 s in a tick */
const speed3 = {modules: SPEED}, speed7 = {modules: SPEED, quality: "legendary"};

/**
 * From how many of a product in the output the game asks for no more: the first count at which its full amount (one more
 * where the recipe gives a fraction, whatever the chance) goes over the stack. Written down before the first game run.
 */
export interface Prediction {item: string; product: string; full_amount: number; stack: number; stops_from: number}
const predicted = (item: string, product: string, full_amount: number, stack: number): Prediction =>
    ({item, product, full_amount, stack, stops_from: stack - full_amount + 1});
export const PREDICTIONS: Prediction[] = [
    predicted("processing-unit", "electronic-circuit", 5, 200), // 196
    predicted("processing-unit", "advanced-circuit", 1, 200), // 200
    predicted("low-density-structure", "copper-plate", 5, 100), // 96
    predicted("low-density-structure", "plastic-bar", 2, 100), // 99: 1 and 1 more at 25%
    predicted("low-density-structure", "steel-plate", 1, 100), // 100
    predicted("radar", "iron-plate", 3, 100), // 98: 2 and 1 more at 50%
    predicted("radar", "electronic-circuit", 2, 200), // 199
    predicted("electronic-circuit", "iron-plate", 1, 100),
    predicted("electronic-circuit", "copper-cable", 1, 200),
    predicted("iron-chest", "iron-plate", 2, 100), // 99
    predicted("iron-ore", "iron-ore", 1, 50),
];

/** Trials: a recycler that the script keeps from crafting, an inserter and one product in the output: one below the count that stops it, that count and a full stack */
export const TRIALS: Cell[] = PREDICTIONS.flatMap(({item, product, stack, stops_from}) =>
    [...new Set([stops_from - 1, stops_from, stack])].map((count): Cell => ({
        name: `trial-${item}-${product}-${count}`, item, output: {[product]: count}, disabled: true,
        feed: {inserter: "inserter"}, clear_at: TRIAL_CLEARED_AT,
    })));

/** A recycler that crafts from its stock, one product near its stack; that product's inserter starts at RELEASED_AT */
interface CraftCell extends Cell {
    /**
     * Written down before the first game run: the crafts it finishes before it stops, and what the blocked product then
     * counts. The next craft has started and waits finished (progress 1), so one more item has left the input. null: the
     * product comes by chance, so the number of crafts is luck.
     */
    predicted: {product: string; crafts: number | null; stops_with: number};
}
const craft = (item: string, product: string, count: number, crafts: number | null, stops_with: number, rest: Partial<Cell>): CraftCell => ({
    name: `craft-${item}-${product}-${count}`, item, input: 40, output: {[product]: count},
    taker: {item: product, inserter: "inserter", from: RELEASED_AT}, predicted: {product, crafts, stops_with}, ...rest,
});
export const CRAFTS: CraftCell[] = [
    craft("processing-unit", "electronic-circuit", 200, 0, 200, speed3),
    craft("processing-unit", "electronic-circuit", 196, 0, 196, speed3),
    craft("processing-unit", "electronic-circuit", 195, 1, 200, speed3),
    craft("processing-unit", "electronic-circuit", 188, 2, 198, speed3),
    craft("processing-unit", "electronic-circuit", 183, 3, 198, {...speed7, taker: {item: "electronic-circuit", inserter: "stack-inserter", from: RELEASED_AT}}),
    craft("processing-unit", "advanced-circuit", 200, 0, 200, speed3),
    craft("processing-unit", "advanced-circuit", 199, null, 200, speed3),
    craft("low-density-structure", "copper-plate", 96, 0, 96, speed3),
    craft("low-density-structure", "copper-plate", 88, 2, 98, speed3),
    craft("low-density-structure", "plastic-bar", 99, 0, 99, speed3),
    craft("low-density-structure", "steel-plate", 100, 0, 100, speed3),
    // four crafts in a tick
    craft("radar", "iron-plate", 98, 0, 98, speed7),
    craft("iron-chest", "iron-plate", 88, 6, 100, speed7),
    craft("iron-chest", "iron-plate", 91, 4, 99, speed7),
    craft("electronic-circuit", "iron-plate", 100, 0, 100, speed7),
    craft("electronic-circuit", "copper-cable", 200, 0, 200, speed7),
    craft("iron-ore", "iron-ore", 50, 0, 50, speed7),
    // an inserter brings the ingredient: it starts no hand while the recycler has no room
    craft("processing-unit", "electronic-circuit", 193, 1, 198, {...speed3, name: "craft-fed", input: 1, feed: {inserter: "inserter"}}),
    // the results go into a full chest, which the script empties
    {name: "craft-into-full-chest", item: "processing-unit", input: 60, output: {"electronic-circuit": 3}, ...speed3, target: true,
        clear_at: RELEASED_AT, predicted: {product: "electronic-circuit", crafts: 39, stops_with: 198}},
];

/**
 * Bare ground at the result spot, cleared once at RELEASED_AT. Seen in a first run and written down before this one: one item
 * of the first product goes to the ground, and one more after the ground is cleared. The first run had no item at the result
 * spot of any cell, so each craft cell lost one of its product there, and its counts were one off the predictions above
 */
export const BARE: Cell = {name: "bare-ground", item: "processing-unit", input: 40, output: {"electronic-circuit": 200, "advanced-circuit": 50},
    ...speed3, bare: true, clear_at: RELEASED_AT};

export const CELLS: Cell[] = [...TRIALS, BARE, ...CRAFTS.map(({predicted: _, ...cell}) => cell)];
