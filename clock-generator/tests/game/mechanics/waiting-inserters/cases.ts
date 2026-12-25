/**
 * What wakes an inserter that waits at a belt that stands still, and at a car (probe.lua). One cell stands for each entry,
 * all in one game run, and each cell is read by who of two inserters is first (recording.ts). Ticks are counted from the
 * one the cells are built in.
 *
 * W waits. V is held by the script until its tick `held` and never waits on its way. Both come to one last item, or to room for one,
 * in the same tick. An inserter that comes back to the game's update list stands in front of those that are on it, so W is
 * first only if it was woken in the tick V is set free, or later.
 *
 * A belt runs east to a dead end. Tile 0 is the one at the end, tile n lies n tiles upstream. A place on a lane is the distance
 * from the end, in 1/256 tile. Lane 1 is the left one in the direction of travel (north), lane 2 the right one.
 */
export type Side = "north" | "east" | "south" | "west";
/** A: what W wants. B: the filler of the lane with A or of the lane W drops on. C: the filler of the other lane. R: fills the other slots */
export const ITEMS = {A: "iron-plate", B: "copper-plate", C: "steel-plate", R: "iron-ore"} as const;
type Item = keyof typeof ITEMS;
type Kind = "legendary stack" | "rare stack" | "normal stack" | "normal plain";

export interface WaitingArm {
    x: number;
    y: number;
    takes_from: Side;
    kind: Kind;
    /** The items of a full hand, set as its stack size */
    stack: number;
    hand?: [Item, number];
    filter?: Item;
    /** Held still by the script until this tick */
    held?: number;
    /** The script stops it for good when its hand is full */
    once?: boolean;
}

/** A chest or a vehicle: a stack for each slot, `rest` fills all others */
export interface Box {
    x: number;
    y: number;
    name?: "car" | "tank" | "cargo-wagon";
    slots?: [Item, number][];
    rest?: Item;
    /** It never runs out of this item */
    supply?: Item;
}

/** Stacks with a quarter tile from one to the next, the first at place `from` and the last at `to` */
export interface Stacks {lane: 1 | 2; from: number; to: number; item: Item}
export interface Belt {
    tiles: number;
    name: "turbo-transport-belt" | "transport-belt";
    /** The belt stack size of the cell's force */
    stack: 1 | 4;
    stacks: Stacks[];
    /** Put on by the script in a later tick */
    later?: {tick: number; stacks: Stacks[]};
    /** The lanes that move before the contest, and the tiles from the inserter that moves them to the one that waits: the game must hold them as one line */
    line: {lanes: (1 | 2)[]; from: number; to: number};
}

export interface Contest {
    w: string;
    v: string;
    /** Room for one item at the place both drop at, or one item at the place both take from */
    over: "drop" | "pickup";
    /** The tick in which both come there, by the case's own calculation */
    meet: number;
}

export interface WaitingCell {
    name: string;
    belt?: Belt;
    boxes: Record<string, Box>;
    /** In the order they are built */
    arms: Record<string, WaitingArm>;
    contests: Contest[];
    /** The inserter whose take or drop starts it all, and its tick */
    first: {arm: string; tick: number};
    /** The line moves from the start on */
    flows?: true;
}

/**
 * The tick of the first take or drop, of the second one where there is one, and of the drop in the state cells. The game holds
 * each new belt tile as a line of its own and joins them later. Here every lane was one line by tick 176
 */
export const FIRST = 450;
const SECOND = FIRST + 14;
export const DROP = FIRST + 20;
/** The script holds every inserter at a belt up to this tick: one that waits there can make the game split the line again */
const AT_BELTS = FIRST - 40;
/** Puts stacks on behind an inserter that has dropped a part of its hand */
const REFILL = FIRST - 20;
/** Every line stands still from here on, and no rival is set free before */
export const SETTLED = FIRST - 15;
const TILE = 256, PITCH = 64, W_TILE = 4;
/** From the tick an inserter with items in its hand is set free to its drop */
const ONE_WAY: Record<Kind, number> = {"legendary stack": 3, "rare stack": 6, "normal stack": 11, "normal plain": 34};

const LEGENDARY = "legendary stack", RARE = "rare stack", NORMAL = "normal stack", PLAIN = "normal plain";
/** Frees an inserter with an item in its hand so that it drops in this tick */
const dropsIn = (tick: number, kind: Kind) => ({kind, held: tick - ONE_WAY[kind]});

