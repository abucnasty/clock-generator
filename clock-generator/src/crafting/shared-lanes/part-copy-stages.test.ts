import { describe, expect, it } from "vitest";
import { Config, ConfigSchema } from "../../config/schema";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { OpenRange } from "../../data-types";
import { quiet } from "../generate-blueprint-test-helpers";
import { sharedLaneLayoutOf } from "./shared-lane-model";
import { copiesRunOf, outputEndsOf, outputItemsOf } from "./shared-lane-verdict-runs";

/**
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
/** The build of the two rows, each gear machine with a belt machine of its own */
const rows = (copies: number) => build([...gears, ...belts], [...takers, arm(3, "machine 1", "machine 3"), arm(4, "machine 2", "machine 4"),
    arm(5, "chest 1", "machine 3"), arm(6, "chest 1", "machine 4"), arm(7, "machine 3", "belt 2"), arm(8, "machine 4", "belt 2")], [], copies);

const layoutOf = (config: Config, shared = [1]) => sharedLaneLayoutOf(config, shared.map(belt_id => ({ belt_id, lane: 1, flow: { x: 1, y: 0 }, shared: true })));
/** What the part copy holds besides the belts, which it holds all, by kind; `shared` are the belts whose lane the copies share */
function partOf(config: Config, shared = [1]) {
    const ids = [...layoutOf(config, shared).copies.later[0]];
    const numbers = (kind: string) => ids.filter(id => id.startsWith(`${kind}:`)).map(id => Number(id.split(":")[1])).sort((a, b) => a - b);
    expect(numbers("belt")).toEqual(config.belts.map(({ id }) => id));
    return { machines: numbers("machine"), inserters: numbers("inserter"), chests: numbers("chest") };
}
/** Transport belts a second of each copy, with a clock on which each output inserter puts down one hand of 16 in 480 ticks: 2 a second */
function madeRates(config: Config): number[] {
    const ends = outputEndsOf(config)!, layout = layoutOf(config);
    const windows = new Map(config.inserters.map(({ id }) => [`inserter:${id}`, [OpenRange.from(0, ends.inserter_ids.has(id!) ? 3 : 480)]]));
    const run = copiesRunOf(config, layout, windows, 480, 20, quiet, ends);
    return [1, 2].map(copy => outputItemsOf(run, copy) * 60 / (run.to - run.from));
}

