import { describe, expect, it } from "vitest";
import { Config, ConfigSchema } from "../../config/schema";
import { OpenRange } from "../../data-types";
import { quiet } from "../generate-blueprint-test-helpers";
import { sharedLaneLayoutOf } from "./shared-lane-model";
import { copiesRunOf, outputEndsOf, outputItemsOf } from "./shared-lane-verdict-runs";

/**
 * What a part copy holds beyond the machines at its takers (part-copy-stages.ts), and what it makes with it.
 *
 * Transport belts in two stages: inserters 1 and 2 take iron plates from the lane that the copies share, for gear machines
 * 1 and 2, which feed belt machines 3 and 4 (inserters 3 and 4). The other plates come from infinity chest 1. A copy makes 4 a second.
 */
type End = `${"belt" | "machine" | "chest"} ${number}`;
const n = (name: string) => ({ name, quality: "normal" });
const at = (end: End) => ({ type: end.split(" ")[0], id: Number(end.split(" ")[1]) });
const arm = (id: number, source: End, sink: End, more = {}) =>
    ({ id, source: at(source), sink: at(sink), prototype: "stack-inserter", quality: "legendary", stack_size: 16, ...more });
const laneArm = (id: number, sink: End, x: number) => arm(id, "belt 1", sink, { position: { x, y: 0.5 } });
const machine = (id: number, name: string, more = {}) => ({ id, recipe: n(name), prototype: "assembling-machine-3", crafting_speed: 5, productivity: 0, ...more });
const buffer = (id: number, item = "iron-gear-wheel") => ({ id, type: "buffer-chest", storage_size: 48, item_filter: n(item) });
const gears = [machine(1, "iron-gear-wheel"), machine(2, "iron-gear-wheel")];
const belts = [machine(3, "transport-belt"), machine(4, "transport-belt")];
const takers = [laneArm(1, "machine 1", 0.5), laneArm(2, "machine 2", 4.5)];

function build(machines: object[], inserters: object[], chests: object[] = [], copies = 1.5,
    { lane = "iron-plate", stock = "iron-plate", product = "transport-belt", third_lane = "" } = {}): Config {
    const lanes = (item: string) => [{ ingredient: n(item), stack_size: 4 }, { ingredient: null, stack_size: 4 }];
    return ConfigSchema.parse({
        format: 2, setpoint: { item: n(product), items_per_second: 4 * copies, copies, copy_offset: { x: 9, y: 0 } }, machines, inserters,
        belts: [{ id: 1, type: "turbo-transport-belt", flow_direction: 4, lanes: lanes(lane) }, { id: 2, type: "turbo-transport-belt", lanes: lanes(product) },
            ...(third_lane ? [{ id: 3, type: "turbo-transport-belt", flow_direction: 4, lanes: lanes(third_lane) }] : [])],
        chests: [{ id: 1, type: "infinity-chest", item_filter: [{ item_name: n(stock), request_count: 100 }] }, ...chests],
    }) as Config;
}

const only = (...names: string[]) => ({ filters: names.map(n) });
const plates = only("iron-plate"), gears_only = only("iron-gear-wheel"), results = only("transport-belt");
const infinity = (id: number, item: string, count = 100) => ({ id, type: "infinity-chest", item_filter: [{ item_name: n(item), request_count: count }] });
/** A car with `count` of an item in each of its first `slots` slots */
const car = (id: number, item = "iron-plate", count = 0, slots = 1, more = {}) =>
    ({ id, type: "car", contents: count === 0 ? [] : Array.from({ length: slots }, (_, i) => ({ slot: i + 1, item: n(item), count })), ...more });
/** The config with chest 1 removing what its rows do not name */
const removing = (config: Config) => ({ ...config, chests: config.chests!.map(chest => chest.id === 1 ? { ...chest, remove_unfiltered_items: true } : chest) }) as Config;

/** The arms of the two rows: gears from machine 1 to 3 and 2 to 4, plates from stock 1, and the belts to belt 2 */
const gear_arms = [arm(3, "machine 1", "machine 3"), arm(4, "machine 2", "machine 4")];
const plate_arms = [arm(5, "chest 1", "machine 3"), arm(6, "chest 1", "machine 4")];
const outs = [arm(7, "machine 3", "belt 2"), arm(8, "machine 4", "belt 2")];
/** The two rows, each gear machine with a belt machine of its own */
const rows = (copies = 1.5) => build([...gears, ...belts], [...takers, ...gear_arms, ...plate_arms, ...outs], [], copies);
/** Both gear machines feed belt machine 3, which has two output inserters */
const joined = (plate_supply: object[], chests: object[] = [], copies = 1.5) => build([...gears, belts[0]],
    [...takers, arm(3, "machine 1", "machine 3"), arm(4, "machine 2", "machine 3"), arm(7, "machine 3", "belt 2"), arm(8, "machine 3", "belt 2"), ...plate_supply], chests, copies);
/** Gear machine 1 and both belt machines, with `arms` and the arms of plates and belts but for those in `without` */
const oneGear = (arms: object[], chests: object[] = [], without: number[] = []) =>
    build([gears[0], ...belts], [...arms, ...[...plate_arms, ...outs].filter(({ id }) => !without.includes(id))], chests);
