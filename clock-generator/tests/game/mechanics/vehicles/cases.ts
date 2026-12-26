/** What a slot holds at the start: [slot, item, count] */
export type SlotContent = [slot: number, item: string, count: number];

/** A part of a cell (probe.lua says what each does with its fields); places are from the cell's own origin */
export type Part = { id: string } & (
    | { kind: "wagon"; x: number; y: number; open?: number; filters?: [slot: number, item: string][]; contents?: SlotContent[] }
    | { kind: "vehicle"; name: "car" | "tank"; x: number; y: number; orientation?: number; contents?: SlotContent[]; fuel?: SlotContent[]; ammo?: SlotContent[]; early?: true }
    | { kind: "drill"; name: string; x: number; y: number; item: string; modules: string[]; productivity: number }
    | { kind: "chest"; x: number; y: number; contents?: [item: string, count: number][] }
    | { kind: "inserter"; name: string; quality?: string; x: number; y: number }
    | { kind: "loader"; name: string; type: "input" | "output"; x: number; y: number }
    | { kind: "belt"; name: string; direction: "north" | "east"; tiles: [x: number, y: number][]; feed?: { item: string; stack: number }; drain?: boolean }
);

/** A small build of its own, logged every tick */
export interface Cell { name: string; parts: Part[] }

/** One game run: cells side by side */
export interface VehicleRun { name: string; ticks: number; cells: Cell[] }

/** The tick in which chests, wagons and vehicles get their contents, long after the power has come on */
export const START = 20;

type Arm = { name: string; quality?: string };
const STACK: Arm = {name: "stack-inserter", quality: "legendary"};

const slotsOf = (item: string, count: number, from: number, to: number): SlotContent[] =>
    Array.from({length: to - from + 1}, (_, index) => [from + index, item, count]);

/** An inserter from a chest into what stands at x 0 */
const fill = (contents: [string, number][], arm = STACK, y = 0.5, x = -1.5, id = "in"): Part[] => [
    {id, kind: "inserter", ...arm, x, y}, {id: `${id}_chest`, kind: "chest", x: x - 1, y, contents}];

/** An inserter from what stands at x 0 into a chest */
const empty = (arm = STACK, y = 0.5, x = 1.5, id = "out"): Part[] => [
    {id, kind: "inserter", ...arm, x, y}, {id: `${id}_chest`, kind: "chest", x: x + 1, y}];

const wagon = (more: Partial<Extract<Part, { kind: "wagon" }>> = {}): Part => ({id: "wagon", kind: "wagon", x: 0, y: 0, ...more});
const vehicle = (name: "car" | "tank", more: Partial<Extract<Part, { kind: "vehicle" }>> = {}): Part => ({id: name, kind: "vehicle", name, x: 0, y: 0, ...more});

const eastward = (from: number, to: number, y: number): [number, number][] => Array.from({length: to - from + 1}, (_, index) => [from + index, y]);
const PLAIN: Arm = {name: "inserter"};
const northward = (x: number, from = 20.5, to = -20.5): [number, number][] => Array.from({length: from - to + 1}, (_, index) => [x, from - index]);

/** A belt kept full by the script and a loader that fills what stands at x 0 */
const loaderIn = (tier: string, item = "iron-plate", stack = 1, y = 0.5, n = ""): Part[] => [
    {id: `supply${n}`, kind: "belt", name: `${tier}transport-belt`, direction: "east", tiles: eastward(-5.5, -3.5, y), feed: {item, stack}},
    {id: `in${n}`, kind: "loader", name: `${tier}loader`, type: "input", x: -2, y}];

/** A loader that empties what stands at x 0 onto a belt that the script keeps clear */
const loaderOut = (tier: string, y = 0.5): Part[] => [
    {id: "out", kind: "loader", name: `${tier}loader`, type: "output", x: 2, y},
    {id: "away", kind: "belt", name: `${tier}transport-belt`, direction: "east", tiles: eastward(3.5, 5.5, y), drain: true}];