describe("the part copy of a build of two stages", () => {
    it("holds the second stage that its own machine feeds", () => {
        expect(partOf(rows(1.5))).toEqual({ machines: [1, 3], inserters: [1, 3, 5, 7], chests: [1] });
    });

    it("makes its half, so that 1.5 copies make 6 a second", () => {
        expect(madeRates(rows(1.5))).toEqual([4, 2]);
    });

    it("leaves two whole copies as they are, at 8 a second", () => {
        expect(layoutOf(rows(2)).copies.later).toEqual(["whole"]);
        expect(madeRates(rows(2))).toEqual([4, 4]);
    });

    it("holds the one machine that both halves feed whole, fed by its own half alone", () => {
        const joined = build([...gears, belts[0]], [...takers, arm(3, "machine 1", "machine 3"), arm(4, "machine 2", "machine 3"),
            arm(5, "chest 1", "machine 3"), arm(6, "chest 1", "machine 3"), arm(7, "machine 3", "belt 2"), arm(8, "machine 3", "belt 2")]);
        expect(partOf(joined)).toEqual({ machines: [1, 3], inserters: [1, 3, 5, 6, 7, 8], chests: [1] });
    });

    it("holds the second stage behind a chest, and the chest that its output goes into", () => {
        const behind_chest = build([...gears, ...belts], [...takers, arm(3, "machine 1", "chest 2"), arm(4, "machine 2", "chest 3"),
            arm(5, "chest 1", "machine 3"), arm(6, "chest 1", "machine 4"), arm(7, "machine 3", "chest 4"), arm(8, "machine 4", "chest 5"),
            arm(9, "chest 2", "machine 3"), arm(10, "chest 3", "machine 4"), arm(11, "chest 4", "belt 2"), arm(12, "chest 5", "belt 2")],
        [buffer(2), buffer(3), buffer(4, "transport-belt"), buffer(5, "transport-belt")]);
        expect(partOf(behind_chest)).toEqual({ machines: [1, 3], inserters: [1, 3, 5, 7, 9, 11], chests: [1, 2, 4] });
    });

    it("holds the second stage behind a machine that places its results into it", () => {
        // recyclers make the plates out of gears from the lane, and the belt machines take their own gears from chest 1
        const recycler = (id: number, sink: number) => machine(id, "iron-gear-wheel-recycling", { prototype: "recycler", crafting_speed: 0.5, result_target: at(`machine ${sink}`) });
        const placed = build([recycler(1, 3), recycler(2, 4), ...belts], [...takers, arm(5, "chest 1", "machine 3"), arm(6, "chest 1", "machine 4"),
            arm(7, "machine 3", "belt 2"), arm(8, "machine 4", "belt 2")], [], 1.5, { lane: "iron-gear-wheel", stock: "iron-gear-wheel" });
        expect(partOf(placed)).toEqual({ machines: [1, 3], inserters: [1, 5, 7], chests: [1] });
    });

    it("goes on through a third stage, and leaves out the branch that depends on the other half alone", () => {
        const third = build([...gears, ...belts, machine(5, "underground-belt")], [...takers, arm(3, "machine 1", "machine 3"), arm(4, "machine 2", "machine 4"),
            arm(5, "chest 1", "machine 3"), arm(6, "chest 1", "machine 4"), arm(7, "machine 3", "machine 5"), arm(8, "machine 4", "machine 5"),
            arm(9, "chest 1", "machine 5"), arm(10, "machine 5", "belt 2")]);
        expect(partOf(third)).toEqual({ machines: [1, 3, 5], inserters: [1, 3, 5, 7, 9, 10], chests: [1] });
    });

    it("leaves out a machine upstream whose own taker stays out", () => {
        // both gear machines feed belt machine 3, which takes its plates from the lane too, by inserter 5: two of the three takers are chosen
        const upstream = build([...gears, belts[0]], [...takers, laneArm(5, "machine 3", 2.5), arm(3, "machine 1", "machine 3"),
            arm(4, "machine 2", "machine 3"), arm(7, "machine 3", "belt 2")]);
        expect(partOf(upstream)).toEqual({ machines: [1, 3], inserters: [1, 3, 5, 7], chests: [] });
    });

    it("ends before a second stage that takes from the shared lane itself by an inserter left out, as before", () => {
        // the belt machines take their plates from the lane, downstream of the gear machines
        const own_lane = build([...gears, ...belts], [...takers, laneArm(5, "machine 3", 5.5), laneArm(6, "machine 4", 6.5),
            arm(3, "machine 1", "machine 3"), arm(4, "machine 2", "machine 4"), arm(7, "machine 3", "belt 2"), arm(8, "machine 4", "belt 2")]);
        expect(partOf(own_lane)).toEqual({ machines: [1, 2], inserters: [1, 2], chests: [] });
    });

    describe("before a last stage that takes from the shared lane itself by an inserter left out", () => {
        // gear machine 1 feeds belt machine 3, which feeds underground belt machine 5; the other half is machines 2, 4 and 6
        const last = [machine(5, "underground-belt"), machine(6, "underground-belt")];
        const arms = [...takers, laneArm(9, "machine 5", 5.5), laneArm(10, "machine 6", 6.5), arm(3, "machine 1", "machine 3"), arm(4, "machine 2", "machine 4"),
            arm(5, "chest 1", "machine 3"), arm(6, "chest 1", "machine 4"), arm(11, "machine 5", "belt 2"), arm(12, "machine 6", "belt 2")];
        const direct = [arm(7, "machine 3", "machine 5"), arm(8, "machine 4", "machine 6")];

        it("ends before a stage whose results go only to that one, straight or through a chest", () => {
            const first_stage = { machines: [1, 2], inserters: [1, 2], chests: [] };
            expect(partOf(build([...gears, ...belts, ...last], [...arms, ...direct]))).toEqual(first_stage);
            const through_chest = [arm(7, "machine 3", "chest 2"), arm(8, "machine 4", "chest 2"), arm(13, "chest 2", "machine 5"), arm(14, "chest 2", "machine 6")];
            expect(partOf(build([...gears, ...belts, ...last], [...arms, ...through_chest], [buffer(2, "transport-belt")]))).toEqual(first_stage);
        });

        it("ends before each stage that leads only there", () => {
            const recyclers = [3, 4].map(id => machine(id, "iron-gear-wheel-recycling", { prototype: "recycler", crafting_speed: 0.5 }));
            const later_belts = [machine(7, "transport-belt"), machine(8, "transport-belt")];
            const chain = [arm(7, "machine 3", "machine 7"), arm(8, "machine 4", "machine 8"), arm(13, "machine 7", "machine 5"), arm(14, "machine 8", "machine 6")];
            // the recyclers take no plates, so the inserters 5 and 6 of the other tests are not here
            const inserters = [...arms.filter(({ id }) => id !== 5 && id !== 6), ...chain];
            expect(partOf(build([...gears, ...recyclers, ...later_belts, ...last], inserters))).toEqual({ machines: [1, 2], inserters: [1, 2], chests: [] });
        });

        it("ends before a last stage that takes the belts out of a car that holds the plates for the other stage", () => {
            const plates = { filters: [n("iron-plate")] }, results = { filters: [n("transport-belt")] };
            const car = [arm(5, "chest 2", "machine 3", plates), arm(6, "chest 2", "machine 4", plates), arm(7, "machine 3", "chest 2"), arm(8, "machine 4", "chest 2"),
                arm(9, "chest 1", "chest 2"), arm(13, "chest 2", "machine 5", results), arm(14, "chest 2", "machine 6", results)];
            const lane_takers = [laneArm(15, "machine 5", 5.5), laneArm(16, "machine 6", 6.5)];
            const outs = [arm(11, "machine 5", "belt 2"), arm(12, "machine 6", "belt 2")];
            expect(partOf(build([...gears, ...belts, ...last], [...takers, ...lane_takers, ...outs, arm(3, "machine 1", "machine 3"), arm(4, "machine 2", "machine 4"), ...car],
                [{ id: 2, type: "car" }]))).toEqual({ machines: [1, 2], inserters: [1, 2], chests: [] });
        });

        it("holds a stage whose results also go to a belt or to a chest that nothing takes from", () => {
            const to = (sink: End) => {
                const config = build([...gears, ...belts, ...last], [...arms, ...direct, arm(13, "machine 3", sink), arm(14, "machine 4", sink)], [buffer(2, "transport-belt")]);
                return partOf({ ...config, chests: config.chests!.map(chest => chest.id === 1 ? { ...chest, remove_unfiltered_items: true } : chest) } as Config);
            };
            const held = { machines: [1, 2, 3, 4], inserters: [1, 2, 3, 4, 5, 6, 13, 14] };
            expect(to("belt 2")).toEqual({ ...held, chests: [1] });
            expect(to("chest 2")).toEqual({ ...held, chests: [1, 2] });
            expect(to("chest 1")).toEqual({ ...held, chests: [1] });
        });
    });

    it("holds a second stage that nothing takes from", () => {
        const config = rows(1.5);
        expect(partOf({ ...config, inserters: config.inserters.filter(({ id }) => id !== 7 && id !== 8) })).toEqual({ machines: [1, 3], inserters: [1, 3, 5], chests: [1] });
    });

    it("holds the one machine that both halves feed where one of its two plate buffers is filled", () => {
        const joined = build([...gears, belts[0]], [...takers, laneArm(9, "chest 2", 2.5), laneArm(10, "chest 3", 6.5), arm(3, "machine 1", "machine 3"),
            arm(4, "machine 2", "machine 3"), arm(5, "chest 2", "machine 3"), arm(6, "chest 3", "machine 3"), arm(7, "machine 3", "belt 2"), arm(8, "machine 3", "belt 2")],
        [buffer(2, "iron-plate"), buffer(3, "iron-plate")]);
        expect(partOf(joined)).toEqual({ machines: [1, 3], inserters: [1, 3, 5, 7, 8, 9], chests: [2] });
        expect(madeRates(joined)).toEqual([4, 4]);
    });

    it("ends before machine 3 when only the buffer of an inserter that stays out feeds it", () => {
        const joined = build([...gears, belts[0]], [...takers, laneArm(10, "chest 3", 6.5), arm(3, "machine 1", "machine 3"), arm(4, "machine 2", "machine 3"),
            arm(6, "chest 3", "machine 3"), arm(7, "machine 3", "belt 2")], [buffer(3, "iron-plate")]);
        expect(partOf(joined)).toEqual({ machines: [1, 2], inserters: [1, 2], chests: [] });
    });

    it("leaves out the other half where the results go into the infinity chest that supplies both", () => {
        const config = build([...gears, ...belts], [...takers, arm(3, "machine 1", "machine 3"), arm(4, "machine 2", "machine 4"), arm(5, "chest 1", "machine 3"),
            arm(6, "chest 1", "machine 4"), arm(7, "machine 3", "chest 1"), arm(8, "machine 4", "chest 1")]);
        const stock_and_bin = { ...config, chests: config.chests!.map(chest => ({ ...chest, remove_unfiltered_items: true })) } as Config;
        expect(partOf(stock_and_bin)).toEqual({ machines: [1, 3], inserters: [1, 3, 5, 7], chests: [1] });
    });

    it("leaves out a machine that has all but one of its ingredients", () => {
        // gear machine 1 and plate buffer 1 feed both inserter machines, and only the taker of machine 4 on the circuit lane is chosen
        const config = build([gears[0], machine(3, "inserter"), machine(4, "inserter")], [takers[0], laneArm(2, "machine 1", 4.5), laneArm(9, "chest 1", 2.5),
            arm(3, "machine 1", "machine 3"), arm(4, "machine 1", "machine 4"), arm(5, "chest 1", "machine 3"), arm(6, "chest 1", "machine 4"),
            arm(7, "machine 3", "belt 2"), arm(8, "machine 4", "belt 2"), arm(10, "belt 3", "machine 3", { position: { x: 6.5, y: 0.5 } }),
            arm(11, "belt 3", "machine 4", { position: { x: 1.5, y: 0.5 } })], [], 1.5, { product: "inserter", third_lane: "electronic-circuit" });
        const with_buffer = { ...config, chests: [buffer(1, "iron-plate")] } as Config;
        expect(partOf(with_buffer, [1, 3])).toEqual({ machines: [1, 4], inserters: [1, 4, 6, 8, 9, 11], chests: [1] });
    });

    it("follows each item through a car that holds the plates and the results", () => {
        const plates = { filters: [n("iron-plate")] }, results = { filters: [n("transport-belt")] };
        const config = build([...gears, ...belts], [...takers, arm(3, "machine 1", "machine 3"), arm(4, "machine 2", "machine 4"), arm(5, "chest 2", "machine 3", plates),
            arm(6, "chest 2", "machine 4", plates), arm(7, "machine 3", "chest 2"), arm(8, "machine 4", "chest 2"), arm(9, "chest 1", "chest 2"),
            arm(10, "chest 2", "belt 2", results)], [{ id: 2, type: "car" }]);
        expect(partOf(config)).toEqual({ machines: [1, 3], inserters: [1, 3, 5, 7, 9, 10], chests: [1, 2] });
    });

    it("leaves out a machine that only an impossible transfer reaches", () => {
        // machine 1 makes gears, so a filter for iron plate names an item it never puts into the car
        const plates = { filters: [n("iron-plate")] }, results = { filters: [n("transport-belt")] };
        const car = (more: object[], takers_into_3 = arm(5, "chest 2", "machine 3", plates)) => build([...gears, ...belts], [...takers, arm(3, "machine 1", "machine 3"),
            arm(4, "machine 2", "machine 4"), takers_into_3, arm(6, "chest 2", "machine 4", plates), arm(7, "machine 3", "chest 2"), arm(8, "machine 4", "chest 2"),
            arm(9, "chest 1", "chest 2"), arm(10, "chest 2", "belt 2", results), ...more], [{ id: 2, type: "car" }]);
        const without = car([]), with_impossible = car([arm(12, "machine 1", "chest 2", plates)]);
        expect(partOf(with_impossible)).toEqual(partOf(without));
        expect(madeRates(with_impossible)).toEqual(madeRates(without));
    });

    it("leaves out a machine whose missing ingredient is only named in a filter", () => {
        // the plate buffer never holds circuits, so a filter that names them must not bring them to machine 3
        const plates = { filters: [n("iron-plate")] }, both = { filters: [n("iron-plate"), n("electronic-circuit")] };
        const config = (filters: object) => {
            const built = build([gears[0], machine(3, "inserter"), machine(4, "inserter")], [takers[0], laneArm(2, "machine 1", 4.5), laneArm(9, "chest 1", 2.5),
                arm(3, "machine 1", "machine 3"), arm(4, "machine 1", "machine 4"), arm(5, "chest 1", "machine 3", filters), arm(6, "chest 1", "machine 4"),
                arm(7, "machine 3", "belt 2"), arm(8, "machine 4", "belt 2"), arm(10, "belt 3", "machine 3", { position: { x: 6.5, y: 0.5 } }),
                arm(11, "belt 3", "machine 4", { position: { x: 1.5, y: 0.5 } })], [], 1.5, { product: "inserter", third_lane: "electronic-circuit" });
            return { ...built, chests: [buffer(1, "iron-plate")] } as Config;
        };
        expect(partOf(config(both), [1, 3])).toEqual(partOf(config(plates), [1, 3]));
    });

    it("leaves out an inserter whose item only a machine that stays out brings", () => {
        // cars 2 and 4 pass on plates and copper cable; machine 4 alone makes the cable, and nothing in the part copy needs it
        const only = (...names: string[]) => ({ filters: names.map(n) });
        const copper = { id: 3, type: "infinity-chest", item_filter: [{ item_name: n("copper-plate"), request_count: 100 }] };
        const built = build([...gears, belts[0], machine(4, "copper-cable")], [...takers, arm(3, "machine 1", "machine 3"), arm(4, "machine 2", "machine 3"),
            arm(5, "chest 4", "machine 3", only("iron-plate")), arm(6, "chest 3", "machine 4"), arm(7, "machine 3", "belt 2"), arm(8, "machine 4", "chest 2"),
            arm(9, "chest 1", "chest 2"), arm(10, "chest 4", "chest 1", only("copper-cable")), arm(12, "chest 2", "chest 4", only("iron-plate", "copper-cable"))],
        [{ id: 2, type: "car" }, copper, { id: 4, type: "car" }]);
        const config = { ...built, chests: built.chests!.map(chest => chest.id === 1 ? { ...chest, remove_unfiltered_items: true } : chest) } as Config;
        expect(partOf(config)).toEqual({ machines: [1, 3], inserters: [1, 3, 5, 7, 9, 12], chests: [1, 2, 4] });
    });

    it("leaves out a machine that only an inserter without a fitting item reaches", () => {
        // gear machine 5 takes plates from the stock and feeds machine 4; the unfiltered arm 12 puts no gear into the plate-only machine 5
        const built = (more: object[]) => build([...gears, ...belts, machine(5, "iron-gear-wheel")], [...takers, arm(3, "machine 1", "machine 3"),
            arm(4, "machine 2", "machine 3"), arm(5, "chest 1", "machine 3"), arm(6, "chest 1", "machine 4"), arm(7, "machine 3", "belt 2"),
            arm(8, "machine 4", "belt 2"), arm(9, "chest 1", "machine 5"), arm(10, "machine 5", "machine 4"), ...more]);
        const without = built([]), with_arm = built([arm(12, "machine 1", "machine 5")]);
        expect(partOf(with_arm)).toEqual(partOf(without));
        expect(madeRates(with_arm)).toEqual([4, 2]);
        expect(madeRates(without)).toEqual([4, 2]);
    });

    it("leaves out a machine whose missing circuits are only named in a filter, from the plate stock", () => {
        const plates = { filters: [n("iron-plate")] }, both = { filters: [n("iron-plate"), n("electronic-circuit")] };
        const config = (filters: object) => build([gears[0], machine(3, "inserter"), machine(4, "inserter")], [takers[0], laneArm(2, "machine 1", 4.5),
            arm(3, "machine 1", "machine 3"), arm(4, "machine 1", "machine 4"), arm(5, "chest 1", "machine 3", filters), arm(6, "chest 1", "machine 4"),
            arm(7, "machine 3", "belt 2"), arm(8, "machine 4", "belt 2"), arm(10, "belt 3", "machine 3", { position: { x: 6.5, y: 0.5 } }),
            arm(11, "belt 3", "machine 4", { position: { x: 1.5, y: 0.5 } })], [], 1.5, { product: "inserter", third_lane: "electronic-circuit" });
        expect(partOf(config(both), [1, 3])).toEqual(partOf(config(plates), [1, 3]));
        expect(partOf(config(plates), [1, 3]).machines).toEqual([1, 4]);
    });

    it("keeps an inserter that takes what a car holds at the start", () => {
        // car 2 starts with plates in its first two slots, and takes belts in the 16 slots after them
        const plates = { filters: [n("iron-plate")] };
        const car = { id: 2, type: "car", contents: [{ slot: 1, item: n("iron-plate"), count: 100 }, { slot: 2, item: n("iron-plate"), count: 100 }],
            slot_filters: Array.from({ length: 16 }, (_, i) => ({ slot: i + 3, item: n("transport-belt") })) };
        const config = build([...gears, ...belts], [...takers, arm(3, "machine 1", "machine 3"), arm(4, "machine 2", "machine 4"), arm(5, "chest 2", "machine 3", plates),
            arm(6, "chest 2", "machine 4", plates), arm(7, "machine 3", "chest 2"), arm(8, "machine 4", "chest 2"), arm(11, "chest 1", "machine 3"),
            arm(12, "chest 1", "machine 4"), arm(10, "chest 2", "belt 2", { filters: [n("transport-belt")] })], [car]);
        expect(partOf(config).inserters).toContain(5);
    });

    it("holds a car's own stock where the inserters that refill it stay out", () => {
        // car 2 starts with plates; taker 10 and taker 9 bring plates to machine 1 and to buffer 3, which refills the car through arm 11
        const plates4 = Array.from({ length: 4 }, (_, i) => ({ slot: i + 1, item: n("iron-plate"), count: 100 }));
        const stocked = (more: object[]) => build([...gears, ...belts], [...takers, laneArm(10, "machine 1", 2.5), laneArm(9, "chest 3", 6.5),
            arm(3, "machine 1", "machine 3"), arm(4, "machine 2", "machine 4"), arm(5, "chest 2", "machine 3"), arm(6, "chest 1", "machine 4"),
            arm(7, "machine 3", "belt 2"), arm(8, "machine 4", "belt 2"), ...more], [{ id: 2, type: "car", contents: plates4 }, buffer(3, "iron-plate")]);
        const without = stocked([]);
        expect(partOf(without)).toEqual({ machines: [1, 3], inserters: [1, 3, 5, 7, 10], chests: [2] });
        expect(madeRates(without)).toEqual([4, 2]);
    });

    it("leaves out machine 3 where the other half's taker refills the car, so the half copy makes 0 there", () => {
        // a known limit: the car's plates come from buffer 3, which the other half's taker fills; machine 3 is the other half's
        const plates4 = Array.from({ length: 4 }, (_, i) => ({ slot: i + 1, item: n("iron-plate"), count: 100 }));
        const with_refill = build([...gears, ...belts], [...takers, laneArm(10, "machine 1", 2.5), laneArm(9, "chest 3", 6.5),
            arm(3, "machine 1", "machine 3"), arm(4, "machine 2", "machine 4"), arm(5, "chest 2", "machine 3"), arm(6, "chest 1", "machine 4"),
            arm(7, "machine 3", "belt 2"), arm(8, "machine 4", "belt 2"), arm(11, "chest 3", "chest 2")],
        [{ id: 2, type: "car", contents: plates4 }, buffer(3, "iron-plate")]);
        expect(partOf(with_refill)).toEqual({ machines: [1], inserters: [1, 10], chests: [] });
        expect(madeRates(with_refill)).toEqual([4, 0]);
    });

    it("holds a car's own stock where the machine that refills it stays out", () => {
        // car 2 starts with gears, and machine 2 would refill it, but machine 2 is held only by the taker that stays out
        const gears10 = Array.from({ length: 10 }, (_, i) => ({ slot: i + 1, item: n("iron-gear-wheel"), count: 100 }));
        const config = build([machine(2, "iron-gear-wheel"), machine(3, "transport-belt")], [laneArm(1, "machine 3", 0.5), laneArm(2, "machine 2", 4.5),
            arm(4, "machine 2", "chest 2"), arm(5, "chest 2", "machine 3"), arm(7, "machine 3", "belt 2"), arm(8, "machine 3", "belt 2")],
        [{ id: 2, type: "car", contents: gears10 }]);
        const part = partOf(config);
        expect(part.chests).toContain(2);
        expect(part.inserters).toContain(5);
        expect(part.machines).not.toContain(2);
        expect(part.inserters).not.toContain(4);
        expect(madeRates(config)).toEqual([4, 4]);
    });

    it("passes nothing on through an infinity chest that only removes an item", () => {
        // chest 2 has a row for gears at count 0, so it takes only gears, and nothing put into it goes on to machine 4
        const gearRow = (count: number) => [{ item_name: n("iron-gear-wheel"), request_count: count }];
        const stocked = (more: object[]) => build([...gears, ...belts], [...takers, arm(3, "machine 1", "machine 3"), arm(4, "machine 2", "machine 3"),
            arm(5, "chest 1", "machine 3"), arm(6, "chest 1", "machine 4"), arm(7, "machine 3", "belt 2"), arm(8, "machine 4", "belt 2"),
            arm(11, "chest 3", "machine 4"), arm(12, "machine 1", "chest 2", { prototype: "inserter", quality: "normal", stack_size: 1 }), ...more],
        [{ id: 2, type: "infinity-chest", item_filter: gearRow(0) }, { id: 3, type: "infinity-chest", item_filter: gearRow(100) }]);
        const without = stocked([]), with_pass = stocked([arm(10, "chest 2", "machine 4", { filters: [n("iron-gear-wheel")] })]);
        expect(partOf(with_pass)).toEqual(partOf(without));
        expect(madeRates(with_pass)).toEqual([4, 2]);
    });

    it("holds a stage whose results stay in the car that holds the plates", () => {
        const plates = { filters: [n("iron-plate")] };
        const slot_filters = Array.from({ length: 16 }, (_, i) => ({ slot: i + 1, item: n("transport-belt") }));
        const config = build([...gears, ...belts], [...takers, arm(3, "machine 1", "machine 3"), arm(4, "machine 2", "machine 4"), arm(5, "chest 2", "machine 3", plates),
            arm(6, "chest 2", "machine 4", plates), arm(7, "machine 3", "chest 2"), arm(8, "machine 4", "chest 2"), arm(9, "chest 1", "chest 2")],
        [{ id: 2, type: "car", slot_filters }]);
        expect(partOf(config)).toEqual({ machines: [1, 3], inserters: [1, 3, 5, 7, 9], chests: [1, 2] });
        expect(madeRates(config)).toEqual([4, 2]);
    });

    it("leaves out a machine that only puts its results into the car that holds the plates", () => {
        const plates = { filters: [n("iron-plate")] }, results = { filters: [n("transport-belt")] };
        const gear_stock = { id: 3, type: "infinity-chest", item_filter: [{ item_name: n("iron-gear-wheel"), request_count: 100 }] };
        const config = build([...gears, ...belts], [takers[0], takers[1], arm(3, "machine 1", "machine 3"), arm(4, "machine 2", "machine 3"),
            arm(5, "chest 2", "machine 3", plates), arm(6, "chest 2", "machine 4", plates), arm(7, "machine 3", "belt 2"), arm(8, "machine 4", "chest 2"),
            arm(9, "chest 1", "chest 2"), arm(10, "chest 2", "belt 2", results), arm(11, "chest 3", "machine 4")], [{ id: 2, type: "car" }, gear_stock]);
        expect(partOf(config)).toEqual({ machines: [1, 3], inserters: [1, 3, 5, 7, 9], chests: [1, 2] });
        expect(madeRates(config)).toEqual([4, 2]);
    });

    it("leaves out a loop whose inserter at the shared lane stays out, and what only the loop feeds", () => {
        // each enrichment gives back a part of its uranium-238 through a chest; machine 2 alone makes the uranium-235 of machine 4
        const u235 = { filters: [n("uranium-235")] }, u238 = { filters: [n("uranium-238")] };
        const loop = (id: number, chest: number) => [arm(10 + id, `machine ${id}`, `chest ${chest}`, u238), arm(20 + id, `chest ${chest}`, `machine ${id}`), arm(30 + id, `machine ${id}`, `machine ${id}`, u235)];
        const config = build([1, 2].map(id => machine(id, "kovarex-enrichment-process", { prototype: "centrifuge" }))
            .concat(machine(3, "nuclear-fuel", { prototype: "centrifuge" }), machine(4, "uranium-fuel-cell")),
        [...takers, ...loop(1, 2), ...loop(2, 3), arm(3, "machine 1", "machine 3", u235), arm(4, "machine 2", "machine 3", u235), arm(5, "chest 1", "machine 3"),
            arm(6, "machine 1", "machine 4", u238), arm(7, "machine 2", "machine 4", u235), arm(8, "chest 4", "machine 4"), arm(9, "machine 3", "belt 2"), arm(10, "machine 4", "belt 2")],
        [buffer(2, "uranium-238"), buffer(3, "uranium-238"), { id: 4, type: "infinity-chest", item_filter: [{ item_name: n("iron-plate"), request_count: 100 }] }],
        1.5, { lane: "uranium-238", stock: "rocket-fuel", product: "nuclear-fuel" });
        expect(partOf(config)).toEqual({ machines: [1, 3], inserters: [1, 3, 5, 9, 11, 21, 31], chests: [1, 2] });
    });

    it("leaves out a machine that gets its own ingredient only from a machine that stays out", async () => {
        // egg machines 3 and 4 each get their eggs from the other one, and the nutrients of machine 4 come from inserter 2, which is not chosen
        const config = await loadConfigFromFile(config_paths.AGRICULTURAL_SCIENCE_250);
        expect(partOf({ ...config, setpoint: { ...config.setpoint, copies: 1.5 } }, [1, 2])).toEqual({ machines: [1, 5], inserters: [1, 11], chests: [] });
    });
});

