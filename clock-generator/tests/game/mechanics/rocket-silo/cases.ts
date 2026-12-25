/**
 * A launch of a normal rocket silo with inserters and a mining drill at it, one silo a cell, every cell in one game run
 * (probe.lua). Every cell stands with its rocket ready and the next 50 rocket parts made when the script orders the launch.
 * Times are ticks after the order.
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
}

export interface SiloCell {
    name: string;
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

/** The run's ticks: `order` is counted from the start of the probe, everything else from the order */
export interface SiloRun {name: string; order: number; log_from: number; parts_again: number; second: number; end: number}

/** The checks of the setup alone: stops 20 ticks after the order */
export const AUDIT: SiloRun = {name: "audit", order: 1200, log_from: -240, parts_again: 1200, second: 1800, end: 20};
export const LAUNCH: SiloRun = {name: "launch", order: 1200, log_from: -240, parts_again: 1200, second: 1800, end: 3500};