const center = (tile: number) => 0.5 - tile;
/** On the south side of the belt or on its north side: +1 or -1 tiles away from it */
type Row = 1 | -1;
const toBelt = (row: Row): Side => row === 1 ? "north" : "south", fromBelt = (row: Row): Side => row === 1 ? "south" : "north";
const besideBelt = (tile: number, row: Row, away = 1) => ({x: center(tile), y: 0.5 + row * away});
const ONE_LEFT: Pick<Box, "slots" | "rest"> = {slots: [["A", 99]], rest: "R"};

/** Takes one hand off the belt and stops */
const mover = (tile: number, row: Row, filter: Item, held: number) => ({
    arm: {...besideBelt(tile, row), takes_from: toBelt(row), kind: LEGENDARY, stack: 16, filter, held, once: true} satisfies WaitingArm,
    box: besideBelt(tile, row, 2),
});

/** W takes A off the belt for a chest with room for one, V brings one there too. The chests of V stand upstream of W */
const pickingUp = (tile: number, w: Kind, v: Kind, u: number, stack = 1, id = "") => {
    const {x, y} = besideBelt(tile, 1, 2);
    return {
        arms: {
            [`W${id}`]: {...besideBelt(tile, 1), takes_from: "north", kind: w, stack, filter: "A"},
            [`V${id}`]: {x: x - 1, y, takes_from: "west", kind: v, stack: 1, hand: ["A", 1], held: FIRST + u},
        } as Record<string, WaitingArm>,
        boxes: {[`S${id}`]: {x, y, ...ONE_LEFT}, [`H${id}`]: {x: x - 2, y}} as Record<string, Box>,
    };
};

/** A lane packed from the end up to `tiles`, with one A at place `a` */
const packed = (lane: 1 | 2, tiles: number, item: Item, a?: number): Stacks[] => {
    const last = tiles * TILE - PITCH;
    return a === undefined ? [{lane, from: 0, to: last, item}]
        : [{lane, from: 0, to: a - PITCH, item}, {lane, from: a, to: a, item: "A"}, {lane, from: a + PITCH, to: last, item}];
};

const TURBO = {name: "turbo-transport-belt", stack: 1} as const;
const SHORT = 12;

/** `u`, the tick V is set free, and `meet` are counted from the first take or drop */
interface PickUp {a: number; w: Kind; v: Kind; u: number; meet: number}
const contest = (meet: number, over: Contest["over"], id = ""): Contest => ({w: `W${id}`, v: `V${id}`, over, meet: FIRST + meet});

/** One taker at tile 1 on the lane with A */
const near = (name: string, {a, w, v, u, meet}: PickUp, more: {lane?: 1 | 2; belt?: Pick<Belt, "name" | "stack">} = {}): WaitingCell => {
    const lane = more.lane ?? 2, {arms, boxes} = pickingUp(W_TILE, w, v, u), x = mover(1, -1, "B", FIRST);
    return {name, first: {arm: "X", tick: FIRST}, contests: [contest(meet, "drop")],
        belt: {tiles: SHORT, ...(more.belt ?? TURBO), line: {lanes: [lane], from: 1, to: W_TILE},
            stacks: [...packed(lane, SHORT, "B", a), ...packed(lane === 1 ? 2 : 1, SHORT, "C")]},
        arms: {...arms, X: x.arm}, boxes: {...boxes, X: x.box}};
};

/** W has taken a first A from its own tile and waits for the second */
const pickPart = (name: string, {a, w, v, u, meet}: PickUp): WaitingCell => {
    const own = W_TILE * TILE + TILE / 2, cell = near(name, {a, w, v, u, meet}), {arms} = pickingUp(W_TILE, w, v, u, 2);
    const [below, ...rest] = packed(2, SHORT, "B", a);
    const stacks: Stacks[] = [{...below, to: own - PITCH}, {lane: 2, from: own, to: own, item: "A"}, {...below, from: own + PITCH}, ...rest, ...packed(1, SHORT, "C")];
    return {...cell, belt: {...cell.belt!, stacks}, arms: {...cell.arms, W: arms.W}};
};