describe("a car that no slot can take the gears of a machine into", () => {
    // gear machine 1 feeds belt machine 3; car 2 starts with 100 plates in slot 1, and the slots after it are blocked
    const gear_stock = { id: 3, type: "infinity-chest", item_filter: [{ item_name: n("iron-gear-wheel"), request_count: 100 }] };
    const carWith = (slot_filters: object[]) => ({ id: 2, type: "car", contents: [{ slot: 1, item: n("iron-plate"), count: 100 }], slot_filters });
    const blockedFrom = (first: number, last = 80) => Array.from({ length: last - first + 1 }, (_, i) => ({ slot: i + first, blocked: true }));
    /** The build with machine 4 fed by stock 1 alone, or, with `lane4`, also by taker 2 of the shared lane (the other half's) */
    const row = (car: object, extra: object[] = [], lane4 = false) => build([gears[0], ...belts], [laneArm(1, "machine 3", 0.5),
        ...(lane4 ? [laneArm(2, "machine 4", 4.5)] : []), arm(3, "machine 1", "machine 3"), arm(5, "chest 1", "machine 1"), arm(6, "chest 1", "machine 4"),
        arm(7, "machine 3", "belt 2"), arm(8, "machine 4", "belt 2"), arm(9, "machine 1", "chest 2"), arm(11, "chest 3", "machine 4"), ...extra], [car, gear_stock]);
    /** Inserter 10 takes gears from the car to machine 4; inserter 12 takes the plates out of the car to machine 3 */
    const gears_out = arm(10, "chest 2", "machine 4", { filters: [n("iron-gear-wheel")] });
    const plates_out = arm(12, "chest 2", "machine 3", { filters: [n("iron-plate")] });

    it("leaves the car's gears out, so machine 4 is not joined to machine 1, with or without the inserter that takes gears from it", () => {
        const full = carWith(blockedFrom(2));
        expect(partOf(row(full, [gears_out]))).toEqual(partOf(row(full)));
        expect(madeRates(row(full, [gears_out]))).toEqual([4, 2]);
        expect(madeRates(row(full))).toEqual([4, 2]);
    });

    it("lets the gears in when one slot is empty and unblocked, and with taker 2 leaves machine 4 out", () => {
        const one_free = carWith(blockedFrom(2, 79));
        expect(partOf(row(one_free, [gears_out], true)).machines).toEqual([1, 3]);
        expect(madeRates(row(one_free, [gears_out], true))).toEqual([4, 2]);
    });

    it("lets the gears in when one slot is empty and unblocked, and without taker 2 machine 4 only shares the gear machine", () => {
        const one_free = carWith(blockedFrom(2, 79));
        expect(partOf(row(one_free, [gears_out])).machines).toEqual([1, 3]);
        expect(madeRates(row(one_free, [gears_out]))).toEqual([4, 2]);
    });

    it("lets the gears in when an inserter takes the plates out of the car, and with taker 2 leaves machine 4 out", () => {
        const full = carWith(blockedFrom(2));
        expect(partOf(row(full, [plates_out], true)).machines).toEqual([1, 3]);
        expect(madeRates(row(full, [plates_out], true))).toEqual([4, 2]);
        expect(partOf(row(full, [gears_out, plates_out], true)).machines).toEqual([1, 3]);
        expect(madeRates(row(full, [gears_out, plates_out], true))).toEqual([4, 2]);
    });

    it("lets the gears in when an inserter takes the plates out of the car, and without taker 2 machine 4 only shares the gear machine", () => {
        const full = carWith(blockedFrom(2));
        expect(partOf(row(full, [plates_out])).machines).toEqual([1, 3]);
        expect(madeRates(row(full, [plates_out]))).toEqual([4, 2]);
        expect(partOf(row(full, [gears_out, plates_out])).machines).toEqual([1, 3]);
        expect(madeRates(row(full, [gears_out, plates_out]))).toEqual([4, 2]);
    });

    it("leaves out the gears of a permanently full car, also with a second full car that nothing empties ", () => {
        // car 2 and car 4 both start full of plates; arm 12 puts plates into car 4 and nothing takes them out
        const full = carWith(blockedFrom(2));
        const second = { id: 4, type: "car", contents: [{ slot: 1, item: n("iron-plate"), count: 100 }], slot_filters: blockedFrom(2) };
        const config = build([gears[0], ...belts], [laneArm(1, "machine 3", 0.5), arm(3, "machine 1", "machine 3"), arm(5, "chest 1", "machine 1"),
            arm(6, "chest 1", "machine 4"), arm(7, "machine 3", "belt 2"), arm(8, "machine 4", "belt 2"), arm(9, "machine 1", "chest 2"),
            arm(11, "chest 3", "machine 4"), arm(10, "chest 2", "machine 4", { filters: [n("iron-gear-wheel")] }),
            arm(12, "chest 2", "chest 4", { filters: [n("iron-plate")] })], [full, second, gear_stock]);
        expect(partOf(config).machines).toEqual([1, 3]);
        expect(madeRates(config)).toEqual([4, 2]);
    });
});