const shared_gears = [arm(3, "machine 1", "machine 3"), arm(4, "machine 1", "machine 4")];
/** Inserter machines 3 and 4, which take gears from machine 1, plates by `plate_supply` and circuits from belt 3: only the circuit taker of machine 4 is chosen */
const insertersFrom = (plate_supply: object[], lane_arms: object[] = [], chests: object[] = []) => {
    const config = build([gears[0], machine(3, "inserter"), machine(4, "inserter")], [takers[0], laneArm(2, "machine 1", 4.5), ...lane_arms, ...shared_gears, ...outs, ...plate_supply,
        arm(10, "belt 3", "machine 3", { position: { x: 6.5, y: 0.5 } }), arm(11, "belt 3", "machine 4", { position: { x: 1.5, y: 0.5 } })], [], 1.5, { product: "inserter", third_lane: "electronic-circuit" });
    return chests.length > 0 ? { ...config, chests } as Config : config;
};
/** Gear machine 1 feeds belt machine 3 and puts gears into car 2, which starts with a slot of plates and is blocked from slot 2 to `blocked_to`; machine 4 has stocks of its own */
const besideCar = (blocked_to: number, more: object[], lane4 = false, chests: object[] = []) => oneGear([laneArm(1, "machine 3", 0.5), ...(lane4 ? [laneArm(2, "machine 4", 4.5)] : []),
    shared_gears[0], arm(5, "chest 1", "machine 1"), arm(9, "machine 1", "chest 2"), arm(11, "chest 3", "machine 4"), ...more],
[car(2, "iron-plate", 100, 1, { slot_filters: Array.from({ length: blocked_to - 1 }, (_, i) => ({ slot: i + 2, blocked: true })) }), infinity(3, "iron-gear-wheel"), ...chests], [5]);
const full_car = 80, one_free = 79;
/** Car 2 gives plates to machine 1 and takes the belts of machine 3; machine 1 feeds machine 4 */
const givingBack = (starts_with: number, more: object[] = []) => oneGear([laneArm(1, "machine 1", 0.5), laneArm(2, "machine 4", 4.5), arm(3, "machine 1", "machine 4"),
    arm(4, "chest 3", "machine 3"), arm(9, "chest 2", "belt 2", results), arm(10, "chest 2", "machine 1", plates), arm(11, "machine 3", "chest 2"), ...more],
[car(2, "iron-plate", starts_with), infinity(3, "iron-gear-wheel")], [6, 7]);