/** The lane without A moves first */
const otherFirst = (name: string, lane: 1 | 2, {a, w, v, u, meet}: PickUp): WaitingCell => {
    const cell = near(name, {a, w, v, u, meet}, {lane}), first = mover(1, -1, "C", FIRST), second = mover(1, 1, "B", SECOND);
    return {...cell, belt: {...cell.belt!, line: {lanes: [1, 2], from: 1, to: W_TILE}},
        arms: {W: cell.arms.W, V: cell.arms.V, X: first.arm, Y: second.arm}, boxes: {...cell.boxes, X: first.box, Y: second.box}};
};

const takerUpstream = ({a, w, v, u, meet}: PickUp): WaitingCell => {
    const cell = near("taker-upstream", {a, w, v, u, meet}), first = mover(10, -1, "B", FIRST), second = mover(1, -1, "B", SECOND);
    return {...cell, belt: {...cell.belt!, tiles: 20, line: {lanes: [2], from: 1, to: 10}, stacks: [...packed(2, 20, "B", a), ...packed(1, 20, "C")]},
        arms: {W: cell.arms.W, V: cell.arms.V, X: first.arm, Y: second.arm}, boxes: {...cell.boxes, X: first.box, Y: second.box}};
};

const twoWaiting = ({a, w, v, u, meet}: PickUp): WaitingCell => {
    const tiles = 24, far = 16, down = pickingUp(W_TILE, w, v, u, 1, "1"), up = pickingUp(far, w, v, u, 1, "2"), x = mover(1, -1, "B", FIRST);
    const second = a + (far - W_TILE) * TILE;
    return {name: "two-waiting", first: {arm: "X", tick: FIRST}, contests: [contest(meet, "drop", "1"), contest(meet, "drop", "2")],
        belt: {tiles, ...TURBO, line: {lanes: [2], from: 1, to: far}, stacks: [{lane: 2, from: 0, to: a - PITCH, item: "B"}, {lane: 2, from: a, to: a, item: "A"},
            {lane: 2, from: a + PITCH, to: second - PITCH, item: "B"}, {lane: 2, from: second, to: second, item: "A"},
            {lane: 2, from: second + PITCH, to: tiles * TILE - PITCH, item: "B"}, ...packed(1, tiles, "C")]},
        arms: {...down.arms, ...up.arms, X: x.arm}, boxes: {...down.boxes, ...up.boxes, X: x.box}};
};

/** An empty belt. A drop downstream of W starts the line, a later one upstream of W brings A */
const dropStarts = (name: string, {w, v, u, meet, put}: Omit<PickUp, "a"> & {put: number}): WaitingCell => {
    const {arms, boxes} = pickingUp(12, w, v, u);
    const from = (tile: number, item: Item, tick: number): WaitingArm =>
        ({...besideBelt(tile, -1), takes_from: fromBelt(-1), ...dropsIn(tick, LEGENDARY), stack: 1, hand: [item, 1]});
    return {name, first: {arm: "D", tick: FIRST}, contests: [contest(meet, "drop")], belt: {tiles: 20, ...TURBO, line: {lanes: [2], from: 9, to: 12}, stacks: []},
        arms: {...arms, D: from(9, "B", FIRST), A: from(14, "A", FIRST + put)}, boxes: {...boxes, D: besideBelt(9, -1, 2), A: besideBelt(14, -1, 2)}};
};

/** The line is empty until the script fills it, before W is set free, and moves until after the contest: W never waits at a line that stands still */
const movingBelt = ({a, w, v, u, meet}: PickUp): WaitingCell => {
    const {arms, boxes} = pickingUp(W_TILE, w, v, u), tiles = 18;
    return {name: "moving-belt", first: {arm: "V", tick: FIRST + u}, flows: true, contests: [contest(meet, "drop")], arms, boxes,
        belt: {tiles, ...TURBO, line: {lanes: [2], from: W_TILE, to: W_TILE}, stacks: [],
            later: {tick: AT_BELTS - 5, stacks: [{lane: 2, from: 9.5 * TILE, to: a - PITCH, item: "B"}, {lane: 2, from: a, to: a, item: "A"},
                {lane: 2, from: a + PITCH, to: tiles * TILE - PITCH, item: "B"}]}}};
};