describe("a machine that a taker of the other half brings things into", () => {
    // gear machine 1 feeds belt machines 3 and 4; taker 2 is the other half's, and it brings plates into machine 4 on the way
    const sharedGears = (extra: object[] = [], chests: object[] = []) => build([gears[0], ...belts], [laneArm(1, "machine 3", 0.5), laneArm(2, "machine 4", 4.5),
        arm(3, "machine 1", "machine 3"), arm(4, "machine 1", "machine 4"), arm(5, "chest 1", "machine 1"), arm(6, "chest 1", "machine 4"),
        arm(7, "machine 3", "belt 2"), arm(8, "machine 4", "belt 2"), arm(9, "chest 1", "machine 3"), ...extra], chests);

    it("does not join machine 4 to machine 1, which feeds it with gears, so the half copy makes its 2 a second", () => {
        expect(partOf(sharedGears())).toEqual({ machines: [1, 3], inserters: [1, 3, 5, 7, 9], chests: [1] });
        expect(madeRates(sharedGears())).toEqual([4, 2]);
    });

    it("does not join machine 4 when the other half's taker feeds a buffer and a car that machine 4 takes from ", () => {
        // taker 2 puts plates into buffer 2, which car 3 takes one plate from the start, and car 3 feeds machine 4 with them
        const config = build([gears[0], ...belts], [laneArm(1, "machine 3", 0.5), laneArm(2, "chest 2", 4.5), arm(3, "machine 1", "machine 3"),
            arm(4, "machine 1", "machine 4"), arm(5, "chest 1", "machine 1"), arm(6, "chest 1", "machine 4"), arm(7, "machine 3", "belt 2"),
            arm(8, "machine 4", "belt 2"), arm(9, "chest 1", "machine 3"), arm(11, "chest 3", "machine 4"), arm(12, "chest 2", "chest 3")],
        [buffer(2, "iron-plate"), { id: 3, type: "car", contents: [{ slot: 1, item: n("iron-plate"), count: 1 }] }]);
        expect(partOf(config).machines).toEqual([1, 3]);
        expect(madeRates(config)).toEqual([4, 2]);
    });

    it("does not join machine 4 when the other half's taker brings plates into a buffer that a car with one plate takes from", () => {
        // taker 3 is the other half's and puts plates into buffer 3; arm 11 refills car 2, which holds one plate and feeds
        // machine 4 with arm 10, which takes anything; machine 1 feeds machines 3 and 4 with gears
        const config = build([gears[0], ...belts], [laneArm(1, "machine 1", 0.5), laneArm(2, "machine 3", 2.5), laneArm(3, "chest 3", 4.5),
            arm(4, "machine 1", "machine 3"), arm(5, "machine 1", "machine 4"), arm(6, "chest 1", "machine 3"), arm(7, "chest 1", "machine 4"),
            arm(8, "machine 3", "belt 2"), arm(9, "machine 4", "belt 2"), arm(10, "chest 2", "machine 4"), arm(11, "chest 3", "chest 2")],
        [buffer(3, "iron-plate"), { id: 2, type: "car", contents: [{ slot: 1, item: n("iron-plate"), count: 1 }] }]);
        expect(partOf(config).machines).toEqual([1, 3]);
        expect(madeRates(config)).toEqual([4, 2]);
    });

    it("does not join machine 4 without arm 9, with taker 2 into machine 3 or without taker 2 ", () => {
        const base = [arm(3, "machine 1", "machine 3"), arm(4, "machine 1", "machine 4"), arm(5, "chest 1", "machine 1"), arm(6, "chest 1", "machine 4"),
            arm(7, "machine 3", "belt 2"), arm(8, "machine 4", "belt 2")];
        const with_taker = build([gears[0], ...belts], [laneArm(1, "machine 3", 0.5), laneArm(2, "machine 3", 4.5), ...base]);
        const without = build([gears[0], ...belts], [laneArm(1, "machine 3", 0.5), ...base]);
        expect(madeRates(with_taker)).toEqual([4, 2]);
        expect(madeRates(without)).toEqual([4, 2]);
    });

    it("keeps machine 4 out where the half holds two of three takers, and the third taker of the lane brings plates into it", () => {
        // taker 3 is the other half's: it brings plates into machine 4, which machine 1 also feeds with gears, so machine 4 is not the half's
        const config = build([gears[0], ...belts], [laneArm(1, "machine 1", 0.5), laneArm(2, "machine 3", 2.5), laneArm(3, "machine 4", 4.5),
            arm(4, "machine 1", "machine 3"), arm(5, "machine 1", "machine 4"), arm(6, "chest 1", "machine 3"), arm(7, "chest 1", "machine 4"),
            arm(8, "machine 3", "belt 2"), arm(9, "machine 4", "belt 2")]);
        expect(partOf(config).machines).toEqual([1, 3]);
        expect(madeRates(config)).toEqual([4, 2]);
    });

    it("adds no later machine where the half already makes belts, also when both halves feed the gear machine", () => {
        // machine 3 makes belts in the first stage, so the half delivers, and machine 4 stays out
        const config = build([gears[0], ...belts], [laneArm(1, "machine 1", 0.5), laneArm(2, "machine 3", 2.5), laneArm(3, "machine 1", 4.5),
            arm(4, "machine 1", "machine 3"), arm(5, "machine 1", "machine 4"), arm(6, "chest 1", "machine 3"), arm(7, "chest 1", "machine 4"),
            arm(8, "machine 3", "belt 2"), arm(9, "machine 4", "belt 2")]);
        expect(partOf(config).machines).toEqual([1, 3]);
        expect(madeRates(config)).toEqual([4, 2]);
    });

    it("adds no later machine where the half already makes belts, with gears alone brought to machine 3", () => {
        // machine 3 makes belts in the first stage, so the half delivers, and machine 4 stays out
        const config = build([gears[0], ...belts], [laneArm(1, "machine 1", 0.5), laneArm(2, "machine 3", 2.5), laneArm(3, "machine 1", 4.5),
            arm(4, "machine 1", "machine 3"), arm(5, "machine 1", "machine 4"), arm(7, "chest 1", "machine 4"),
            arm(8, "machine 3", "belt 2"), arm(9, "machine 4", "belt 2")]);
        expect(partOf(config).machines).toEqual([1, 3]);
        expect(madeRates(config)).toEqual([4, 2]);
    });

    it("leaves out machine 4 behind a full car that holds no room for gears, and says nothing of a rate since the simulation never gets ready", () => {
        // car 2 starts with 100 plates in slot 1, and nothing takes them out: machine 1 cannot put gears in, so machine 4 gets none from the car
        // the build makes no belts in the simulation at all, so only its part is checked
        const full = { id: 2, type: "car", contents: [{ slot: 1, item: n("iron-plate"), count: 100 }], slot_filters: Array.from({ length: 79 }, (_, i) => ({ slot: i + 2, blocked: true })) };
        const config = build([gears[0], belts[1]], [laneArm(1, "machine 1", 0.5), arm(5, "chest 1", "machine 1"), arm(9, "machine 1", "chest 2"),
            arm(10, "chest 2", "machine 4", { filters: [n("iron-gear-wheel")] }), arm(6, "chest 1", "machine 4"), arm(8, "machine 4", "belt 2")], [full]);
        expect(partOf(config).machines).toEqual([1]);
    });

    it("does not join machine 4 when the gears of machine 1 come through a common buffer", () => {
        // machine 1 puts its gears into chest 2 only, and chest 2 feeds machines 3 and 4 with them; taker 2 is the other half's
        const buffered = build([gears[0], ...belts], [laneArm(1, "machine 3", 0.5), laneArm(2, "machine 4", 4.5), arm(3, "chest 2", "machine 3"),
            arm(4, "chest 2", "machine 4"), arm(5, "chest 1", "machine 1"), arm(6, "chest 1", "machine 4"), arm(7, "machine 3", "belt 2"),
            arm(8, "machine 4", "belt 2"), arm(9, "chest 1", "machine 3"), arm(10, "machine 1", "chest 2")], [buffer(2)]);
        expect(partOf(buffered).machines).toEqual([1, 3]);
        expect(madeRates(buffered)).toEqual([4, 2]);
    });

    it("does not join machine 4 when the other half's taker brings its plates through a plate buffer", () => {
        const buffered = build([gears[0], ...belts], [laneArm(1, "machine 3", 0.5), laneArm(2, "chest 3", 4.5), arm(3, "machine 1", "machine 3"),
            arm(4, "machine 1", "machine 4"), arm(5, "chest 1", "machine 1"), arm(6, "chest 1", "machine 4"), arm(7, "machine 3", "belt 2"),
            arm(8, "machine 4", "belt 2"), arm(9, "chest 1", "machine 3"), arm(11, "chest 3", "machine 4")], [buffer(3, "iron-plate")]);
        expect(madeRates(buffered)).toEqual([4, 2]);
    });

    it("holds a gear machine that the other half's taker and the stock both feed, when a machine of this half needs its gears", () => {
        // machine 1 gets plates from taker 2 (the other half's) and from stock 1; machine 3 gets its gears from machine 1 and its plates from taker 1
        const upstream = build([gears[0], belts[0]], [laneArm(1, "machine 3", 0.5), laneArm(2, "machine 1", 4.5), arm(3, "machine 1", "machine 3"),
            arm(5, "chest 1", "machine 1"), arm(6, "chest 1", "machine 3"), arm(7, "machine 3", "belt 2")]);
        expect(partOf(upstream)).toEqual({ machines: [1, 3], inserters: [1, 3, 5, 6, 7], chests: [1] });
        expect(madeRates(upstream)).toEqual([2, 2]);
    });
});
