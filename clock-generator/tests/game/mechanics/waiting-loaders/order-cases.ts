import {CELLS, SWING, type Arm, type LoaderCell} from "./cases";

/**
 * Several inserters that wait at one container, and one that fills or empties it (probe.lua): in which order those that a
 * take or a drop wakes act, how many wake, and where a woken or switched one stands beside one that never waited. One cell
 * stands for each entry, all in one game run. Places are in tiles, ticks are counted from the one the cells are built in.
 */
export interface OrderArm extends Omit<Arm, "prototype"> {
    /** It fills the container, or it empties it */
    role: "load" | "take";
    prototype?: "fast-inserter" | "inserter";
    /** Legendary without it */
    quality?: "rare" | "normal";
    /** Takes this item only */
    filter?: string;
}

/** A big mining drill of normal quality with its ore */
interface Drill {
    x: number;
    y: number;
    direction: "east";
    modules: string[];
    /** Tiles with the cell's item as ore, both corners included */
    ore: [x1: number, y1: number, x2: number, y2: number];
}

export interface OrderCell {
    name: string;
    container: LoaderCell["container"];
    x: number;
    y: number;
    item: "iron-ore" | "iron-plate" | "tungsten-ore";
    /** Items in the container when it is built: as many as it holds, or none */
    contents: number;
    /** The names of the cell's inserters, and `drill`, in the order they are built, after the container */
    built: string[];
    arms: Record<string, OrderArm>;
    drill?: Drill;
    /** The inserters that wait at the container before the first take or drop, in the order they fall asleep. Not the one held by the script until then */
    asleep: string[];
    /** The tick whose update brings an inserter's hand over the container, where the cell depends on it */
    arrives?: Record<string, number>;
}

/** The first take or drop of a cell whose inserters are all asleep: the taker or the loader that wakes them starts in this tick */
const WAKE = 60;

type Side = "west" | "south" | "east" | "north";
const AWAY = {west: [-1, 0], south: [0, 1], east: [1, 0], north: [0, -1]} as const;
const OPPOSITE = {west: "east", south: "north", east: "west", north: "south"} as const;
type Settings = Omit<OrderArm, "x" | "y" | "takes_from">;

/** An inserter on one side of a container's tile: a loader takes from the side it stands on, a taker from the container */
const at = (x: number, y: number, side: Side, arm: Settings): OrderArm =>
    ({...arm, x: x + AWAY[side][0], y: y + AWAY[side][1], takes_from: arm.role === "load" ? side : OPPOSITE[side]});

/** Up to four inserters around a steel chest, in the order they are built */
const SIDES: Side[] = ["west", "south", "east", "north"];
const around = (arms: [id: string, arm: Settings][]) => ({
    container: "steel-chest" as const, x: 0.5, y: 0.5, item: "iron-ore" as const, built: arms.map(([id]) => id),
    arms: Object.fromEntries(arms.map(([id, arm], k) => [id, at(0.5, 0.5, SIDES[k], arm)])),
});

const load = (stack: number, more: Partial<Settings> = {}): Settings => ({role: "load", stack, hand: stack, ...more});
const take = (stack: number, more: Partial<Settings> = {}): Settings => ({role: "take", stack, ...more});
const FULL = 2400;
/** Empties the full container, or fills the empty one, once all the others wait */
const taker = take(16, {held: WAKE}), loader: Settings = {role: "load", stack: 16, held: WAKE};

/** Three that start in one tick and fall asleep in the order fast, mid, slow */
const three = (arm: Settings): [string, Settings][] => [["fast", arm], ["slow", {...arm, quality: "normal"}], ["mid", {...arm, quality: "rare"}]];
/** Three alike that the script sets free in the order c, a, b */
const released = (arm: Settings): [string, Settings][] => [["b", {...arm, held: 30}], ["c", {...arm, held: 10}], ["a", {...arm, held: 20}]];
const BY_ARRIVAL = ["fast", "mid", "slow"], BY_RELEASE = ["c", "a", "b"];

const beside = (first: "asleep" | "awake") => {
    const two: [string, Settings][] = [["asleep", load(16)], ["awake", load(4, {quality: "normal"})]];
    return {...around([...(first === "asleep" ? two : two.reverse()), ["taker", take(16, {held: 11})]]), contents: FULL,
        asleep: ["asleep"], arrives: {awake: 12}};
};

/** The taker is on its way back in the tick in which the loader can act first: neither the script nor a circuit touches it */
const BACK = 24;
const free_taker = take(16, {hand: 16, quality: "normal"});
const switched = load(16, {switched: {off: 10, on: BACK}});

const WAGON_SIDE = -0.5;
const wagon = Object.fromEntries([...three(load(10)), ["taker", taker] as [string, Settings]].map(([id, arm], k): [string, OrderArm] =>
    [id, {...arm, x: id === "taker" ? 2.5 : WAGON_SIDE, y: id === "taker" ? 0.5 : k - 0.5, takes_from: "west"}]));