type Tier = "" | "fast-" | "express-" | "turbo-";
const northBelt = (tier: Tier, x = -0.5, from = 20.5, to = -20.5, id = "belt"): Part =>
    ({id, kind: "belt", name: `${tier}transport-belt`, direction: "north", tiles: northward(x, from, to)});

const COPPER_LOAD = slotsOf("copper-plate", 100, 1, 10);

/** A vehicle that rides past a filling and then an emptying inserter, with one empty tile between the belt and each of them */
const pastGap = (name: "car" | "tank", tier: Tier, arm = STACK, more: Partial<Extract<Part, { kind: "vehicle" }>> = {}): Part[] => [
    northBelt(tier), vehicle(name, {x: -0.5, y: 16, contents: COPPER_LOAD, ...more}),
    ...fill([["iron-plate", 2000]], arm, 4.5, -2.5), ...empty(arm, -6.5, 1.5)];

/** One case of each kind */
const one_of_each: VehicleRun = {
    name: "one-of-each", ticks: 600, cells: [
        {name: "bar-fill", parts: [wagon({open: 1}), ...fill([["iron-plate", 2000]])]},
        {name: "bar-empty", parts: [wagon({open: 1, contents: [[1, "iron-plate", 50], [2, "copper-plate", 100], [3, "copper-plate", 100]]}), ...empty()]},
        {name: "coal-into-empty-car", parts: [vehicle("car"), ...fill([["coal", 2000]])]},
        {name: "coal-out-of-car", parts: [vehicle("car", {contents: [[1, "coal", 50], [2, "coal", 50]], fuel: [[1, "coal", 50]]}), ...empty()]},
        {name: "magazines-into-empty-car", parts: [vehicle("car"), ...fill([["firearm-magazine", 1000]])]},
        {name: "loader-fills", parts: [wagon(), ...loaderIn("turbo-")]},
        {name: "loader-empties", parts: [wagon({contents: slotsOf("iron-plate", 100, 1, 40)}), ...loaderOut("turbo-")]},
        // the inserters' drop and pickup places lie on the belt
        {name: "car-past-belt-side", parts: [northBelt("turbo-"), vehicle("car", {x: -0.5, y: 16, contents: COPPER_LOAD}),
            ...fill([["iron-plate", 2000]], STACK, 4.5), ...empty(STACK, -6.5, 0.5)]},
        // one empty tile between the belt and each inserter: they reach the vehicle's edge and never the belt
        {name: "car-past-gap", parts: pastGap("car", "turbo-")},
        {name: "tank-past-gap", parts: pastGap("tank", "turbo-")},
        {name: "tank-on-two-belts", parts: [northBelt("turbo-", -0.5, 20.5, -20.5, "belt1"), northBelt("turbo-", 0.5, 20.5, -20.5, "belt2"),
            vehicle("tank", {y: 16, contents: COPPER_LOAD}), ...fill([["iron-plate", 2000]], STACK, 4.5), ...empty(STACK, -6.5)]},
    ],
};

