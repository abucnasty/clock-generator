/** The cells of the drills that drop onto a turbo belt (probe.lua). Updates count from 1, the first after the build is placed. */
export type DrillType = "electric-mining-drill" | "big-mining-drill";
export type Side = "left" | "right" | "behind" | "ahead";
export type BeltDirection = "north" | "east" | "south" | "west";
type Module = [name: string, quality: string, count: number];

export interface PlacedDrill {
    type: DrillType;
    /** The tile of the belt it drops onto, the first is 1 */
    tile: number;
    /** Where it stands, seen along the belt's travel: `behind` drops along the travel, `ahead` against it */
    side: Side;
    modules?: Module[];
    /** The modules of 4 legendary beacons at the drill's back */
    beacons?: Module[];
}

export interface BeltCell {
    name: string;
    direction: BeltDirection;
    tiles: number;
    ore: "stone" | "scrap";
    /** Ore in each of the 9 tiles under a drill */
    ore_amount: number;
    /** Most items in a stack on a belt: the force's research */
    capacity: 1 | 2 | 3 | 4;
    /** The force's mining productivity: 399.9 is +39,990% */
    productivity: number;
    drills: PlacedDrill[];
    ticks: number;
    /** The updates before which the end of the belt is emptied, [first, last] */
    open: [number, number][];
    /** What is emptied: the last two tiles, or only a stack that stands at the very end */
    drain: "tiles" | "end";
    /** Single items on the right lane from the belt's start: one every `every` updates in the first `length` of each `period` */
    feed?: {every: number; length: number; period: number};
    /** The updates in which a circuit condition holds the belt */
    frozen?: [number, number][];
}

export interface BeltGame {name: string; cells: BeltCell[]}

/** The schedule of the first recording of a drill on a belt: open, shut until the drill has stopped, open again */
const SLOW = {ticks: 7200, open: [[1, 1800], [5401, 7200]] as [number, number][]};
const FAST = {ticks: 1500, open: [[1, 600], [1101, 1500]] as [number, number][]};
const BASE = {direction: "east", tiles: 6, ore: "stone", ore_amount: 4_000_000_000, capacity: 4, productivity: 0, drain: "tiles", ...SLOW} as const;
/** +39,990%: a drill always has more ready than it can place */
const PLENTY = 399.9;

const TYPES: DrillType[] = ["electric-mining-drill", "big-mining-drill"];
const SIDES: Side[] = ["left", "right", "behind", "ahead"];
const short = (type: DrillType) => type === "big-mining-drill" ? "big" : "electric";

const CONTROL: BeltCell = {...BASE, name: "control", ore_amount: 1_000_000, drills: [{type: "big-mining-drill", tile: 2, side: "right"}]};

function facing(direction: BeltDirection, type: DrillType, side: Side, rate: "plain" | "plenty"): BeltCell {
    const tile = side === "behind" ? 1 : side === "ahead" ? BASE.tiles : 2;
    return {...BASE, ...(rate === "plenty" ? {...FAST, productivity: PLENTY} : SLOW), name: `${short(type)}-${side}-${direction}-${rate}`, direction,
        drain: side === "ahead" ? "end" : "tiles", drills: [{type, tile, side}]};
}

/** Drills shoulder to shoulder from the start of the belt, at a productivity that together overfills their lane */
function row(type: DrillType, sides: Side[], count: number): BeltCell {
    const size = type === "big-mining-drill" ? 5 : 3, first = (size + 1) / 2;
    const drills = Array.from({length: count}, (_, i) => sides.map((side): PlacedDrill => ({type, side, tile: first + i * size}))).flat();
    return {...BASE, ...FAST, name: `${short(type)}-row-${sides.join("-")}`, tiles: count * size + 2, drills,
        // 8 single items a second a drill (30 fill a lane), or 25 in stacks (120 fill it)
        productivity: type === "big-mining-drill" ? 9 : 15};
}

/** A drill onto tile 4 behind passing single items of its ore on the same lane */
function behindSingles(type: DrillType, rate: "plain" | "plenty", label: string, feed: BeltCell["feed"]): BeltCell {
    return {...BASE, ...(rate === "plenty" ? {...FAST, productivity: PLENTY} : SLOW), name: `${short(type)}-singles-${label}-${rate}`, tiles: 8, feed,
        drills: [{type, tile: 4, side: "right"}]};
}
const every = (n: number) => ({every: n, length: n, period: n});

/** A circuit holds the empty belt, lets it go, and holds it again with its stacks on it */
function frozen(type: DrillType, rate: "plain" | "plenty"): BeltCell {
    return {...BASE, ...FAST, name: `${short(type)}-frozen-${rate}`, productivity: rate === "plenty" ? PLENTY : 0, open: [[301, 1500]],
        frozen: [[1, 300], [901, 1200]], drills: [{type, tile: 2, side: "right"}]};
}

/** A big drill on scrap whose mining bar makes 92.5 items a second: 1 or 2 a tick */
function scrap(name: string, productivity: number): BeltCell {
    return {...BASE, name, ore: "scrap", productivity, ticks: 2400, open: [[1, 600], [1801, 2400]],
        drills: [{type: "big-mining-drill", tile: 2, side: "right", modules: [["speed-module-3", "legendary", 4]], beacons: [["speed-module-3", "legendary", 8]]}]};
}

export const BELT_GAMES: BeltGame[] = [
    {name: "control", cells: [CONTROL]},
    {name: "facing", cells: TYPES.flatMap(type => SIDES.flatMap(side => (["plain", "plenty"] as const).map(rate => facing("east", type, side, rate))))},
    {name: "facing-turned", cells: (["north", "south", "west"] as const).flatMap(direction =>
        TYPES.flatMap(type => SIDES.map(side => facing(direction, type, side, "plenty"))))},
    {name: "traffic", cells: [
        ...TYPES.flatMap(type => [row(type, ["right"], 6), row(type, ["left", "right"], 3)]),
        ...[2, 3, 4, 5, 6, 8].map(n => behindSingles("big-mining-drill", "plenty", `every-${n}`, every(n))),
        behindSingles("big-mining-drill", "plenty", "bursts", {every: 2, length: 20, period: 30}),
        ...[2, 3, 4, 8].map(n => behindSingles("big-mining-drill", "plain", `every-${n}`, every(n))),
        behindSingles("big-mining-drill", "plain", "bursts", {every: 2, length: 20, period: 30}),
        ...[2, 3, 4, 8].map(n => behindSingles("electric-mining-drill", "plenty", `every-${n}`, every(n))),
        ...TYPES.flatMap(type => [frozen(type, "plain"), frozen(type, "plenty")]),
    ]},
    {name: "more-than-a-stack", cells: [scrap("scrap-92.5", 0), scrap("scrap-185", 1), scrap("scrap-370", 3)]},
    {name: "capacity", cells: ([1, 2, 3] as const).flatMap(capacity => (["plain", "plenty"] as const).map((rate): BeltCell => ({
        ...facing("east", "big-mining-drill", "right", rate), name: `big-capacity-${capacity}-${rate}`, capacity})))},
];