interface Room {end: number; w: Kind; v: Kind; u: number; meet: number}
/**
 * The takers stand at tile 2: when a hand is ready to drop on tile 4, the game can split the lane between tile 2 and tile 1.
 * W holds B over a lane that is packed up to place `end`. Both W and V come back to a chest with one B
 */
const waitingForRoom = (name: string, {end, w, v, u, meet}: Room, more: {part?: true; other_first?: true} = {}): WaitingCell => {
    const row: Row = more.part ? -1 : 1, lane = more.part ? 2 : 1, spot = W_TILE * TILE + TILE / 2;
    const source = besideBelt(W_TILE, row, 2), x = mover(2, row === 1 ? -1 : 1, more.other_first ? "C" : "B", FIRST), y = mover(2, row, "B", SECOND);
    const other = packed(lane === 1 ? 2 : 1, SHORT, "C");
    return {name, first: {arm: "X", tick: FIRST}, contests: [contest(meet, "pickup")],
        belt: {tiles: SHORT, ...TURBO, line: {lanes: more.other_first ? [1, 2] : [lane], from: 2, to: W_TILE},
            stacks: [{lane, from: 0, to: more.part ? spot - PITCH : end, item: "B"}, ...other],
            ...(more.part && {later: {tick: REFILL, stacks: [{lane, from: spot + PITCH, to: end, item: "B"}]}})},
        arms: {
            W: {...besideBelt(W_TILE, row), takes_from: fromBelt(row), kind: w, stack: more.part ? 2 : 1, hand: ["B", more.part ? 2 : 1]},
            V: {x: source.x - 1, y: source.y, takes_from: "east", kind: v, stack: 1, hand: ["B", 1], held: FIRST + u},
            X: x.arm, ...(more.other_first && {Y: y.arm}),
        },
        boxes: {P: {...source, slots: [["B", 1]]}, K: {x: source.x - 2, y: source.y}, X: x.box, ...(more.other_first && {Y: y.box})}};
};

const STEP: Record<Side, [number, number]> = {north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0]};
const OPPOSITE = {north: "south", east: "west", south: "north", west: "east"} as const;
type Place = {x: number; y: number; side: Side};
/** At a place beside a container, `side` pointing away from it: takes from it, or fills it. The other chest is behind */
const taking = ({x, y, side}: Place) => ({x, y, takes_from: OPPOSITE[side]}), filling = ({x, y, side}: Place) => ({x, y, takes_from: side});
const behind = ({x, y, side}: Place) => ({x: x + STEP[side][0], y: y + STEP[side][1]});

type Container = "steel-chest" | "car" | "tank" | "cargo-wagon";
/** Where the container stands, and four places at it. The east one has free tiles behind it */
const AT: Record<Container, {box: Box; places: [east: Place, Place, Place, Place]}> = {
    "steel-chest": {box: {x: 0.5, y: 0.5}, places: [{x: 1.5, y: 0.5, side: "east"}, {x: 0.5, y: -0.5, side: "north"}, {x: 0.5, y: 1.5, side: "south"}, {x: -0.5, y: 0.5, side: "west"}]},
    car: {box: {x: 4.668, y: 1.008, name: "car"}, places: [{x: 6.5, y: 0.5, side: "east"}, {x: 4.5, y: -0.5, side: "north"}, {x: 4.5, y: 2.5, side: "south"}, {x: 5.5, y: -0.5, side: "north"}]},
    tank: {box: {x: 4.5, y: 1, name: "tank"}, places: [{x: 6.5, y: 0.5, side: "east"}, {x: 4.5, y: -0.5, side: "north"}, {x: 4.5, y: 2.5, side: "south"}, {x: 5.5, y: -0.5, side: "north"}]},
    "cargo-wagon": {box: {x: 1, y: 0.5, name: "cargo-wagon"}, places: [{x: 2.5, y: 0.5, side: "east"}, {x: -0.5, y: -0.5, side: "west"}, {x: 2.5, y: -0.5, side: "east"}, {x: -0.5, y: 0.5, side: "west"}]},
};

/**
 * WA waits for A with one in its hand, WR for room with a part of its hand. X takes one B in tick FIRST, L brings one C in tick
 * DROP: neither helps one of the two. Woken, they are shown as working for one row
 */