/** The red bar, and the fuel and ammunition slots, in more states */
const wagon_and_fuel: VehicleRun = {
    name: "wagon-and-fuel", ticks: 700, cells: [
        {name: "bar-fill-plain", parts: [wagon({open: 1, contents: [[1, "iron-plate", 94]]}), ...fill([["iron-plate", 200]], PLAIN)]},
        // the open slot is full, and a slot behind the bar has room beside the same item
        {name: "bar-room-behind", parts: [wagon({open: 1, contents: [[1, "iron-plate", 100], [2, "iron-plate", 50]]}), ...fill([["iron-plate", 200]])]},
        {name: "bar-filter-behind", parts: [wagon({open: 1, filters: [[1, "copper-plate"], [2, "iron-plate"]]}), ...fill([["iron-plate", 200]])]},
        {name: "bar-no-slot-open", parts: [wagon({open: 0}), ...fill([["iron-plate", 200]])]},
        {name: "bar-fill-and-empty", parts: [wagon({open: 1, contents: [[5, "copper-plate", 96]]}), ...fill([["iron-plate", 2000]]), ...empty()]},
        {name: "bar-empty-plain", parts: [wagon({open: 1, contents: [[1, "iron-plate", 8], [2, "copper-plate", 10], [3, "copper-plate", 10]]}), ...empty(PLAIN)]},
        {name: "coal-into-full-fuel", parts: [vehicle("car", {fuel: [[1, "coal", 50]]}), ...fill([["coal", 400]])]},
        {name: "coal-into-part-fuel", parts: [vehicle("car", {fuel: [[1, "coal", 40]], contents: [[1, "coal", 30]]}), ...fill([["coal", 400]])]},
        // nothing beside it: does the car fuel itself from its trunk while it stands?
        {name: "coal-in-trunk-only", parts: [vehicle("car", {contents: [[1, "coal", 50], [2, "coal", 50]]})]},
        {name: "coal-through-car", parts: [vehicle("car"), ...fill([["coal", 2000]]), ...empty()]},
        {name: "coal-into-full-trunk", parts: [vehicle("car", {contents: slotsOf("iron-plate", 100, 1, 80)}), ...fill([["coal", 400]])]},
        {name: "wood-into-car-with-coal", parts: [vehicle("car", {fuel: [[1, "coal", 10]]}), ...fill([["wood", 400]])]},
        {name: "coal-into-tank", parts: [vehicle("tank"), ...fill([["coal", 400]])]},
        {name: "magazines-into-full-slot", parts: [vehicle("car", {ammo: [[1, "firearm-magazine", 100]]}), ...fill([["firearm-magazine", 400]])]},
        {name: "piercing-into-car-with-magazines", parts: [vehicle("car", {ammo: [[1, "firearm-magazine", 10]]}), ...fill([["piercing-rounds-magazine", 400]])]},
        {name: "magazines-out-of-car", parts: [vehicle("car", {ammo: [[1, "firearm-magazine", 50]], contents: [[1, "firearm-magazine", 96]]}), ...empty()]},
        {name: "shells-into-car", parts: [vehicle("car"), ...fill([["cannon-shell", 400]])]},
        {name: "shells-into-tank", parts: [vehicle("tank"), ...fill([["cannon-shell", 400]])]},
        {name: "magazines-into-tank", parts: [vehicle("tank"), ...fill([["firearm-magazine", 400]])]},
    ],
};

/** The belts of `bar-empty` and `filter-fill` touch: see recordings.test.ts. Loaders of each tier, at a limited, filtered or mixed wagon, at a wagon's ends, and at a car */
const loaders: VehicleRun = {
    name: "loaders", ticks: 700, cells: [
        ...(["", "fast-", "express-"] as const).map((tier): Cell => ({name: `${tier}through`, parts: [wagon(), ...loaderIn(tier), ...loaderOut(tier)]})),
        {name: "stacked-supply", parts: [wagon(), ...loaderIn("turbo-", "iron-plate", 4)]},
        {name: "bar-fill", parts: [wagon({open: 1}), ...loaderIn("turbo-")]},
        {name: "bar-empty", parts: [wagon({open: 1, contents: [[1, "iron-plate", 50], [2, "copper-plate", 51], [3, "copper-plate", 50]]}), ...loaderOut("turbo-")]},
        {name: "filter-fill", parts: [wagon({open: 4, filters: [[1, "copper-plate"], [3, "iron-plate"]]}), ...loaderIn("turbo-")]},
        // a wagon spans 2.4 tiles to each side of its middle
        {name: "wagon-ends", parts: [wagon(), ...loaderIn("turbo-", "iron-plate", 1, 2.5, "1"), ...loaderIn("turbo-", "copper-plate", 1, -3.5, "2")]},
        {name: "coal-into-car", parts: [vehicle("car"), ...loaderIn("turbo-", "coal")]},
        {name: "coal-out-of-car", parts: [vehicle("car", {fuel: [[1, "coal", 50]], contents: [[1, "coal", 50], [2, "coal", 50]]}), ...loaderOut("turbo-")]},
    ],
};