/** A build, the machines that its half copy holds, and the items a second that these make: null where the run gets no steady state, `shared` the belts the copies share */
interface HalfCopy { name: string; config: () => Config; machines: number[]; rate: number | null; shared?: number[] }
const HALF_COPIES: HalfCopy[] = [
    { name: "a belt machine of its own for each gear machine", config: () => rows(), machines: [1, 3], rate: 2 },
    { name: "one belt machine for both, one of its two plate buffers filled", machines: [1, 3], rate: 4, config: () => joined([laneArm(9, "chest 2", 2.5), laneArm(10, "chest 3", 6.5), arm(5, "chest 2", "machine 3"),
        arm(6, "chest 3", "machine 3")], [buffer(2, "iron-plate"), buffer(3, "iron-plate")]) },
    { name: "an infinity chest that is the stock and the bin", machines: [1, 3], rate: null, config: () => removing(build([...gears, ...belts], [...takers, ...gear_arms, ...plate_arms,
        arm(7, "machine 3", "chest 1"), arm(8, "machine 4", "chest 1")])) },
    { name: "circuits missing for machine 3, plates from a buffer", machines: [1, 4], rate: 2, shared: [1, 3], config: () =>
        insertersFrom([arm(5, "chest 1", "machine 3"), arm(6, "chest 1", "machine 4")], [laneArm(9, "chest 1", 2.5)], [buffer(1, "iron-plate")]) },
    { name: "a car that holds the plates and the belts", machines: [1, 3], rate: 2, config: () => build([...gears, ...belts], [...takers, ...gear_arms, arm(5, "chest 2", "machine 3", plates),
        arm(6, "chest 2", "machine 4", plates), arm(7, "machine 3", "chest 2"), arm(8, "machine 4", "chest 2"), arm(9, "chest 1", "chest 2"), arm(10, "chest 2", "belt 2", results)], [car(2)]) },
    { name: "a car that machine 4 only puts belts into", machines: [1, 3], rate: 2, config: () => build([...gears, ...belts], [...takers, arm(3, "machine 1", "machine 3"), arm(4, "machine 2", "machine 3"),
        arm(5, "chest 2", "machine 3", plates), arm(6, "chest 1", "machine 4"), arm(7, "machine 3", "belt 2"), arm(8, "machine 4", "chest 2"), arm(9, "chest 1", "chest 2"),
        arm(10, "chest 2", "belt 2", results), arm(11, "chest 3", "machine 4")], [car(2), infinity(3, "iron-gear-wheel")]) },
    { name: "belts that stay in the car of the plates", machines: [1, 3], rate: 2, config: () => build([...gears, ...belts], [...takers, ...gear_arms, arm(5, "chest 2", "machine 3", plates),
        arm(6, "chest 2", "machine 4", plates), arm(7, "machine 3", "chest 2"), arm(8, "machine 4", "chest 2"), arm(9, "chest 1", "chest 2")],
    [car(2, "", 0, 0, { slot_filters: Array.from({ length: 16 }, (_, i) => ({ slot: i + 1, item: n("transport-belt") })) })]) },
    { name: "a plate filter on an inserter that takes from a gear machine", machines: [1, 3], rate: 2, config: () => build([...gears, ...belts], [...takers, arm(3, "machine 1", "machine 3"), arm(4, "machine 2", "machine 3"),
        arm(5, "chest 1", "machine 3"), arm(6, "chest 2", "machine 4", plates), ...outs, arm(9, "chest 1", "chest 2"), arm(11, "chest 3", "machine 4"), arm(12, "machine 1", "chest 2", plates)],
    [car(2), infinity(3, "iron-gear-wheel")]) },
    { name: "circuits only named in a filter, plates from a buffer", machines: [1, 4], rate: 2, shared: [1, 3], config: () =>
        insertersFrom([arm(5, "chest 1", "machine 3", only("iron-plate", "electronic-circuit")), arm(6, "chest 1", "machine 4")], [laneArm(9, "chest 1", 2.5)], [buffer(1, "iron-plate")]) },
    { name: "a cable inserter whose cable only a machine outside brings", machines: [1, 3], rate: 2, config: () => removing(build([...gears, belts[0], machine(4, "copper-cable")], [...takers, arm(3, "machine 1", "machine 3"),
        arm(4, "machine 2", "machine 3"), arm(5, "chest 4", "machine 3", plates), arm(6, "chest 3", "machine 4"), arm(7, "machine 3", "belt 2"), arm(8, "machine 4", "chest 2"),
        arm(9, "chest 1", "chest 2"), arm(10, "chest 4", "chest 1", only("copper-cable")), arm(12, "chest 2", "chest 4", only("iron-plate", "copper-cable"))],
    [car(2), infinity(3, "copper-plate"), car(4)])) },
    { name: "an inserter from a gear machine to a gear machine", machines: [1, 3], rate: 2, config: () => build([...gears, ...belts, machine(5, "iron-gear-wheel")], [...takers, arm(3, "machine 1", "machine 3"),
        arm(4, "machine 2", "machine 3"), ...plate_arms, ...outs, arm(9, "chest 1", "machine 5"), arm(10, "machine 5", "machine 4"), arm(12, "machine 1", "machine 5")]) },
    { name: "circuits only named in a filter, plates from stock", machines: [1, 4], rate: 2, shared: [1, 3], config: () =>
        insertersFrom([arm(5, "chest 1", "machine 3", only("iron-plate", "electronic-circuit")), arm(6, "chest 1", "machine 4")]) },
    { name: "a car that starts with plates and takes the belts", machines: [1, 3], rate: 2, config: () => build([...gears, ...belts], [...takers, ...gear_arms, arm(5, "chest 2", "machine 3", plates),
        arm(6, "chest 2", "machine 4", plates), arm(7, "machine 3", "chest 2"), arm(8, "machine 4", "chest 2"), arm(11, "chest 1", "machine 3"), arm(12, "chest 1", "machine 4"), arm(10, "chest 2", "belt 2", results)],
    [car(2, "iron-plate", 100, 2, { slot_filters: Array.from({ length: 16 }, (_, i) => ({ slot: i + 3, item: n("transport-belt") })) })]) },
    { name: "a car that starts with plates", machines: [1, 3], rate: 2, config: () => build([...gears, ...belts], [...takers, laneArm(10, "machine 1", 2.5), laneArm(9, "chest 3", 6.5), ...gear_arms,
        arm(5, "chest 2", "machine 3"), arm(6, "chest 1", "machine 4"), ...outs], [car(2, "iron-plate", 100, 4), buffer(3, "iron-plate")]) },
    { name: "a car that starts with plates, refilled by the other half's taker", machines: [1], rate: 0, config: () => build([...gears, ...belts], [...takers, laneArm(10, "machine 1", 2.5), laneArm(9, "chest 3", 6.5), ...gear_arms,
        arm(5, "chest 2", "machine 3"), arm(6, "chest 1", "machine 4"), ...outs, arm(11, "chest 3", "chest 2")], [car(2, "iron-plate", 100, 4), buffer(3, "iron-plate")]) },
    { name: "a car that starts with gears, refilled by the other half's machine", machines: [2, 3], rate: 4, config: () => build([gears[1], belts[0]], [laneArm(1, "machine 3", 0.5), laneArm(2, "machine 2", 4.5),
        arm(4, "machine 2", "chest 2"), arm(5, "chest 2", "machine 3"), arm(7, "machine 3", "belt 2"), arm(8, "machine 3", "belt 2")], [car(2, "iron-gear-wheel", 100, 10)]) },
    { name: "an infinity chest that only removes gears", machines: [1, 3], rate: 2, config: () => build([...gears, ...belts], [...takers, arm(3, "machine 1", "machine 3"), arm(4, "machine 2", "machine 3"),
        ...plate_arms, ...outs, arm(11, "chest 3", "machine 4"), arm(12, "machine 1", "chest 2", { prototype: "inserter", quality: "normal", stack_size: 1 }), arm(10, "chest 2", "machine 4", gears_only)],
    [infinity(2, "iron-gear-wheel", 0), infinity(3, "iron-gear-wheel")]) },
    { name: "one belt machine for both gear machines", machines: [1, 3], rate: 4, config: () => joined([arm(5, "chest 1", "machine 3"), arm(6, "chest 1", "machine 3")]) },
    { name: "one belt machine for both gear machines, 1.25 copies", machines: [1, 3], rate: 4, config: () => joined([arm(5, "chest 1", "machine 3"), arm(6, "chest 1", "machine 3")], [], 1.25) },
    { name: "takers into plate buffers of their own", machines: [1, 3], rate: 2, config: () => build([...gears, ...belts], [laneArm(1, "chest 2", 0.5), laneArm(2, "chest 3", 4.5), ...gear_arms, ...plate_arms, ...outs,
        arm(9, "chest 2", "machine 1"), arm(10, "chest 3", "machine 2")], [buffer(2, "iron-plate"), buffer(3, "iron-plate")]) },
    { name: "a full car, gears taken out", machines: [1, 3], rate: 2, config: () => besideCar(full_car, [arm(10, "chest 2", "machine 4", gears_only)]) },
    { name: "a full car", machines: [1, 3], rate: 2, config: () => besideCar(full_car, []) },
    { name: "a car with one slot free, taker 2 at machine 4", machines: [1, 3], rate: 2, config: () => besideCar(one_free, [arm(10, "chest 2", "machine 4", gears_only)], true) },
    { name: "a car with one slot free", machines: [1, 3], rate: 2, config: () => besideCar(one_free, [arm(10, "chest 2", "machine 4", gears_only)]) },
    { name: "a full car, plates taken out", machines: [1, 3], rate: 2, config: () => besideCar(full_car, [arm(10, "chest 2", "machine 4", gears_only), arm(12, "chest 2", "machine 3", plates)]) },
    { name: "two full cars", machines: [1, 3], rate: 2, config: () => besideCar(full_car, [arm(10, "chest 2", "machine 4", gears_only), arm(12, "chest 2", "chest 4", plates)], false,
        [car(4, "iron-plate", 100, 1, { slot_filters: Array.from({ length: 79 }, (_, i) => ({ slot: i + 2, blocked: true })) })]) },
    { name: "a supplier of gears for both belt machines", machines: [1, 3], rate: 2, config: () => oneGear([laneArm(1, "machine 3", 0.5), laneArm(2, "machine 4", 4.5), ...shared_gears, arm(9, "chest 1", "machine 1")]) },
    { name: "a buffer of gears for both belt machines", machines: [1, 3], rate: 2, config: () => oneGear([laneArm(1, "machine 3", 0.5), laneArm(2, "machine 4", 4.5), arm(3, "chest 2", "machine 3"), arm(4, "chest 2", "machine 4"),
        arm(9, "chest 1", "machine 1"), arm(10, "machine 1", "chest 2")], [buffer(2)]) },
    { name: "taker 2 through a buffer and a car with one plate", machines: [1, 3], rate: 2, config: () => oneGear([laneArm(1, "machine 3", 0.5), laneArm(2, "chest 2", 4.5), ...shared_gears, arm(9, "chest 1", "machine 1"),
        arm(11, "chest 3", "machine 4"), arm(12, "chest 2", "chest 3")], [buffer(2, "iron-plate"), car(3, "iron-plate", 1)]) },
    { name: "both takers at machine 3", machines: [1, 3], rate: 2, config: () => oneGear([laneArm(1, "machine 3", 0.5), laneArm(2, "machine 3", 4.5), ...shared_gears, arm(9, "chest 1", "machine 1")], [], [5]) },
    { name: "one taker", machines: [1, 3], rate: 2, config: () => oneGear([laneArm(1, "machine 3", 0.5), ...shared_gears, arm(9, "chest 1", "machine 1")], [], [5]) },
    { name: "three takers, the last through a buffer and a car with one plate", machines: [1, 3], rate: 2, config: () => oneGear([laneArm(1, "machine 1", 0.5), laneArm(2, "machine 3", 2.5), laneArm(9, "chest 3", 4.5), ...shared_gears,
        arm(10, "chest 2", "machine 4"), arm(11, "chest 3", "chest 2")], [buffer(3, "iron-plate"), car(2, "iron-plate", 1)]) },
    { name: "three takers, two of them at the gear machine", machines: [1, 3], rate: 2, config: () => oneGear([laneArm(1, "machine 1", 0.5), laneArm(2, "machine 3", 2.5), laneArm(9, "machine 1", 4.5), ...shared_gears]) },
    { name: "three takers, two of them at the gear machine, no plate stock for machine 3", machines: [1, 3], rate: 2, config: () => oneGear([laneArm(1, "machine 1", 0.5), laneArm(2, "machine 3", 2.5), laneArm(9, "machine 1", 4.5), ...shared_gears], [], [5]) },
    { name: "a car that starts with one plate, for machine 1, and takes the belts of machine 3", machines: [1, 3], rate: 2, config: () => givingBack(1) },
    { name: "the same car with sixteen plates", machines: [1, 3], rate: 2, config: () => givingBack(16) },
    { name: "the same car, empty, refilled from stock", machines: [1, 3], rate: 2, config: () => givingBack(0, [arm(12, "chest 1", "chest 2")]) },
    { name: "plates for machine 4 from taker 2 and from stock", machines: [1], rate: 0, config: () => build([gears[0], belts[1]], [laneArm(1, "machine 1", 0.5), laneArm(2, "machine 4", 4.5),
        arm(4, "machine 1", "machine 4"), arm(6, "chest 1", "machine 4"), outs[1]]) },
    { name: "machine 1 feeds both belt machines, taker 2 at machine 4", machines: [1, 3], rate: 2, config: () => oneGear([laneArm(1, "machine 1", 0.5), laneArm(2, "machine 4", 4.5), ...shared_gears]) },
];

