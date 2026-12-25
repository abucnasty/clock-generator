/**
 * Several fillers at one container that is full most of the time, and one inserter that takes items out of it: who fills
 * the room a take makes. One cell stands for each entry, every cell in one game run (probe.lua). Places are in tiles, and
 * the parts of a cell are built in the order they are listed, all in one tick.
 */
export interface Part {
    /** Its name in the recording */
    id: string;
    kind: "container" | "drill" | "filler" | "taker";
    /** Its middle. A drill without `ore` may stand on another one */
    x: number;
    y: number;
    /** The way a drill faces, or the side an inserter takes from */
    direction?: "north" | "east" | "south" | "west";
    /** The ore under a drill, or the item in a filler's chest */
    item?: string;
    /** Tiles with a drill's ore, both corners included: inside this drill's area and outside the other's */
    ore?: [x1: number, y1: number, x2: number, y2: number];
    /** Items put into a filler's hand when it is built: at a full container an empty hand takes nothing */
    hand?: number;
    /** An inserter's quality, legendary without it */
    quality?: "normal";
    /** Held still by script until this many ticks after the tick of the cell's first drop, or after tick 0 when the container is built with contents */
    held?: number;
}

export interface FillerCell {
    name: string;
    container: "rocket-silo" | "steel-chest" | "car";
    /** What the container holds when it is built */
    contents?: [item: string, count: number][];
    /** Mining productivity of the cell alone, as a bonus: 24.9 is +2,490%. Without it the cell has the save's own, 799.9 */
    productivity?: number;
    parts: Part[];
}

const silo: Part = {id: "container", kind: "container", x: 7.5, y: 0.5};
const taker: Part = {id: "taker", kind: "taker", x: 12.5, y: 0.5, direction: "west"};
/** Big mining drills with 4 legendary speed modules 3 */
const iron: Part = {id: "iron", kind: "drill", x: 0.5, y: 0.5, direction: "east", item: "iron-ore", ore: [-5, -5, 0, 0]};
const copper: Part = {id: "copper", kind: "drill", x: 7.5, y: 7.5, direction: "north", item: "copper-ore", ore: [8, 8, 13, 13]};
/** A legendary stack inserter like the taker, held until the drill has filled the cargo */
const plates: Part = {id: "plates", kind: "filler", x: 7.5, y: -4.5, direction: "north", item: "iron-plate", hand: 16, held: 3};

/** Full of the one ore every filler brings, so that a slot has room for all of them. The taker starts when all of them wait */
const chest: Part = {id: "container", kind: "container", x: 3.5, y: 0.5};
const full_chest = {container: "steel-chest" as const, contents: [["iron-ore", 2400]] as [string, number][]};
const car: Part = {id: "container", kind: "container", x: 4.668, y: 1.008, direction: "east"};
const full_car = {container: "car" as const, contents: [["iron-ore", 4000]] as [string, number][]};
const west: Part = {id: "west", kind: "drill", x: 0.5, y: 0.5, direction: "east", item: "iron-ore", ore: [-5, -5, -2, 0]};
const east: Part = {id: "east", kind: "drill", x: 6.5, y: 0.5, direction: "west", item: "iron-ore", ore: [8, -5, 12, 0]};
const south: Part = {id: "south", kind: "drill", x: 5.5, y: 4.5, direction: "north", item: "iron-ore", ore: [8, 7, 11, 10]};
const chest_taker: Part = {id: "taker", kind: "taker", x: 3.5, y: -0.5, direction: "south", held: 60};
const car_taker: Part = {id: "taker", kind: "taker", x: 6.5, y: 0.5, direction: "west", held: 60};
const slow_taker: Part = {id: "taker", kind: "taker", x: 4.5, y: 0.5, direction: "west", quality: "normal", held: 60};
const ore: Part = {id: "ore", kind: "filler", x: 3.5, y: 1.5, direction: "south", item: "iron-ore", hand: 16};

