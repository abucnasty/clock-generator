/**
 * Launches of rocket silos with inserters and a mining drill at them, one silo a cell, every cell of a list in one game run
 * (probe.lua). Every cell stands with its rocket ready when the script orders the launch, and with the next 50 rocket parts
 * made unless it says otherwise. Times are ticks after the order.
 */
export interface SiloInserter {
    /** Tiles east of the silo's middle, on its north edge: -4 to 4 */
    x: number;
    /** What it loads and from where, or "silo" for one that takes cargo out into a chest */
    source: {chest: string} | "belt" | "silo";
    /** A hand put in by script while the cell is prepared */
    hand?: [item: string, count: number];
    /** Held still by script until this tick; without it the inserter is free from the start */
    release?: number;
    /** Held and freed again by script in every tick from this one on, so that it is never in sleep, and held still for `hold` ticks with each hand it takes: it takes one as soon as it may */
    prodded?: {from: number; hold: number};
}

export type Quality = "normal" | "uncommon" | "rare" | "epic" | "legendary";

export interface SiloCell {
    name: string;
    /** The silo's quality; normal without it */
    quality?: Quality;
    /** The parts made of the next rocket at the order, in place of 50; the silo starts a craft in the tick before */
    parts?: number;
    /** How far that craft is at the order, 0 to 1 */
    progress?: number;
    /** The cargo put in while the cell is prepared */
    cargo?: [item: string, count: number][];
    /** Each ingredient slot's items: a count, or "full" for as many as a script can put in */
    ingredients?: number | "full";
    inserters?: SiloInserter[];
    /** A turbo belt that ends at the last inserter, given stacks of 4 iron plates from this tick on: both lanes, or the one beside the inserters */
    belt?: {from: number; near_lane_only?: true};
    /** A big mining drill with 4 legendary speed modules 3 on iron ore; held still until `release` */
    drill?: {release?: number};
    /** Ticks at which the cargo is replaced by script */
    set_cargo?: {t: number; cargo: [item: string, count: number][]}[];
    /** false: ordered once, and the silo crafts its next parts itself */
    second?: false;
}

const plates = {chest: "iron-plate"};
const PLATES_16: [string, number] = ["iron-plate", 16];
export const FREED = [800, 940, 1300, 1700];
const nine = [-4, -3, -2, -1, 0, 1, 2, 3, 4];

export const CELLS: SiloCell[] = [
    {name: "empty"},
    {name: "full-one", cargo: [["iron-plate", 1000]], inserters: [{x: 0, source: plates, hand: PLATES_16}]},
    {name: "full-nine", cargo: [["iron-plate", 1000]], inserters: nine.map(x => ({x, source: plates, hand: PLATES_16}))},
    {name: "full-empty-hand", cargo: [["iron-plate", 1000]], inserters: [{x: 0, source: plates}]},
    // released one a tick, so that the order meets hands in every part of the swing
    {name: "half-loading", inserters: nine.map((x, k) => ({x, source: plates, release: -40 + k}))},
    // three ticks apart: a hand takes its 16 plates from the belt 4 a tick, and the order meets one half filled
    {name: "belt-loading", cargo: [["iron-plate", 300]], belt: {from: -200}, inserters: [0, 1, 2, 3].map(x => ({x, source: "belt" as const, release: -30 + 3 * x}))},
    // room in the cargo and nothing on the belt until the launch is under way: empty hands over the belt
    {name: "belt-empty-hand", cargo: [["iron-plate", 500]], belt: {from: 200}, inserters: [2, 3].map(x => ({x, source: "belt" as const}))},
    {name: "belt-full", cargo: [["iron-plate", 1000]], belt: {from: -200}, inserters: [2, 3].map(x => ({x, source: "belt" as const}))},
    {name: "take-out", cargo: [["iron-plate", 1000]], inserters: [{x: -2, source: plates, hand: PLATES_16}, {x: 2, source: "silo", release: -60}]},
    {name: "take-only", cargo: [["iron-plate", 1000]], inserters: [{x: 0, source: "silo", release: -60}], set_cargo: [{t: 1700, cargo: [["iron-plate", 500]]}]},
    // the loader's hand is the only cargo there when the taker is freed in the middle of the launch
    {name: "take-late", cargo: [["iron-plate", 1000]], inserters: [{x: -2, source: plates, hand: PLATES_16}, {x: 2, source: "silo", release: 500}]},
    {name: "ingredient-room", ingredients: 1, second: false, inserters: [
        {x: -2, source: {chest: "rocket-fuel"}, hand: ["rocket-fuel", 16], release: 100},
        {x: 0, source: {chest: "processing-unit"}, hand: ["processing-unit", 16], release: 500},
        {x: 2, source: {chest: "low-density-structure"}, hand: ["low-density-structure", 16], release: 1000}]},
    {name: "ingredient-full", ingredients: "full", second: false, inserters: [
        {x: -2, source: {chest: "rocket-fuel"}, hand: ["rocket-fuel", 16]},
        {x: 0, source: {chest: "processing-unit"}, hand: ["processing-unit", 16]},
        {x: 2, source: {chest: "low-density-structure"}, hand: ["low-density-structure", 16]}]},
    {name: "drill-waiting", cargo: [["iron-ore", 500]], drill: {}},
    // 50 ore the tick before the order: at 0.425 ore a tick the drill cannot fill the cargo during the launch
    {name: "drill-dropping", drill: {release: -60}, set_cargo: [{t: -1, cargo: [["iron-ore", 50]]}]},
    // the rocket holds 300 plates and hands of copper plates come in around the order and all through the launch
    {name: "partly-loaded", cargo: [["iron-plate", 300]], inserters: [-8, -4, 0, 60, 300, 700].map((release, k) => ({x: -4 + k, source: {chest: "copper-plate"}, hand: ["copper-plate", 16] as [string, number], release}))},
    // empty loaders freed one by one: before the flight ends, just after it, while the next rocket rises, and beside the ready one
    {name: "freed-chest", inserters: FREED.map((release, k) => ({x: -3 + 2 * k, source: plates, release}))},
    // one lane: the belt the simulator can load a cargo from
    {name: "freed-belt", belt: {from: -200, near_lane_only: true}, inserters: FREED.map((release, k) => ({x: k, source: "belt" as const, release}))},
    // as full-empty-hand, at a silo that crafts its next parts from the tick the rocket is made
    {name: "crafting-loader", cargo: [["iron-plate", 1000]], ingredients: "full", second: false, inserters: [{x: 0, source: plates}]},
];