const layoutOf = (config: Config, shared = [1]) => sharedLaneLayoutOf(config, shared.map(belt_id => ({ belt_id, lane: 1, flow: { x: 1, y: 0 }, shared: true })));
/** What the part copy holds besides the belts, which it holds all, by kind; `shared` are the belts whose lane the copies share */
function partOf(config: Config, shared?: number[]) {
    const ids = [...layoutOf(config, shared).copies.later[0]];
    const numbers = (kind: string) => ids.filter(id => id.startsWith(`${kind}:`)).map(id => Number(id.split(":")[1])).sort((a, b) => a - b);
    expect(numbers("belt")).toEqual(config.belts.map(({ id }) => id));
    return { machines: numbers("machine"), inserters: numbers("inserter"), chests: numbers("chest") };
}
/** Items a second of each copy, with a clock on which each output inserter puts down one hand of 16 in 480 ticks: 2 a second */
function madeRates(config: Config, shared?: number[]): number[] {
    const ends = outputEndsOf(config)!, layout = layoutOf(config, shared);
    const windows = new Map(config.inserters.map(({ id }) => [`inserter:${id}`, [OpenRange.from(0, ends.inserter_ids.has(id!) ? 3 : 480)]]));
    const run = copiesRunOf(config, layout, windows, 480, 20, quiet, ends);
    return [1, 2].map(copy => outputItemsOf(run, copy) * 60 / (run.to - run.from));
}

