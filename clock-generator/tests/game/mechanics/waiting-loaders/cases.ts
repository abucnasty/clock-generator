/**
 * An inserter that fills a container (the loader) and one that empties it (the taker), and nothing else at the container:
 * in which tick the one that waits acts after the other. One cell stands for each entry, every cell in one game run
 * (probe.lua). Places are in tiles, ticks are counted from the one in which the cells are built.
 */
export interface Arm {
    x: number;
    y: number;
    /** The side it takes from */
    takes_from: "north" | "east" | "south" | "west";
    prototype?: "fast-inserter";
    /** The items a full hand of it has. A stack inserter carries 16; a taker below that is held to it by its stack size setting */
    stack: number;
    /** Items put into its hand when it is built, its hand over the place it takes from: at a full container an empty hand takes nothing */
    hand?: number;
    /** Held still by script until this tick */
    held?: number;
    /** A constant combinator is on its circuit condition: off from tick `off` on, and on again so that `on` is the first tick it can act in */
    switched?: {off: number; on: number};
}

export interface LoaderCell {
    name: string;
    container: "steel-chest" | "car" | "cargo-wagon" | "rocket-silo";
    x: number;
    y: number;
    item: "iron-ore" | "iron-plate";
    /** Items in the container when it is built: as many as it holds, or none */
    contents: number;
    /** Which of the two is built last */
    last: "loader" | "taker";
    loader: Arm;
    taker: Arm;
    /** The tick whose update brings the loader's hand over the container, for a loader that is on its way at the first take */
    arrives?: number;
}

/** The tick whose update makes the first take. A free inserter with its hand over items takes them in the same tick */
export const TAKE = 60;
/** From the tick a legendary inserter with items in its hand is set free to the one that brings its hand to the other side */
export const SWING = 3;
/** From the tick a taker with items in its hand is set free to its first take: it brings them away first */
const ROUND = 7;

type Order = LoaderCell["last"];
const atChest = (last: Order) => ({container: "steel-chest" as const, x: 0.5, y: 0.5, item: "iron-ore" as const, contents: 2400, last});
const loader: Arm = {x: 0.5, y: 1.5, takes_from: "south", stack: 16, hand: 16};
const taker: Arm = {x: 0.5, y: -0.5, takes_from: "south", stack: 16, held: TAKE};
/**
 * The taker of a cell whose loader starts shortly before the first take. Of the two, the one built last is also set to
 * work last: a loader built last starts after the taker, which therefore brings 16 items away first.
 */
const takerBeside = (last: Order): Arm => last === "taker" ? taker : {...taker, hand: 16, held: TAKE - ROUND};

const pair = (name: string, cell: (last: Order) => Omit<LoaderCell, "name">): LoaderCell[] =>
    (["taker", "loader"] as const).map(last => ({name: `${name}-${last}-last`, ...cell(last)}));

const ARRIVALS: [name: string, after: number][] = [["before", -1], ["in", 0], ["after-1", 1], ["after-2", 2]];
/** Long enough before the take to be asleep, one tick before it, and in its tick */
const SWITCHES: [name: string, before: number][] = [["early", 6], ["before", 1], ["in", 0]];

export const CELLS: LoaderCell[] = [
    ...pair("chest", last => ({...atChest(last), loader, taker})),
    ...pair("chest-hand-4", last => ({...atChest(last), loader, taker: {...taker, stack: 4}})),
    ...pair("car", last => ({container: "car", x: 4.668, y: 1.008, item: "iron-ore", contents: 4000, last,
        loader: {...loader, x: 4.5, y: -0.5, takes_from: "north"}, taker: {...taker, x: 6.5, y: 0.5, takes_from: "west"}})),
    {name: "wagon-loader-last", container: "cargo-wagon", x: 1, y: 0.5, item: "iron-ore", contents: 2000, last: "loader",
        loader: {...loader, x: -0.5, y: 0.5, takes_from: "west"}, taker: {...taker, x: 2.5, y: 0.5, takes_from: "west"}},
    {name: "silo-loader-last", container: "rocket-silo", x: 0.5, y: 0.5, item: "iron-plate", contents: 1000, last: "loader",
        loader: {...loader, x: 0.5, y: -4.5, takes_from: "north"}, taker: {...taker, x: 5.5, y: 0.5, takes_from: "west"}},
    {name: "fast-loader-last", ...atChest("loader"), loader: {...loader, prototype: "fast-inserter", stack: 4, hand: 4}, taker},
    ...pair("empty-chest", last => ({...atChest(last), contents: 0, loader: {...loader, held: TAKE}, taker: {...taker, held: undefined}})),
    ...ARRIVALS.flatMap(([name, after]) => pair(`arrives-${name}`, last => ({...atChest(last), arrives: TAKE + after,
        loader: {...loader, held: TAKE + after - SWING}, taker: takerBeside(last)}))),
    ...SWITCHES.flatMap(([name, before]) => pair(`switched-${name}`, last => ({...atChest(last),
        loader: {...loader, switched: {off: 20, on: TAKE - before}}, taker: takerBeside(last)}))),
];

/**
 * `end`: the last row. `earlier`: with `no_takes` every start comes this many ticks earlier, and the takers are filtered to
 * an item that is not there, so that a run without a single take shows where each hand is and when
 */
export interface LoaderRun {name: string; end: number; earlier: number; no_takes: boolean; cells: LoaderCell[]}

export const LOADERS: LoaderRun = {name: "loaders", end: 160, earlier: 0, no_takes: false, cells: CELLS};
export const SETUP: LoaderRun = {name: "setup", end: 59, earlier: 8, no_takes: true, cells: CELLS};
