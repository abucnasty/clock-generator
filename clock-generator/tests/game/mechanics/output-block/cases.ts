import {LIMIT_RUNS} from "../insertion-limit/cases";

type Items = Record<string, number>;
interface Modules {name: string; quality: string; count: number}
interface MachineCase {
    name: string;
    entity: "assembling-machine-3" | "biochamber" | "centrifuge" | "crusher";
    recipe: string;
    modules?: Modules;
}

/** One machine of probe.lua that the script keeps from crafting: an inserter is offered an ingredient while the output holds something */
export interface TrialCase extends MachineCase {
    ingredient: string;
    /** The trials of the committed insertion limit case, for the control only */
    hands?: number[];
    stocks?: number[];
    bumps?: number[];
    /** The products in the output, a trial each */
    outputs?: Items[];
}

/** One machine of probe.lua that crafts, logged in every tick in which something changed */
export interface CraftCase extends MachineCase {
    /** What the script puts in at the start */
    inputs?: Items;
    output?: Items;
    /** An ingredient the script tops up, so that no inserter decides when it comes */
    refill?: {name: string; below: number; to: number};
    feeds?: {item: string; inserter: "inserter" | "stack-inserter"}[];
    /** Inserters out of the machine, each for one product, still until tick `from` */
    takers?: {item: string; inserter: "inserter" | "stack-inserter"; from?: number}[];
}

/**
 * From how many of a product the machine takes no more ingredients, while the other products are at 0. Written down before
 * the first game run. `game`: the product's amount in the recipe times the overload multiplier, for every product, which
 * is what a reading of the game says. `simulator`: the same for the main product, the full stack for any other. null: never,
 * because the block is more than a stack.
 */
export interface Prediction {trial: string; product: string; game: number | null; simulator: number | null}

const FAST: Modules = {name: "speed-module-3", quality: "legendary", count: 2};
const range = (from: number, to: number) => Array.from({length: to - from + 1}, (_, k) => from + k);
const sweep = (product: string, counts: number[]): Items[] => counts.map(count => ({[product]: count}));

/** The committed insertion limit case this run repeats, as the check that this probe and this game give the old result */
export const CONTROL = "am3-gear-inserter";
const control = LIMIT_RUNS.find(run => run.name === "hand-large")!.scenarios.find(it => it.name === CONTROL)!;

export const TRIALS: TrialCase[] = [
    {name: CONTROL, entity: "assembling-machine-3", recipe: control.recipe!, ingredient: control.ingredient,
        hands: control.hands, stocks: control.stocks, bumps: control.bumps},
    {name: "uranium", entity: "centrifuge", recipe: "uranium-processing", ingredient: "uranium-ore",
        outputs: [{}, ...sweep("uranium-235", [1, 2, 3, 50, 99, 100]), ...sweep("uranium-238", [1, 2, 3, 50, 99, 100]), {"uranium-235": 1, "uranium-238": 1}]},
    {name: "kovarex", entity: "centrifuge", recipe: "kovarex-enrichment-process", ingredient: "uranium-238",
        outputs: [{}, ...sweep("uranium-238", [1, 2, 3, 4, 5, 50, 98, 99, 100]), ...sweep("uranium-235", [41, 80, 81, 82, 83, 100]), {"uranium-235": 81, "uranium-238": 3}]},
    {name: "jellynut", entity: "assembling-machine-3", recipe: "jellynut-processing", ingredient: "jellynut",
        outputs: [{}, ...sweep("jellynut-seed", range(1, 10)), ...sweep("jelly", [10, 11, 12, 13, 99, 100])]},
    {name: "jellynut-fast", entity: "biochamber", recipe: "jellynut-processing", ingredient: "jellynut", modules: {...FAST, count: 4},
        outputs: [{}, ...sweep("jellynut-seed", [1, 5, 9, 10]), ...sweep("jelly", [58, 59, 60, 61])]},
    {name: "crushing", entity: "crusher", recipe: "advanced-metallic-asteroid-crushing", ingredient: "metallic-asteroid-chunk",
        outputs: [{}, ...sweep("copper-ore", [4, 7, 8, 9, 46, 47, 50]), ...sweep("iron-ore", [19, 20, 21, 50]), ...sweep("metallic-asteroid-chunk", [1])]},
];