describe("the part copy of a build of two stages", () => {
    it.each(HALF_COPIES)("holds machines $machines and makes $rate a second: $name", ({ config, machines, rate, shared }) => {
        expect(partOf(config(), shared).machines).toEqual(machines);
        if (rate !== null) expect(madeRates(config(), shared)[1]).toBe(rate);
    });

    it("leaves two whole copies as they are, at 8 a second", () => {
        expect(layoutOf(rows(2)).copies.later).toEqual(["whole"]);
        expect(madeRates(rows(2))).toEqual([4, 4]);
    });

    it("holds the chests on the way, and the chest that the output goes into", () => {
        const behind_chest = build([...gears, ...belts], [...takers, ...plate_arms, arm(3, "machine 1", "chest 2"), arm(4, "machine 2", "chest 3"), arm(7, "machine 3", "chest 4"),
            arm(8, "machine 4", "chest 5"), arm(9, "chest 2", "machine 3"), arm(10, "chest 3", "machine 4"), arm(11, "chest 4", "belt 2"), arm(12, "chest 5", "belt 2")],
        [buffer(2), buffer(3), buffer(4, "transport-belt"), buffer(5, "transport-belt")]);
        expect(partOf(behind_chest)).toEqual({ machines: [1, 3], inserters: [1, 3, 5, 7, 9, 11], chests: [1, 2, 4] });
    });

    it("holds no output inserter that nothing in the half gives an item", () => {
        // inserter 10 takes only the belts that machine 4 puts into car 2
        const { config } = HALF_COPIES.find(({ name }) => name === "a car that machine 4 only puts belts into")!;
        expect(partOf(config())).toEqual({ machines: [1, 3], inserters: [1, 3, 5, 7, 9], chests: [1, 2] });
    });

    it("stays with the machines at its takers where a machine there makes the product", () => {
        // both gear machines feed belt machine 3, which takes its plates from the lane too: two of the three takers are chosen
        const upstream = build([...gears, belts[0]], [...takers, laneArm(5, "machine 3", 2.5), arm(3, "machine 1", "machine 3"), arm(4, "machine 2", "machine 3"), outs[0]]);
        expect(partOf(upstream)).toEqual({ machines: [1, 2, 3], inserters: [1, 3, 4, 5, 7], chests: [] });
        expect(madeRates(upstream)).toEqual([2, 2]);
        // a machine that places its results is held with its target, here a belt machine that gets no gears then: a known limit
        const recycler = (id: number, sink: number) => machine(id, "iron-gear-wheel-recycling", { prototype: "recycler", crafting_speed: 0.5, result_target: at(`machine ${sink}`) });
        const placed = build([recycler(1, 3), recycler(2, 4), ...belts], [...takers, ...plate_arms, ...outs], [], 1.5, { lane: "iron-gear-wheel", stock: "iron-gear-wheel" });
        expect(partOf(placed)).toEqual({ machines: [1, 3], inserters: [1], chests: [] });
    });

    it("holds the machines that destroy the item of a destroyed setpoint", () => {
        const recyclers = [3, 4].map(id => machine(id, "iron-gear-wheel-recycling", { prototype: "recycler", crafting_speed: 0.5 }));
        const config = build([...gears, ...recyclers], [...takers, ...gear_arms, ...outs], [], 1.5, { product: "iron-gear-wheel" });
        expect(partOf({ ...config, setpoint: { ...config.setpoint, counts: "destroyed" } } as Config)).toEqual({ machines: [1, 3], inserters: [1, 3, 7], chests: [] });
    });

    describe("with a third stage of underground belts", () => {
        const undergrounds = [machine(5, "underground-belt"), machine(6, "underground-belt")];
        const product = { product: "underground-belt" };

        it("goes on through every stage", () => {
            const third = build([...gears, ...belts, undergrounds[0]], [...takers, ...gear_arms, ...plate_arms, arm(7, "machine 3", "machine 5"), arm(8, "machine 4", "machine 5"),
                arm(9, "chest 1", "machine 5"), arm(10, "machine 5", "belt 2")], [], 1.5, product);
            expect(partOf(third)).toEqual({ machines: [1, 3, 5], inserters: [1, 3, 5, 7, 9, 10], chests: [1] });
        });

        it("holds a machine at a taker left out where it supplies the last stage", () => {
            // gear machine 1 feeds belt machines 3 and 4, which both feed machine 5; taker 2 brings plates to machine 4, and so does stock 1
            const joined_again = build([gears[0], ...belts, undergrounds[0]], [laneArm(1, "machine 1", 0.5), laneArm(2, "machine 4", 4.5), ...shared_gears, ...plate_arms,
                arm(7, "machine 3", "machine 5"), arm(8, "machine 4", "machine 5"), arm(9, "chest 1", "machine 5"), arm(10, "machine 5", "belt 2")], [], 1.5, product);
            expect(partOf(joined_again)).toEqual({ machines: [1, 3, 4, 5], inserters: [1, 3, 4, 5, 6, 7, 8, 9, 10], chests: [1] });
            expect(madeRates(joined_again)).toEqual([2, 2]);
        });

        it("adds nothing where the last stage takes from the lane by an inserter left out", () => {
            const last = build([...gears, ...belts, ...undergrounds], [...takers, laneArm(9, "machine 5", 5.5), laneArm(10, "machine 6", 6.5), ...gear_arms, ...plate_arms,
                arm(7, "machine 3", "machine 5"), arm(8, "machine 4", "machine 6"), arm(11, "machine 5", "belt 2"), arm(12, "machine 6", "belt 2")], [], 1.5, product);
            expect(partOf(last)).toEqual({ machines: [1, 2], inserters: [1, 2], chests: [] });
        });

        it("leaves out a stage that leads only to a machine left out, which would fill up and stop its supplier", () => {
            // gear machine 1 feeds belt machines 3 and 4; 3 feeds only machine 5, which the other half's taker 2 feeds, and 4 feeds machine 6
            const branches = build([gears[0], ...belts, ...undergrounds], [laneArm(1, "machine 1", 0.5), laneArm(2, "machine 5", 4.5), ...shared_gears, ...plate_arms, arm(7, "machine 3", "machine 5"),
                arm(8, "machine 4", "machine 6"), arm(9, "chest 1", "machine 6"), arm(11, "machine 5", "belt 2"), arm(12, "machine 6", "belt 2")], [], 1.5, product);
            expect(partOf(branches)).toEqual({ machines: [1, 4, 6], inserters: [1, 4, 6, 8, 9, 12], chests: [1] });
        });
    });

    it("leaves out a machine that lacks an ingredient from a machine left out", () => {
        // machine 4 makes the circuits of inserter machine 3 with the plates of taker 2, which is the other half's
        const config = build([gears[0], machine(3, "inserter"), machine(4, "electronic-circuit")], [laneArm(1, "machine 1", 0.5), laneArm(2, "machine 4", 4.5), shared_gears[0], plate_arms[0],
            arm(4, "machine 4", "machine 3"), arm(6, "chest 2", "machine 4"), outs[0]], [infinity(2, "copper-cable")], 1.5, { product: "inserter" });
        expect(partOf(config)).toEqual({ machines: [1], inserters: [1], chests: [] });
    });

    it("counts only the rows of an infinity chest above 0 as a supply, and nothing that is put into the chest", () => {
        // as above, but taker 2 also reaches machine 4 through a chest that gives no plates: chest 2 with a row that removes them, or chest 3 that removes all
        const config = (plate_rows: object[], more: object[] = [], chests: object[] = []) => build([gears[0], machine(3, "inserter"), machine(4, "electronic-circuit")], [laneArm(1, "machine 1", 0.5),
            laneArm(2, "machine 4", 4.5), shared_gears[0], plate_arms[0], arm(4, "machine 4", "machine 3"), arm(6, "chest 2", "machine 4"), outs[0], ...more],
        [{ id: 2, type: "infinity-chest", item_filter: [{ item_name: n("copper-cable"), request_count: 100 }, ...plate_rows] }, ...chests], 1.5, { product: "inserter" });
        const plateRow = (request_count: number) => [{ item_name: n("iron-plate"), request_count }];
        const into = (chest: number) => arm(9, "chest 1", `chest ${chest}`);
        expect(partOf(config(plateRow(100))).machines).toEqual([1, 3, 4]);
        expect(partOf(config(plateRow(0))).machines).toEqual([1]);
        expect(partOf(config(plateRow(0), [into(2)])).machines).toEqual([1]);
        expect(partOf(config([], [into(3), arm(10, "chest 3", "machine 4")], [{ id: 3, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true }])).machines).toEqual([1]);
    });

    it("counts no item as a supply that a chest on the way cannot take", () => {
        // as above, but chest 3 has plates for chest 2, which feeds machine 4: only a chest 2 that takes plates brings them
        const config = (chest: object) => build([gears[0], machine(3, "inserter"), machine(4, "electronic-circuit")], [laneArm(1, "machine 1", 0.5), laneArm(2, "machine 4", 4.5), shared_gears[0], plate_arms[0],
            arm(4, "machine 4", "machine 3"), arm(6, "chest 2", "machine 4"), outs[0], arm(8, "chest 3", "chest 2")],
        [chest, infinity(3, "iron-plate")], 1.5, { product: "inserter" });
        const cableCar = (slots: number) => car(2, "copper-cable", 0, 1, { slot_filters: Array.from({ length: slots }, (_, i) => ({ slot: i + 1, item: n("copper-cable") })) });
        expect(partOf(config(buffer(2, "copper-cable"))).machines).toEqual([1]);
        expect(partOf(config(cableCar(full_car))).machines).toEqual([1]);
        expect(partOf(config(cableCar(one_free))).machines).toEqual([1, 3, 4]);
    });

    describe("with circuits from a machine at the taker left out", () => {
        /** Machine 1 gives gears, and machine 4 circuits, to inserter machine 3; taker 2, which is left out, and `more` bring plates to machine 4 */
        const circuits = (more: object[], chests: object[] = [], machines: object[] = [], copies = 1.5) => build([gears[0], machine(3, "inserter"), machine(4, "electronic-circuit"), ...machines],
            [laneArm(1, "machine 1", 0.5), laneArm(2, "machine 4", 4.5), shared_gears[0], plate_arms[0], arm(4, "machine 4", "machine 3"), arm(6, "chest 2", "machine 4"), outs[0], ...more],
            [infinity(2, "copper-cable"), ...chests], copies, { product: "inserter" });
        /** Plates from stock to machine 4 through cars 5 and 6, the first inserter without a filter */
        const cars = (second: object) => circuits([arm(20, "chest 1", "chest 5"), arm(21, "chest 5", "chest 6", second), arm(22, "chest 6", "machine 4", second)], [car(5), car(6)]);
        /** Plates from stock to machine 4 through car 5, whose one open slot starts with `item` */
        const oneSlot = (item: string) => circuits([arm(20, "chest 1", "chest 5"), arm(21, "chest 5", "machine 4", plates)],
            [car(5, item, 100, 1, { slot_filters: Array.from({ length: 79 }, (_, i) => ({ slot: i + 2, blocked: true })) })]);
        /** Plates from chest 5, which also has cables, to machine 4 through car 6, whose inserters have the filters `into` and `from` */
        const sharedCar = (into: object, from: object) => circuits([arm(20, "chest 5", "chest 6", into), arm(21, "chest 6", "machine 4", from)],
            [{ id: 5, type: "infinity-chest", item_filter: ["iron-plate", "copper-cable"].map(item => ({ item_name: n(item), request_count: 100 })) }, car(6)]);
        const rare = { id: 5, type: "infinity-chest", item_filter: [{ item_name: { name: "iron-plate", quality: "rare" }, request_count: 100 }] };

        it.each([
            { name: "a car that an inserter without a filter fills from a car that starts empty", config: () => cars({}), holds: false },
            { name: "the same cars with filters", config: () => cars(plates), holds: true },
            { name: "a car whose one open slot starts with gears", config: () => oneSlot("iron-gear-wheel"), holds: false },
            { name: "a car whose one open slot starts with plates", config: () => oneSlot("iron-plate"), holds: true },
            { name: "a buffer that nothing fills", config: () => circuits([arm(20, "chest 5", "machine 4")], [buffer(5, "iron-plate")]), holds: false },
            { name: "a car that starts with plates and runs out", config: () => circuits([arm(20, "chest 5", "machine 4")], [car(5, "iron-plate", 1)]), holds: false },
            { name: "a car that also gets cables, which nothing takes out", config: () => sharedCar({}, plates), holds: false },
            { name: "a car that also gets cables, more than machine 4 takes out", config: () => sharedCar({}, {}), holds: false },
            { name: "the same car with a filter on its inserter", config: () => sharedCar(plates, plates), holds: true },
            { name: "a stock of rare plates", config: () => circuits([arm(20, "chest 5", "machine 4")], [rare]), holds: false },
        ])("counts plates as a supply only where the simulator moves them: $name", ({ config, holds }) => {
            expect(partOf(config()).machines).toEqual(holds ? [1, 3, 4] : [1]);
            expect(madeRates(config())[1]).toBe(holds ? 2 : 0);
        });

        it.each([
            { name: "a recycler that places its results into a chest that gives nothing", chest: buffer(6, "iron-plate"), item: "iron-gear-wheel", more: { result_target: at("chest 6") }, way_out: [] },
            { name: "a recycler with cables that only a chest takes", chest: { id: 6, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true }, item: "electronic-circuit", more: {},
                way_out: [arm(22, "machine 7", "chest 6", only("copper-cable"))] },
        ])("holds no later machine where one would stop, its results without a way out: $name", ({ chest, item, more, way_out }) => {
            const recycler = machine(7, `${item}-recycling`, { prototype: "recycler", crafting_speed: 5, ...more });
            const config = (copies: number) => circuits([arm(20, "chest 5", "machine 7"), arm(21, "machine 7", "machine 4", plates), ...way_out], [infinity(5, item), chest], [recycler], copies);
            expect(partOf(config(1.5))).toEqual({ machines: [1], inserters: [1], chests: [] });
            expect(madeRates(config(1.5))[1]).toBe(0);
            expect(madeRates(config(2))[1]).toBeGreaterThan(0);
        });
    });

    it("follows a long row of chests with two inserters between each pair", () => {
        const row = Array.from({ length: 30 }, (_, i) => i + 2);
        const links = row.flatMap(id => [0, 100].map(more => arm(more + id + 10, id === 2 ? "chest 1" : `chest ${id - 1}`, `chest ${id}`)));
        const config = build([...gears, ...belts], [...takers, ...gear_arms, arm(5, "chest 31", "machine 3"), plate_arms[1], ...outs, ...links], row.map(id => buffer(id, "iron-plate")));
        expect(partOf(config).machines).toEqual([1, 3]);
    });

    it("goes on through a machine that places its results into the next", () => {
        // recyclers 3 and 4 make plates of the gears for belt machines 5 and 6, which take their own gears from chest 2
        const recycler = (id: number, sink: End) => machine(id, "iron-gear-wheel-recycling", { prototype: "recycler", crafting_speed: 0.5, result_target: at(sink) });
        const config = build([...gears, recycler(3, "machine 5"), recycler(4, "machine 6"), machine(5, "transport-belt"), machine(6, "transport-belt")], [...takers, ...gear_arms,
            arm(5, "chest 2", "machine 5"), arm(6, "chest 2", "machine 6"), arm(7, "machine 5", "belt 2"), arm(8, "machine 6", "belt 2")], [infinity(2, "iron-gear-wheel")]);
        expect(partOf(config)).toEqual({ machines: [1, 3, 5], inserters: [1, 3, 5, 7], chests: [2] });
    });

    it("holds no inserter that takes from a chest left out", () => {
        // gear machine 1 also puts gears into chest 2, which gives them to belt 2: that is no way to the belts
        const config = rows();
        const extra = build(config.machines, [...config.inserters, arm(9, "machine 1", "chest 2"), arm(10, "chest 2", "belt 2")], [buffer(2)]);
        expect(partOf(extra)).toEqual({ machines: [1, 3], inserters: [1, 3, 5, 7], chests: [1] });
    });

    it("follows chests that give to each other", () => {
        const config = build([...gears, ...belts], [...takers, ...gear_arms, ...outs, arm(5, "chest 2", "machine 3"), arm(6, "chest 3", "machine 4"), arm(9, "chest 1", "chest 2"),
            arm(12, "chest 1", "chest 3"), arm(10, "chest 2", "chest 3"), arm(11, "chest 3", "chest 2")], [buffer(2, "iron-plate"), buffer(3, "iron-plate")]);
        expect(partOf(config)).toEqual({ machines: [1, 3], inserters: [1, 3, 5, 7, 9, 10, 11, 12], chests: [1, 2, 3] });
    });

    it("counts what a drill places into a machine as a supply", () => {
        const config = build([1, 2].map(id => machine(id, "iron-stick")).concat([3, 4].map(id => machine(id, "rail"))), [...takers, ...gear_arms, ...plate_arms, ...outs], [], 1.5, { stock: "steel-plate", product: "rail" });
        const drill = (id: number, target: End) => ({ id, type: "electric-mining-drill", mined_item_name: n("stone"), speed_bonus: 0, productivity: 0, target: at(target) });
        const drilled = ConfigSchema.parse({ ...config, drills: { mining_productivity_level: 0, configs: [drill(1, "machine 3"), drill(2, "machine 4")] } }) as Config;
        expect(partOf(drilled)).toEqual({ machines: [1, 3], inserters: [1, 3, 5, 7], chests: [1] });
        expect(layoutOf(drilled).copies.later[0]).toContain("drill:1");
        expect(layoutOf(drilled).copies.later[0]).not.toContain("drill:2");
    });

    it("leaves out a loop whose inserter at the shared lane stays out, and what only the loop feeds", () => {
        // each enrichment gives back a part of its uranium-238 through a chest; machine 2 alone makes the uranium-235 of machine 4
        const u235 = only("uranium-235"), u238 = only("uranium-238");
        const loop = (id: number, chest: number) => [arm(10 + id, `machine ${id}`, `chest ${chest}`, u238), arm(20 + id, `chest ${chest}`, `machine ${id}`), arm(30 + id, `machine ${id}`, `machine ${id}`, u235)];
        const config = build([1, 2].map(id => machine(id, "kovarex-enrichment-process", { prototype: "centrifuge" }))
            .concat(machine(3, "nuclear-fuel", { prototype: "centrifuge" }), machine(4, "uranium-fuel-cell")),
        [...takers, ...loop(1, 2), ...loop(2, 3), arm(3, "machine 1", "machine 3", u235), arm(4, "machine 2", "machine 3", u235), arm(5, "chest 1", "machine 3"),
            arm(6, "machine 1", "machine 4", u238), arm(7, "machine 2", "machine 4", u235), arm(8, "chest 4", "machine 4"), arm(9, "machine 3", "belt 2"), arm(10, "machine 4", "belt 2")],
        [buffer(2, "uranium-238"), buffer(3, "uranium-238"), infinity(4, "iron-plate")], 1.5, { lane: "uranium-238", stock: "rocket-fuel", product: "nuclear-fuel" });
        expect(partOf(config)).toEqual({ machines: [1, 3], inserters: [1, 3, 5, 9, 11, 21, 31], chests: [1, 2] });
    });
});
