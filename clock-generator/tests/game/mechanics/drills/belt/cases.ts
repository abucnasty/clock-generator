/** The cells of the drills that drop onto a turbo belt (probe.lua). Updates count from 1, the first after the build is placed. */
export type DrillType = "burner-mining-drill" | "electric-mining-drill" | "big-mining-drill";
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
    /** Built at the place of the drill before it, on the same ore: only a script can */
    on_top?: boolean;
}

/** A legendary stack inserter left of the first tile, across from a drill right of it, with a chest behind it */
export interface PlacedArm {
    /** `drops`: iron plates from its chest onto the drill's lane. `takes`: the drill's ore from the belt, its only filter */
    job: "drops" | "takes";
    /** Before or after the cell's drills */
    built: "first" | "last";
    /** Two stacks of iron plates stand at the end of the belt, so the only room for the drill is at its drop spot */
    plates?: boolean;
}

export interface BeltCell {
    name: string;
    direction: BeltDirection;
    tiles: number;
    ore: "stone" | "scrap";
    /** Ore in each of the 9 tiles under a drill, of the 4 under a burner drill */
    ore_amount: number;
    /** The ore of the first tiles instead, with none in the others */
    ore_amounts?: number[];
    /** Most items in a stack on a belt: the force's research */
    capacity: 1 | 2 | 3 | 4;
    /** The force's mining productivity: 399.9 is +39,990% */
    productivity: number;
    drills: PlacedDrill[];
    arm?: PlacedArm;
    ticks: number;
    /** The updates before which the end of the belt is emptied, [first, last] */
    open: [number, number][];
    /** What is emptied: the last two tiles, or only a stack that stands at the very end */
    drain: "tiles" | "end";
    /** Single items on the right lane: one every `every` updates in the first `length` of each `period`, at the belt's start or `at` / 256 tiles from it */
    feed?: {every: number; length: number; period: number; at?: number};
    /** The updates in which a circuit condition holds the belt */
    frozen?: [number, number][];
    /** The updates in which the drills' circuit condition is taken away */
    off?: [number, number][];
    /** The belt is built after its drills: before this update + 1, or 0 for right after them */
    belt_after?: number;
    /** Log which neighbouring belts the game holds as one transport line */
    joins?: boolean;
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
const short = (type: DrillType) => type.replace("-mining-drill", "");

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

const BURNER_DRILL: DrillType = "burner-mining-drill";
const BURNER: BeltCell[] = [
    ...SIDES.flatMap(side => (["plain", "plenty"] as const).map(rate => facing("east", BURNER_DRILL, side, rate))),
    ...(["north", "south", "west"] as const).flatMap(direction => SIDES.map(side => facing(direction, BURNER_DRILL, side, "plenty"))),
    ...[2, 3, 4, 8].map(n => behindSingles(BURNER_DRILL, "plenty", `every-${n}`, every(n))),
    frozen(BURNER_DRILL, "plenty"),
];

/** A drill whose ore runs out. `shut`: the belt is emptied only from update 1101, long after the last ore */
function runsOut(type: DrillType, label: string, ore_amounts: number[], productivity: number, shut = false): BeltCell {
    return {...BASE, ...FAST, name: `${short(type)}-out-${label}`, ore_amounts, productivity, open: shut ? [[1101, 1500]] : [[1, 1500]],
        drills: [{type, tile: 2, side: "right"}]};
}
const RUNS_OUT: BeltCell[] = [
    // the big drill mines more than one item an ore: several amounts, so that some leave a part of a stack
    ...[1, 2, 3, 4, 5, 6, 7, 8].map(n => runsOut("big-mining-drill", `${n}`, [n], 0)),
    ...[[1, 1, 1], [2, 1, 2], [1, 2, 1, 1]].map(ores => runsOut("big-mining-drill", `tiles-${ores.join("-")}`, ores, 0)),
    // more than a stack is held when the last ore is mined: 10 items an ore
    ...[1, 2, 3].map(n => runsOut("big-mining-drill", `${n}-times-10`, [n], 9)),
    ...[1, 2, 3].map(n => runsOut("big-mining-drill", `${n}-plenty-shut`, [n], 49.5, true)),
    ...[1, 3, 5].map(n => runsOut("electric-mining-drill", `${n}`, [n], 0)),
    runsOut("electric-mining-drill", "2-half", [2], 0.5),
    ...[1, 2].map(n => runsOut("electric-mining-drill", `${n}-times-10`, [n], 9)),
    runsOut("electric-mining-drill", "2-plenty-shut", [2], 49.5, true),
    // the last ore is mined while single items pass without a gap, for the first 300 updates
    ...([["big-mining-drill", 2], ["electric-mining-drill", 1]] as const).map(([type, n]): BeltCell => ({...runsOut(type, `${n}-behind-singles`, [n], 0),
        tiles: 8, feed: {every: 2, length: 300, period: 3000}, drills: [{type, tile: 4, side: "right"}]})),
];

/** Switched off while it holds part of a stack or full drops, and while it waits on a shut belt */
const OFF: BeltCell[] = [BURNER_DRILL, ...TYPES].flatMap(type => {
    // the update whose row shows the first drop without bonuses
    const first = type === "big-mining-drill" ? 99 : type === "electric-mining-drill" ? 123 : 243;
    const drills: PlacedDrill[] = [{type, tile: 2, side: "right"}];
    return [
        {...BASE, ...FAST, name: `${short(type)}-off-plenty`, productivity: PLENTY, drills, off: [[200, 300], [700, 800], [1050, 1200]]},
        // still shut when it is on again, then opened while it is off
        {...BASE, name: `${short(type)}-off-plain`, drills, ticks: 7500, open: [[1, 1800], [6001, 7500]], off: [[250, 400], [5300, 5500], [5900, 6100]]},
        // around the update in which the first drop is ready
        ...[-5, -4, -3, -2, -1, 0].map((step): BeltCell => ({...BASE, name: `${short(type)}-off-at-${first + step}`, ticks: 700, open: [[1, 700]],
            drills, off: [[first + step, first + step + 99]]})),
    ] as BeltCell[];
});

/** Two drills onto one tile and lane, in both build orders. Two drills on one side of a tile do not fit, so their spots differ */
const SAME_TILE: BeltCell[] = ([
    ["burner-right-behind", 6, 1, [BURNER_DRILL, "right"], [BURNER_DRILL, "behind"]],
    ["burner-right-ahead", 6, 6, [BURNER_DRILL, "right"], [BURNER_DRILL, "ahead"]],
    ["electric-right-burner-ahead", 6, 6, ["electric-mining-drill", "right"], [BURNER_DRILL, "ahead"]],
    ["big-right-burner-ahead", 6, 6, ["big-mining-drill", "right"], [BURNER_DRILL, "ahead"]],
    ["electric-behind-ahead", 1, 1, ["electric-mining-drill", "behind"], ["electric-mining-drill", "ahead"]],
    ["big-behind-ahead", 1, 1, ["big-mining-drill", "behind"], ["big-mining-drill", "ahead"]],
] as [string, number, number, [DrillType, Side], [DrillType, Side]][]).flatMap(([name, tiles, tile, one, two]) =>
    (["plain", "plenty"] as const).flatMap(rate => [[one, two], [two, one]].map((order, at): BeltCell => ({
        ...BASE, ...(rate === "plenty" ? {...FAST, productivity: PLENTY} : SLOW), name: `${name}-${rate}${at ? "-reversed" : ""}`, tiles, drain: "end",
        drills: order.map(([type, side]) => ({type, side, tile}))})))).concat(TYPES.flatMap(type => (["plain", "plenty"] as const).map((rate): BeltCell => ({
    ...BASE, ...(rate === "plenty" ? {...FAST, productivity: PLENTY} : SLOW), name: `${short(type)}-on-top-${rate}`,
    drills: [{type, tile: 2, side: "right"}, {type, tile: 2, side: "right", on_top: true}]}))));

const BELT_AFTER: BeltCell[] = [BURNER_DRILL, ...TYPES].flatMap(type => ([["plain", 0], ["plenty", 0], ["plain", 400], ["plenty", 100]] as const)
    .map(([rate, belt_after]): BeltCell => ({...facing("east", type, "right", rate), name: `${short(type)}-belt-after-${belt_after}-${rate}`, belt_after})));

/** Module-3s and mining productivity whose two bars fill in one update now and then: one more item is ready than a single drop takes */
function bothBars(type: DrillType, capacity: BeltCell["capacity"], speed: number, prod: number, quality: string, productivity: number): BeltCell {
    return {...BASE, name: `${short(type)}-capacity-${capacity}-${quality}-speed-${speed}-prod-${prod}-research-${Math.round(productivity * 100)}`,
        capacity, productivity, ticks: 2400, open: [[1, 2400]], drills: [{type, tile: 2, side: "right",
            modules: ([["speed-module-3", quality, speed], ["productivity-module-3", quality, prod]] as Module[]).filter(([, , count]) => count)}]};
}
const BOTH_BARS: BeltCell[] = [
    bothBars("electric-mining-drill", 1, 1, 2, "normal", 0.3),
    bothBars("electric-mining-drill", 1, 2, 1, "normal", 0.1),
    bothBars("electric-mining-drill", 1, 2, 1, "legendary", 0.5),
    bothBars("big-mining-drill", 1, 0, 4, "normal", 0),
    bothBars("big-mining-drill", 1, 2, 2, "normal", 0.1),
    bothBars("big-mining-drill", 1, 1, 3, "legendary", 0.5),
    bothBars("big-mining-drill", 4, 2, 2, "normal", 0.3),
];

/**
 * A burner drill right of the belt drops 167/256 into its tile, near enough to the next belt that a stack up to 6/256 past the border moves
 * its landing back. Single items every 8 updates pass there, and a drop about every 9 updates meets them at every distance
 */
const NEXT_BELT: BeltCell[] = [3, 4, 5, 6].flatMap(tile => [1, 3, 6].map((past): BeltCell => ({...BASE, name: `burner-tile-${tile}-singles-${past}-past`,
    tiles: 8, productivity: 26, ticks: 1500, open: [[1, 1500]], feed: {...every(8), at: 32 + past}, joins: true, drills: [{type: BURNER_DRILL, tile, side: "right"}]})));

/** One update of emptying takes one stack off the end of a full belt, so the stacks behind it move up and make one place */
const placesEvery = (first: number, gap: number, count: number): [number, number][] =>
    Array.from({length: count}, (_, i) => [first + i * gap, first + i * gap]);

/**
 * An inserter and a drill with plenty that want one place of a one-tile belt in the same update, and an inserter that takes the stack
 * the drill waits for, each with the drill built first and last
 */
const WITH_INSERTER: BeltCell[] = (["last", "first"] as const).flatMap(built => {
    const cell = (type: DrillType, label: string, rest: Partial<BeltCell> & {arm: PlacedArm}): BeltCell => ({...BASE, tiles: 1, drain: "end", productivity: PLENTY,
        drills: [{type, tile: 1, side: "right"}], ...rest, name: `${short(type)}-${label}-drill-${built === "last" ? "first" : "last"}`} as BeltCell);
    return [
        ...TYPES.flatMap(type => [
            // a place every 60 updates, then places without a pause
            cell(type, "inserter-drops", {arm: {job: "drops", built}, ticks: 1600, open: [...placesEvery(300, 60, 12), [1201, 1500]]}),
            cell(type, "inserter-takes", {arm: {job: "takes", built, plates: true}, ticks: 600, open: []}),
        ]),
        // a circuit holds the belt: the drill's stack stands at its spot with nothing ahead of it
        cell("big-mining-drill", "inserter-takes-held", {arm: {job: "takes", built}, ticks: 600, open: [], frozen: [[1, 600]]}),
    ];
});

/** Two drills at one place that both wait on a shut belt, again and again, for one or two places at a time */
const WAIT_IN_TURN: BeltCell[] = TYPES.flatMap(type => [[1, 200, 12], [2, 400, 8]].map(([places, gap, count]): BeltCell => ({...BASE, tiles: 1, drain: "end",
    name: `${short(type)}-on-top-${places}-at-a-time`, ticks: 1000 + gap * count, open: placesEvery(1000, gap, count).map(([from]) => [from, from + 2 * (places - 1)]),
    drills: [{type, tile: 1, side: "right"}, {type, tile: 1, side: "right", on_top: true}]})));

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
    {name: "burner", cells: BURNER},
    {name: "ore-runs-out", cells: RUNS_OUT},
    {name: "switched-off", cells: OFF},
    {name: "same-tile", cells: SAME_TILE},
    {name: "belt-after-drill", cells: BELT_AFTER},
    {name: "both-bars", cells: BOTH_BARS},
    {name: "next-belt", cells: NEXT_BELT},
    {name: "capacity", cells: ([1, 2, 3] as const).flatMap(capacity => (["plain", "plenty"] as const).map((rate): BeltCell => ({
        ...facing("east", "big-mining-drill", "right", rate), name: `big-capacity-${capacity}-${rate}`, capacity})))},
    {name: "same-update", cells: [CONTROL, ...WITH_INSERTER, ...WAIT_IN_TURN]},
];
