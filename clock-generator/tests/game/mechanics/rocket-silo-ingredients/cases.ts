/** The three ingredients of a rocket part with their stack sizes; a craft takes one of each and 3 s at speed 1 */
export const STACKS = {"rocket-fuel": 20, "low-density-structure": 50, "processing-unit": 100} as const;
export type Ingredient = keyof typeof STACKS;
export const INGREDIENTS = Object.keys(STACKS) as Ingredient[];

type Quality = "normal" | "uncommon" | "rare" | "epic" | "legendary";
interface Modules {name: string; quality: Quality; count: number}
export type Side = "north" | "west" | "east";

/** Inserters on one side of the silo, each before its own chest or all before one belt that starts in a loader */
export interface Feed {
    side: Side;
    item: Ingredient | "iron-plate";
    inserters: number;
    source: "chest" | "moving-belt" | "standing-belt";
    /** The source is empty until SOURCE_ON */
    late?: boolean;
    /** The hand the script gives each inserter at SOURCE_ON */
    hand?: number;
    /** The inserters are built in this order of their places */
    build_order?: number[];
}

/** One silo with what feeds it */
export interface SiloCase {
    name: string;
    quality: Quality;
    modules: Modules[];
    beacons?: {count: number; modules: Modules[]};
    /** The crafting speed calculated from quality, modules and beacons: the probe stops when the game says another */
    speed: number;
    /** Rocket part productivity of the silo's force */
    productivity?: number;
    /** Each ingredient in the slots at the start */
    stock?: number;
    /** The script gives each ingredient, this many in all: 100 are both rockets without productivity */
    scripted?: number;
    /** What the script puts in the slots at SOURCE_ON; "full" is as much as goes in */
    slots?: Partial<Record<Ingredient, number>> | "full";
    /** The script empties the slots at EMPTY_AT and wakes two inserters at WAKE_AT */
    wake?: boolean;
    /** The script fills the cargo with iron plates up to the weight limit one tick after SOURCE_ON, when the hands are full */
    full_cargo?: boolean;
    feeds: Feed[];
}

/** The late sources get their items in this tick, when the fast silos have made both rockets */
export const SOURCE_ON = 3000;
/** A legendary stack inserter with the save's research */
export const HAND = 16;

type SpeedKey = "1" | "2" | "2.5" | "2.57" | "2.574" | "5.14" | "5.148" | "7.714" | "7.725" | "7.8" | "10.275" | "10.3";
const speedModule = (tier: 1 | 2 | 3, quality: Quality, count = 1): Modules => ({name: tier === 1 ? "speed-module" : `speed-module-${tier}`, quality, count});
/** The silos by speed. 2.57 and 2.574, 5.14 and 5.148, 7.714 and 7.725, 10.275 and 10.3 stand on both sides of a step of the limit */
const SILOS: Record<SpeedKey, Pick<SiloCase, "quality" | "modules" | "beacons">> = {
    "1": {quality: "normal", modules: []},
    "2": {quality: "normal", modules: [speedModule(3, "normal", 2)]},
    "2.5": {quality: "legendary", modules: []},
    "2.57": {quality: "normal", modules: [speedModule(1, "rare"), speedModule(3, "legendary")]},
    "2.574": {quality: "uncommon", modules: [speedModule(1, "legendary"), speedModule(2, "rare")]},
    "5.14": {quality: "normal", modules: [speedModule(2, "uncommon"), speedModule(3, "legendary", 3)]},
    "5.148": {quality: "uncommon", modules: [speedModule(2, "epic", 3), speedModule(3, "legendary")]},
    "7.714": {quality: "epic", modules: [speedModule(1, "uncommon"), speedModule(2, "normal"), speedModule(3, "legendary", 2)]},
    "7.725": {quality: "legendary", modules: [speedModule(2, "epic", 2), speedModule(3, "epic")]},
    // two beacons give 1.5 x 0.7071 of what their four modules say: +212%
    "7.8": {quality: "legendary", modules: [], beacons: {count: 2, modules: [speedModule(3, "normal", 2)]}},
    "10.275": {quality: "legendary", modules: [speedModule(1, "uncommon"), speedModule(3, "epic", 3)]},
    "10.3": {quality: "legendary", modules: [speedModule(1, "rare"), speedModule(2, "normal"), speedModule(3, "legendary", 2)]},
};

/** The insertion limit of each speed, calculated before the run: 1.166 x speed / 3 s, rounded up, plus 1, at least 2 */
export const PREDICTED_LIMITS: Record<SpeedKey, number> = {
    "1": 2, "2": 2, "2.5": 2, "2.57": 2, "2.574": 3, "5.14": 3, "5.148": 4, "7.714": 4, "7.725": 5, "7.8": 5, "10.275": 5, "10.3": 6,
};
export const SPEEDS = Object.keys(PREDICTED_LIMITS) as SpeedKey[];