/** An inserter with a full hand and one with an empty hand at a full cargo */
const waiting: Pick<SiloCell, "cargo" | "inserters"> = {cargo: [["iron-plate", 1000]], inserters: [{x: -1, source: plates, hand: PLATES_16}, {x: 1, source: plates}]};
const prodded = (hold: number): SiloInserter[] => [{x: 0, source: plates, prodded: {from: 0, hold}}];
const crafting = {ingredients: "full", second: false} as const;

/** Launches ordered before the next 50 parts are made */
export const LATE_CELLS: SiloCell[] = [
    ...[0, 25, 43, 44, 49].flatMap((parts): SiloCell[] => [
        {name: `late-${parts}`, parts, ...crafting, ...waiting},
        {name: `late-${parts}-prodded`, parts, ...crafting, inserters: prodded(200)}]),
    {name: "late-45", parts: 45, ...crafting},
    // 7 parts are missing, and the first of them is so far that the last one is made at 1,110 or at 1,118
    {name: "late-43-at-1110", parts: 43, progress: 150 / 180, ...crafting},
    {name: "late-43-at-1118", parts: 43, progress: 142 / 180, ...crafting},
    {name: "late-legendary-0", quality: "legendary", parts: 0, ...crafting, ...waiting},
    {name: "late-legendary-0-prodded", quality: "legendary", parts: 0, ...crafting, inserters: prodded(200)},
    {name: "late-legendary-37", quality: "legendary", parts: 37, ...crafting},
    {name: "late-legendary-38", quality: "legendary", parts: 38, ...crafting},
];

const BETTER: Quality[] = ["normal", "uncommon", "rare", "epic", "legendary"];
const ingredients = ["rocket-fuel", "processing-unit", "low-density-structure"].map((chest, k) => ({x: 2 * k - 2, source: {chest}}));

/** Silos of every quality, inserters that a finished silo refuses, three more launches with late parts, and four cells of CELLS once more */
export const BETTER_CELLS: SiloCell[] = [
    ...BETTER.flatMap((quality): SiloCell[] => [
        {name: quality, quality, ...crafting, ...waiting},
        {name: `${quality}-prodded`, quality, inserters: prodded(100)}]),
    {name: "legendary-no-ingredients", quality: "legendary", ...waiting},
    {name: "refused", second: false, inserters: ingredients},
    {name: "refused-prodded", second: false, inserters: ingredients.map(inserter => ({...inserter, prodded: {from: -200, hold: 100}}))},
    // the last part is made while the lights blink before the doors would close: at 950, 1,000 and 1,040
    ...[950, 1000, 1040].map((last): SiloCell => ({name: `late-44-at-${last}`, parts: 44, progress: (1080 - last) / 180, ...crafting})),
    ...["full-one", "full-nine", "freed-chest", "crafting-loader"].map(name => CELLS.find(cell => cell.name === name)!),
];

/**
 * The run's ticks: `order` is counted from the start of the probe, everything else from the order. `part_productivity` is the
 * productivity of rocket parts, in place of the save's 0.1. With `stop_on_fault` the game ends 20 ticks after the order when a
 * cell's setup did not hold.
 */
export interface SiloRun {
    name: string; order: number; log_from: number; parts_again: number; second: number; end: number;
    part_productivity?: number; stop_on_fault?: true;
}

/** The checks of the setup alone: stops 20 ticks after the order */
export const AUDIT: SiloRun = {name: "audit", order: 1200, log_from: -240, parts_again: 1200, second: 1800, end: 20};
export const LAUNCH: SiloRun = {name: "launch", order: 1200, log_from: -240, parts_again: 1200, second: 1800, end: 3500};
/** One order for each cell: the second lies after the end */
export const LATE: SiloRun = {name: "late-parts", order: 1200, log_from: -240, parts_again: 20_000, second: 20_000, end: 10_100, part_productivity: 0, stop_on_fault: true};
export const QUALITIES: SiloRun = {...LAUNCH, name: "better-silos", stop_on_fault: true};