const states = (container: Container): WaitingCell => {
    const {box, places: [x, wr, wa, l]} = AT[container];
    return {name: `states-${container}`, first: {arm: "X", tick: FIRST}, contests: [],
        boxes: {Q: {...box, slots: [["B", 50], ["C", 10], ["A", 1]], rest: "R"}, X: behind(x), WR: {...behind(wr), supply: "R"}, WA: behind(wa), L: behind(l)},
        arms: {
            WA: {...taking(wa), kind: LEGENDARY, stack: 2, filter: "A"},
            WR: {...filling(wr), kind: LEGENDARY, stack: 16, hand: ["R", 16]},
            X: {...taking(x), kind: LEGENDARY, stack: 1, filter: "B", held: FIRST, once: true},
            L: {...filling(l), ...dropsIn(DROP, LEGENDARY), stack: 1, hand: ["C", 1]},
        }};
};

/** W waits at the container for A, and brings it east to a chest with room for one */
const emptyHand = (name: string, container: "steel-chest" | "car", slots: [Item, number][], v: (chest: Box) => Partial<Pick<WaitingCell, "arms" | "boxes">>): Pick<WaitingCell, "name" | "arms" | "boxes" | "contests"> => {
    const {box, places: [east, north]} = AT[container], sink = behind(east), rival = v(sink);
    return {name, contests: [contest(1 + 4, "drop")],
        boxes: {Q: {...box, slots}, S: {...sink, ...ONE_LEFT}, L: behind(north), ...rival.boxes},
        arms: {W: {...taking(east), kind: LEGENDARY, stack: 1, filter: "A"}, ...rival.arms}};
};

/**
 * V waits too, at a chest of its own. In tick FIRST X acts first at W's container, then D brings V its A, then L brings W one: the
 * last one set free is the first to act. If X wakes W, then V is the one woken last
 */
const beforeDrops = (name: string, container: "steel-chest" | "car", x: "takes" | "drops" | "absent"): WaitingCell => {
    const [, north, south] = AT[container].places;
    const cell = emptyHand(name, container, [["B", 50]], ({x: at, y}) => ({
        boxes: {H: {x: at + 2, y}, D: {x: at + 4, y}, ...(x !== "absent" && {X: behind(south)})},
        arms: {V: {x: at + 1, y, takes_from: "east", kind: LEGENDARY, stack: 1, filter: "A"},
            D: {x: at + 3, y, takes_from: "east", ...dropsIn(FIRST, RARE), stack: 1, hand: ["A", 1]},
            L: {...filling(north), ...dropsIn(FIRST, NORMAL), stack: 1, hand: ["A", 1]},
            ...(x === "takes" && {X: {...taking(south), kind: LEGENDARY, stack: 1, filter: "B", held: FIRST, once: true}}),
            ...(x === "drops" && {X: {...filling(south), ...dropsIn(FIRST, LEGENDARY), stack: 1, hand: ["C", 1]}})},
    }));
    return {...cell, first: {arm: x === "absent" ? "L" : "X", tick: FIRST}};
};

/** V has its item already */
const chestControl = (name: string, v: Kind, u: number): WaitingCell => ({
    ...emptyHand(name, "steel-chest", [], ({x, y}) => ({boxes: {H: {x: x + 2, y}},
        arms: {V: {x: x + 1, y, takes_from: "east", kind: v, stack: 1, hand: ["A", 1], held: FIRST + u},
            L: {...filling(AT["steel-chest"].places[1]), ...dropsIn(FIRST, LEGENDARY), stack: 1, hand: ["A", 1]}}})),
    first: {arm: "L", tick: FIRST},
});

const YELLOW = {name: "transport-belt", stack: 1} as const, STACKED = {name: "turbo-transport-belt", stack: 4} as const;