export const CELLS: FillerCell[] = [
    {name: "silo-copper-last", container: "rocket-silo", parts: [silo, iron, copper, taker]},
    {name: "silo-iron-last", container: "rocket-silo", parts: [silo, copper, iron, taker]},
    {name: "silo-drill-first", container: "rocket-silo", parts: [silo, iron, plates, taker]},
    {name: "silo-drill-last", container: "rocket-silo", parts: [silo, plates, taker, iron]},
    {name: "chest-east-last", ...full_chest, parts: [chest, west, east, chest_taker]},
    {name: "chest-west-last", ...full_chest, parts: [chest, east, west, chest_taker]},
    {name: "car-south-last", ...full_car, parts: [car, west, south, car_taker]},
    {name: "car-west-last", ...full_car, parts: [car, south, west, car_taker]},
    {name: "chest-drill-first", ...full_chest, parts: [chest, west, ore, slow_taker]},
    {name: "chest-drill-last", ...full_chest, parts: [chest, ore, slow_taker, west]},
];

const CONTROL = CELLS.find(cell => cell.name === "chest-drill-first")!;
/** The filling inserter built last, after the taker, and one cell of the first game again as the control */
export const FILLER_LAST_CELLS: FillerCell[] = [
    {name: "silo-filler-last", container: "rocket-silo", parts: [silo, iron, taker, plates]},
    {name: "chest-filler-last", ...full_chest, parts: [chest, west, slow_taker, ore]},
    CONTROL,
];

/** Stands exactly on the west drill, on its ore. Only a script can build it: two big drills fit at a chest of one tile, not three */
const west_top: Part = {id: "west-top", kind: "drill", x: 0.5, y: 0.5, direction: "east", item: "iron-ore"};
/** A drill holds about 6 ore, so that a take of 16 can empty two drills at once */
const small_hold = {...full_chest, productivity: 24.9};

/** Two and three drills whose hold is smaller than a take, and one cell of the first game again as the control */
export const SMALL_HOLD_CELLS: FillerCell[] = [
    {name: "two-east-last", ...small_hold, parts: [chest, west, east, chest_taker]},
    {name: "two-west-last", ...small_hold, parts: [chest, east, west, chest_taker]},
    {name: "three-east-last", ...small_hold, parts: [chest, west, west_top, east, chest_taker]},
    {name: "three-top-last", ...small_hold, parts: [chest, east, west, west_top, chest_taker]},
    CELLS.find(cell => cell.name === "chest-east-last")!,
];

/** Electric drills that only stand there. The probe makes a blueprint of them and writes which entity number each got */
export interface NumberedBuild {name: string; places: Record<string, [x: number, y: number]>; order: string[]}
/** Sorted by x they are a b c d e f, by y d b e a f c: neither is one of the two build orders */
const places: NumberedBuild["places"] = {a: [1.5, 13.5], b: [7.5, 4.5], c: [13.5, 19.5], d: [19.5, 1.5], e: [25.5, 10.5], f: [31.5, 16.5]};
export const NUMBERED_BUILDS: NumberedBuild[] = [
    {name: "ceafdb", places, order: ["c", "e", "a", "f", "d", "b"]},
    {name: "bafced", places, order: ["b", "a", "f", "c", "e", "d"]},
];

/** `end`: the last row, counted from the tick in which the cells are built */
export interface FillerRun {name: string; end: number; rows: boolean; cells: FillerCell[]; numbered?: NumberedBuild[]}

export const FILLERS: FillerRun = {name: "fillers", end: 460, rows: true, cells: CELLS};
export const FILLER_LAST: FillerRun = {name: "filler-last", end: 460, rows: true, cells: FILLER_LAST_CELLS};
export const SMALL_HOLD: FillerRun = {name: "small-hold", end: 300, rows: true, cells: SMALL_HOLD_CELLS, numbered: NUMBERED_BUILDS};
/** The checks of a run's setup alone: stops before the first take from a chest or car, and no rows are written */
export const auditOf = (run: FillerRun): FillerRun => ({...run, name: `${run.name}-audit`, end: 59, rows: false});