const car: Record<string, OrderArm> = {
    fast: {...take(10, {hand: 10}), x: 5.5, y: -0.5, takes_from: "south"},
    slow: {...take(10, {hand: 10, quality: "normal"}), x: 6.5, y: 0.5, takes_from: "west"},
    mid: {...take(10, {hand: 10, quality: "rare"}), x: 4.5, y: 2.5, takes_from: "north"},
    loader: {...loader, x: 4.5, y: -0.5, takes_from: "north"},
};

/** Mining speed 2.5 and a speed bonus of 70% on an ore with a mining time of 5: the first ore after 70.6 ticks */
const drill: Drill = {x: 0.5, y: 0.5, direction: "east", modules: ["speed-module-3", "speed-module"], ore: [-5, -5, -2, 0]};
const drilled = {container: "steel-chest" as const, x: 3.5, y: 0.5, item: "tungsten-ore" as const, contents: 0, drill,
    arms: {taker: {...take(16), x: 3.5, y: -0.5, takes_from: "south" as const}}, asleep: ["taker"]};
/** Set by script before anything is built. At the research of the save the drill would bring 199 ore at once */
const MINING_PRODUCTIVITY = 0.95;

export const ORDER_CELLS: OrderCell[] = [
    {name: "full-arrival", ...around([...three(load(10)), ["taker", taker]]), contents: FULL, asleep: BY_ARRIVAL},
    {name: "full-released", ...around([...released(load(10)), ["taker", taker]]), contents: FULL, asleep: BY_RELEASE},
    {name: "full-two-empty", ...around([...released(load(8)), ["taker", taker]]), contents: FULL, asleep: BY_RELEASE},
    {name: "empty-arrival", ...around([...three(take(10, {hand: 10})), ["loader", loader]]), contents: 0, asleep: BY_ARRIVAL},
    {name: "empty-released", ...around([...released(take(10)), ["loader", loader]]), contents: 0, asleep: BY_RELEASE},
    {name: "empty-two-full", ...around([...released(take(8)), ["loader", loader]]), contents: 0, asleep: BY_RELEASE},
    {name: "awake-built-last", ...beside("asleep")},
    {name: "awake-built-first", ...beside("awake")},
    {name: "place-afterwards", ...around([["woken", load(14)], ["awake", load(4, {quality: "normal", prototype: "inserter"})],
        ["taker", take(16, {quality: "normal", held: 26})]]), contents: FULL, asleep: ["woken"], arrives: {awake: 35}},
    {name: "switched-loader-first", ...around([["loader", switched], ["taker", free_taker]]), contents: FULL, asleep: [], arrives: {taker: BACK}},
    {name: "switched-loader-last", ...around([["taker", free_taker], ["loader", switched]]), contents: FULL, asleep: [], arrives: {taker: BACK}},
    {name: "released-loader-first", ...around([["loader", load(16, {held: BACK - SWING})], ["taker", free_taker]]), contents: FULL,
        asleep: [], arrives: {loader: BACK, taker: BACK}},
    {name: "wagon-full-arrival", container: "cargo-wagon", x: 1, y: 0.5, item: "iron-ore", contents: 2000,
        built: ["fast", "slow", "mid", "taker"], arms: wagon, asleep: BY_ARRIVAL},
    {name: "car-empty-arrival", container: "car", x: 4.668, y: 1.008, item: "iron-ore", contents: 0,
        built: ["fast", "slow", "mid", "loader"], arms: car, asleep: BY_ARRIVAL},
    {name: "drill-first", ...drilled, built: ["drill", "taker"]},
    {name: "drill-last", ...drilled, built: ["taker", "drill"]},
];

/** A cell of cases.ts as one of these */
export const orderCell = ({name, container, x, y, item, contents, last, loader, taker}: LoaderCell): OrderCell => ({
    name, container, x, y, item, contents, asleep: [], built: last === "loader" ? ["taker", "loader"] : ["loader", "taker"],
    arms: {loader: {...loader, role: "load"}, taker: {...taker, role: "take"}},
});

/** Two cells of the other game (recordings/loaders.json.zst), again in this one */
export const CONTROLS = ["chest-taker-last", "switched-in-taker-last"];
const controls = CELLS.filter(cell => CONTROLS.includes(cell.name)).map(orderCell);

/** The same cell with takers that find nothing to take */
export const withoutTakes = (cell: OrderCell): OrderCell => ({...cell,
    arms: Object.fromEntries(Object.entries(cell.arms).map(([id, arm]) => [id, arm.role === "take" ? {...arm, filter: "wood"} : arm]))});

/** `end`: the last row. `earlier`: every start comes this many ticks earlier */
export interface OrderRun {name: string; end: number; earlier: number; mining_productivity?: number; cells: OrderCell[]}

export const ORDER: OrderRun = {name: "order", end: 100, earlier: 0, mining_productivity: MINING_PRODUCTIVITY, cells: [...ORDER_CELLS, ...controls]};
/** Up to the row before the first take or drop at tick 60. Only the takers that would act before it find nothing to take */
export const ORDER_SETUP: OrderRun = {...ORDER, name: "order-setup", end: WAKE - 1,
    cells: ORDER.cells.map(cell => cell.contents > 0 && (cell.arms.taker.held ?? 0) < 50 ? withoutTakes(cell) : cell)};