const silo = (speed: SpeedKey) => ({...SILOS[speed], speed: Number(speed)});
const SIDES: Record<Ingredient, Side> = {"rocket-fuel": "north", "low-density-structure": "west", "processing-unit": "east"};
const chests = (inserters: number, more: Partial<Feed> = {}): Feed[] =>
    INGREDIENTS.map(item => ({side: SIDES[item], item, inserters, source: "chest", ...more}));
/** A crafting silo that starts two above the limit, so that its inserters first wait and then start by themselves */
const crafting = (speed: SpeedKey, inserters: number, name: string, more: Partial<SiloCase> = {}): SiloCase =>
    ({name, ...silo(speed), stock: PREDICTED_LIMITS[speed] + 2, feeds: chests(inserters), ...more});
/** A silo that has made both rockets with what the script gave, exactly enough for them */
const done = (name: string, feeds: Feed[], more: Partial<SiloCase> = {}): SiloCase => ({name, ...silo("10.3"), scripted: 100, feeds, ...more});
const belt = (source: "moving-belt" | "standing-belt", item: Feed["item"], inserters: number, hand?: number): Feed =>
    ({side: "north", item, inserters, source, late: true, ...(hand !== undefined && {hand})});

export const FOUR_SPEEDS: SpeedKey[] = ["1", "2.574", "5.148", "7.725", "10.3"];
export const NINE_SPEEDS: SpeedKey[] = ["1", "5.148", "10.3"];
/** The places from one end of the row to the other, in the order in which the inserters are built */
export const MIXED_ORDER = [5, 2, 8, 1, 9, 4, 7, 3, 6];

export const CASES: SiloCase[] = [
    ...SPEEDS.map(speed => crafting(speed, 1, `one-${speed}`)),
    crafting("10.3", 1, "one-productivity", {productivity: 3}),
    crafting("5.148", 1, "one-belt", {feeds: chests(1).map(feed => feed.item === "rocket-fuel" ? {...feed, source: "moving-belt"} : feed)}),
    ...FOUR_SPEEDS.map(speed => crafting(speed, 4, `four-${speed}`)),
    ...NINE_SPEEDS.map(speed => crafting(speed, 9, `nine-${speed}`)),
    crafting("5.148", 9, "nine-mixed-order", {feeds: chests(9, {build_order: MIXED_ORDER})}),
    // both rockets done, slots empty or with a part of a craft's ingredients
    done("done-empty-chest", chests(1, {late: true})),
    done("done-empty-moving-belt", [belt("moving-belt", "rocket-fuel", 9)]),
    done("done-empty-standing-belt", [belt("standing-belt", "rocket-fuel", 9)]),
    done("done-one-fuel", chests(1, {late: true}), {slots: {"rocket-fuel": 1}}),
    done("done-part", chests(1, {late: true}), {slots: {"rocket-fuel": 5, "processing-unit": 6}}),
    // both rockets done, slots full, hands of 16
    done("full-moving-belt", [belt("moving-belt", "rocket-fuel", 4, HAND)], {slots: "full"}),
    done("full-standing-belt", [belt("standing-belt", "rocket-fuel", 4, HAND)], {slots: "full"}),
    // cargo that the inserters fill with iron plates up to the weight limit
    done("cargo-moving-belt", [belt("moving-belt", "iron-plate", 4)]),
    done("cargo-standing-belt", [belt("standing-belt", "iron-plate", 4)]),
    {name: "cargo-no-rocket", ...silo("1"), feeds: [belt("moving-belt", "iron-plate", 4)]},
];

/** The second run: what the first left open at silos that have made both rockets, or all but one part of them */
export const DONE_CASES: SiloCase[] = [
    // a pair that differs only in the last part
    done("both-made", chests(1, {late: true}), {wake: true}),
    done("one-part-missing", chests(1, {late: true}), {scripted: 99, wake: true}),
    // hands that already hold ingredients, at empty slots
    done("both-made-full-hands", chests(1, {late: true, hand: HAND})),
    done("full-cargo-moving-belt", [belt("moving-belt", "iron-plate", 4, HAND)], {full_cargo: true}),
    done("full-cargo-standing-belt", [belt("standing-belt", "iron-plate", 4, HAND)], {full_cargo: true}),
    {name: "full-cargo-no-rocket", ...silo("1"), full_cargo: true, feeds: [belt("moving-belt", "iron-plate", 4, HAND)]},
];
/** In a silo with `wake` the script empties the slots in the first tick; in the second it switches the inserter for fuel off
 * for one tick and builds the one for low density structures anew, so that neither can be asleep */
export const EMPTY_AT = 3700;
export const WAKE_AT = 3800;

/** The game runs, one recording each */
export const RUNS = [
    {name: "ingredients", cases: CASES, ticks: 7200},
    {name: "done-silos", cases: DONE_CASES, ticks: 4400},
] as const;
export type RunName = (typeof RUNS)[number]["name"];