export const PREDICTIONS: Prediction[] = [
    {trial: "uranium", product: "uranium-238", game: 2, simulator: 2},
    {trial: "uranium", product: "uranium-235", game: 2, simulator: 100},
    {trial: "kovarex", product: "uranium-235", game: 82, simulator: 82},
    {trial: "kovarex", product: "uranium-238", game: 4, simulator: 100},
    {trial: "jellynut", product: "jelly", game: 12, simulator: 12},
    {trial: "jellynut", product: "jellynut-seed", game: 3, simulator: 10},
    {trial: "jellynut-fast", product: "jelly", game: 60, simulator: 60},
    {trial: "jellynut-fast", product: "jellynut-seed", game: null, simulator: 10},
    {trial: "crushing", product: "iron-ore", game: 20, simulator: 20},
    {trial: "crushing", product: "copper-ore", game: 8, simulator: 50},
    {trial: "crushing", product: "metallic-asteroid-chunk", game: null, simulator: 1},
];

const KOVAREX_FEEDS: CraftCase["feeds"] = [{item: "uranium-235", inserter: "stack-inserter"}, {item: "uranium-238", inserter: "inserter"}];
const kovarex = (name: string, rest: Partial<CraftCase>): CraftCase =>
    ({name, entity: "centrifuge", recipe: "kovarex-enrichment-process", modules: FAST, ...rest});
/** Two crafts' ingredients and one product that leaves no room, or just enough, for a craft's; its taker starts at tick 3500 */
const kovarexFull = (item: string, count: number): CraftCase => kovarex(`kovarex-${item}-at-${count}`, {
    inputs: {"uranium-235": 80, "uranium-238": 10}, output: {[item]: count}, takers: [{item, inserter: "inserter", from: 3500}],
});
const uranium = (name: string, rest: Partial<CraftCase>): CraftCase =>
    ({name, entity: "centrifuge", recipe: "uranium-processing", modules: FAST, ...rest});
/** Jelly always leaves, the script brings the jellynut; the seed's taker starts at tick 3000 */
const jellynut = (name: string, seeds: number): CraftCase => ({
    name, entity: "assembling-machine-3", recipe: "jellynut-processing", modules: {name: "speed-module-3", quality: "normal", count: 4},
    output: {"jellynut-seed": seeds}, refill: {name: "jellynut", below: 10, to: 40},
    takers: [{item: "jelly", inserter: "stack-inserter"}, {item: "jellynut-seed", inserter: "inserter", from: 3000}],
});

export const CRAFTS: CraftCase[] = [
    // one product stays in the machine, the ingredients come by inserter
    kovarex("kovarex-238-stays", {feeds: KOVAREX_FEEDS, takers: [{item: "uranium-235", inserter: "stack-inserter"}]}),
    kovarex("kovarex-235-stays", {feeds: KOVAREX_FEEDS, takers: [{item: "uranium-238", inserter: "inserter"}]}),
    kovarex("kovarex-both-leave", {feeds: KOVAREX_FEEDS, takers: [{item: "uranium-235", inserter: "stack-inserter"}, {item: "uranium-238", inserter: "inserter"}]}),
    uranium("uranium-235-stays-from-2", {output: {"uranium-235": 2}, feeds: [{item: "uranium-ore", inserter: "inserter"}], takers: [{item: "uranium-238", inserter: "inserter"}]}),
    uranium("uranium-238-stays", {feeds: [{item: "uranium-ore", inserter: "inserter"}], takers: [{item: "uranium-235", inserter: "inserter"}]}),
    {name: "crushing-copper-stays", entity: "crusher", recipe: "advanced-metallic-asteroid-crushing", modules: FAST,
        feeds: [{item: "metallic-asteroid-chunk", inserter: "inserter"}],
        takers: [{item: "iron-ore", inserter: "inserter"}, {item: "metallic-asteroid-chunk", inserter: "inserter"}]},
    // a craft whose product has no room, or just enough
    kovarexFull("uranium-238", 100), kovarexFull("uranium-238", 99), kovarexFull("uranium-238", 98),
    kovarexFull("uranium-235", 60), kovarexFull("uranium-235", 59),
    uranium("uranium-235-at-100", {inputs: {"uranium-ore": 40}, output: {"uranium-235": 100},
        takers: [{item: "uranium-238", inserter: "inserter"}, {item: "uranium-235", inserter: "inserter", from: 3000}]}),
    jellynut("jellynut-seed-at-10", 10), jellynut("jellynut-seed-at-9", 9), jellynut("jellynut-seed-at-9-again", 9),
];

export const CRAFT_TICKS = 12_000;