export const CELLS: WaitingCell[] = [
    near("near-s0", {a: 1472, w: LEGENDARY, v: NORMAL, u: 0, meet: 11}),
    near("near-s1", {a: 1344, w: LEGENDARY, v: RARE, u: 1, meet: 7}),
    near("near-s2", {a: 1536, w: LEGENDARY, v: NORMAL, u: 2, meet: 13}),
    near("near-after", {a: 1344, w: LEGENDARY, v: LEGENDARY, u: 4, meet: 7}),
    near("far-s0", {a: 1472, w: LEGENDARY, v: NORMAL, u: 0, meet: 11}, {lane: 1}),
    near("far-mid", {a: 1600, w: LEGENDARY, v: NORMAL, u: 4, meet: 15}, {lane: 1}),
    pickPart("pick-part-s0", {a: 1536, w: LEGENDARY, v: NORMAL, u: 0, meet: 11}),
    pickPart("pick-part-mid", {a: 1664, w: LEGENDARY, v: NORMAL, u: 4, meet: 15}),
    otherFirst("near-moves-first", 1, {a: 1728, w: NORMAL, v: PLAIN, u: 7, meet: 41}),
    otherFirst("far-moves-first", 2, {a: 1728, w: NORMAL, v: PLAIN, u: 5, meet: 39}),
    takerUpstream({a: 1728, w: NORMAL, v: PLAIN, u: 5, meet: 39}),
    twoWaiting({a: 1536, w: LEGENDARY, v: NORMAL, u: 2, meet: 13}),
    dropStarts("drop-starts-s0", {put: 12, w: NORMAL, v: PLAIN, u: 0, meet: 34}),
    dropStarts("drop-starts-mid", {put: 16, w: NORMAL, v: PLAIN, u: 4, meet: 38}),
    near("yellow-before", {a: 1472, w: RARE, v: PLAIN, u: -3, meet: 31}, {belt: YELLOW}),
    near("yellow-mid", {a: 1344, w: RARE, v: NORMAL, u: 4, meet: 15}, {belt: YELLOW}),
    near("stacks-of-4-s0", {a: 1472, w: LEGENDARY, v: NORMAL, u: 0, meet: 11}, {belt: STACKED}),
    near("stacks-of-4-mid", {a: 1472, w: LEGENDARY, v: RARE, u: 5, meet: 11}, {belt: STACKED}),
    waitingForRoom("full-s0", {end: 1408, w: LEGENDARY, v: RARE, u: 0, meet: 13}),
    waitingForRoom("full-s1", {end: 1344, w: RARE, v: RARE, u: 1, meet: 14}),
    waitingForRoom("full-s2", {end: 1280, w: LEGENDARY, v: LEGENDARY, u: 2, meet: 9}),
    waitingForRoom("full-s4", {end: 1344, w: LEGENDARY, v: LEGENDARY, u: 4, meet: 11}),
    waitingForRoom("drop-part-s0", {end: 1408, w: LEGENDARY, v: RARE, u: 0, meet: 13}, {part: true}),
    waitingForRoom("drop-part-s4", {end: 1344, w: LEGENDARY, v: LEGENDARY, u: 4, meet: 11}, {part: true}),
    waitingForRoom("other-lane-first", {end: 1280, w: NORMAL, v: NORMAL, u: 8, meet: 31}, {other_first: true}),
    ...(["steel-chest", "car", "tank", "cargo-wagon"] as const).map(states),
    beforeDrops("car-take", "car", "takes"),
    beforeDrops("chest-take", "steel-chest", "takes"),
    beforeDrops("car-no-take", "car", "absent"),
    beforeDrops("chest-other-drop", "steel-chest", "drops"),
    chestControl("chest-before", RARE, -1),
    chestControl("chest-after", LEGENDARY, 2),
    movingBelt({a: 2944, w: LEGENDARY, v: NORMAL, u: -1, meet: 10}),
];

export interface WaitingRun {name: string; end: number; items: typeof ITEMS; cells: WaitingCell[]}

const timed = (cell: WaitingCell): WaitingCell => cell.belt === undefined ? cell : {...cell,
    arms: Object.fromEntries(Object.entries(cell.arms).map(([id, arm]) => [id, {...arm, held: arm.held ?? AT_BELTS}]))};
/** The same cell with W alone: it shows when W comes to the place of the contest */
const withoutRivals = (cell: WaitingCell): WaitingCell => {
    const rivals = cell.contests.map(({v}) => v);
    return {...cell, arms: Object.fromEntries(Object.entries(cell.arms).filter(([id]) => !rivals.includes(id)))};
};

const END = FIRST + 120;
export const GAME: WaitingRun = {name: "waiting", end: END, items: ITEMS, cells: CELLS.map(timed)};
export const SETUP: WaitingRun = {name: "setup", end: END, items: ITEMS, cells: CELLS.map(cell => withoutRivals(timed(cell)))};