/** Vehicles on belts of each tier, past other inserters, over a missing belt tile, over a slow piece, one behind the other, round a corner */
const on_belts: VehicleRun = {
    name: "on-belts", ticks: 900, cells: [
        {name: "tank-basic", parts: pastGap("tank", "", STACK, {y: 10})},
        {name: "tank-fast", parts: pastGap("tank", "fast-")},
        {name: "tank-express", parts: pastGap("tank", "express-")},
        {name: "car-basic", parts: pastGap("car", "", STACK, {y: 10})},
        {name: "tank-basic-plain", parts: pastGap("tank", "", PLAIN, {y: 10})},
        {name: "tank-turbo-plain", parts: pastGap("tank", "turbo-", PLAIN)},
        {name: "tank-turbo-normal-stack", parts: pastGap("tank", "turbo-", {name: "stack-inserter"})},
        {name: "car-sideways", parts: pastGap("car", "turbo-", STACK, {orientation: 0.25})},
        // no belt tile where the inserters beside the belt drop and take
        {name: "car-missing-tile", parts: [northBelt("turbo-", -0.5, 20.5, 5.5, "belt1"), northBelt("turbo-", -0.5, 3.5, -5.5, "belt2"),
            vehicle("car", {x: -0.5, y: 16, contents: COPPER_LOAD}), ...fill([["iron-plate", 2000]], STACK, 4.5)]},
        {name: "tank-slow-piece", parts: [northBelt("turbo-", -0.5, 20.5, 8.5, "belt1"), northBelt("", -0.5, 7.5, 1.5, "belt2"), northBelt("turbo-", -0.5, 0.5, -20.5, "belt3"),
            vehicle("tank", {x: -0.5, y: 16, contents: COPPER_LOAD}), ...fill([["iron-plate", 2000]], STACK, 4.5, -2.5)]},
        // the first stops past the belt's end, the second behind it
        {name: "two-tanks", parts: [northBelt("turbo-", -0.5, 20.5, -5.5), {...vehicle("tank", {x: -0.5, y: 10, contents: COPPER_LOAD}), id: "tank1"},
            {...vehicle("tank", {x: -0.5, y: 16, contents: COPPER_LOAD}), id: "tank2"}, ...fill([["iron-plate", 2000]], STACK, -5.5, -2.5), ...empty(STACK, -2.5, 1.5)]},
        {name: "car-round-a-corner", parts: [northBelt("turbo-", -4.5, 20.5, -3.5, "belt1"),
            {id: "belt2", kind: "belt", name: "turbo-transport-belt", direction: "east", tiles: eastward(-4.5, 3.5, -4.5)}, vehicle("car", {x: -4.5, y: 16})]},
    ],
};

const IRON_FOR_A_PART_HAND: SlotContent[] = [[1, "iron-plate", 4]];
/** A big mining drill on coal that drops into a car, 8 ticks an item, from the first tick on. An inserter waits at the car with 4 iron plates */
const drilled = (more: Partial<Extract<Part, { kind: "vehicle" }>> = {}): Part[] => [
    vehicle("car", {x: 0.668, y: 1.008, orientation: 0.25, early: true, contents: IRON_FOR_A_PART_HAND, ...more}),
    {id: "drill", kind: "drill", name: "big-mining-drill", x: -3.5, y: 0.5, item: "coal", modules: Array<string>(4).fill("speed-module-3"), productivity: 0},
    ...empty(STACK, 0.5, 2.5)];

/** Which slots a drill's coal goes into, and whether coal that goes into the fuel slot alone wakes an inserter that waits at the car */
const own_slots: VehicleRun = {
    name: "own-slots", ticks: 100, cells: [
        {name: "coal-beside-part-hand", parts: [vehicle("car", {contents: IRON_FOR_A_PART_HAND}), ...fill([["coal", 2000]]), ...empty()]},
        {name: "drill-into-empty-fuel", parts: drilled()},
        {name: "drill-into-part-fuel", parts: drilled({fuel: [[1, "coal", 46]]})},
        // as in `wagon-and-fuel`: its first 100 ticks again
        {name: "coal-through-car", parts: [vehicle("car"), ...fill([["coal", 2000]]), ...empty()]},
    ],
};

export const VEHICLE_RUNS: VehicleRun[] = [one_of_each, wagon_and_fuel, loaders, on_belts, own_slots];
