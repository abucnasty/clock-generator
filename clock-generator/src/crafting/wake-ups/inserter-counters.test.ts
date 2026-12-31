import { ItemMap, itemRef } from "../../data/item-ref";
import { describe, expect, it } from "vitest";
import path from "path";
import { loadConfigFromFile } from "../../config/loader";
import { ConfigSchema } from "../../config/schema";
import { withEveryLaneEnd } from "../../entities/traits/lane-ends";
import { game_fixture_paths } from "../../../tests/game/helpers/fixture-paths";
import { CountedInserter, countedInserters, countersOfStock, countersOfTallies, type InserterTally, partHandWaitTicksOf, withNetwork, withPartHandWaitTicks } from "./inserter-counters";
import { StockRecording } from "./machine-stock";
import { FactorioBlueprint } from "../../blueprints/blueprint";

const WORKING = "working";
const SOURCE = "waiting_for_source_items";
const SPACE = "waiting_for_space_in_destination";
const OFF = "disabled_by_control_behavior";

/** The items in the output of a machine that places one in each tick it finishes a craft, as a recorded stock holds them */
const placedAtFinish = (products_finished: number[]) => [{ item: itemRef("iron-plate"), series: products_finished.map((done, tick) => done > (products_finished[tick - 1] ?? 0) ? 1 : 0) }];

/** A stock of one inserter and one machine, `machine:1`, that finishes a craft in each of `crafts_at` */
function stockOf(states: string[], held: number[], crafts_at: number[] = [], inserter_id = "inserter:1", at_pickup_in: number[] = [], places_results = false): StockRecording {
    let finished = 0;
    const products_finished = states.map((_, tick) => finished += crafts_at.filter(it => it === tick).length);
    return {
        ticks: states.length,
        machines: [{ machine_id: "machine:1", products_finished, crafts_started: states.map(() => 0), outputs: places_results ? placedAtFinish(products_finished) : [] }],
        inserters: [{ inserter_id, held, held_item: held.map(count => count > 0 ? itemRef("iron-plate") : null), factorio_state: states, at_pickup: states.map((_, tick) => at_pickup_in.includes(tick)) }],
    } as unknown as StockRecording;
}

function inserter(ends: Partial<CountedInserter> = {}): CountedInserter {
    return { inserter_id: "inserter:1", source_machine_id: "machine:1", sink_machine_id: null, return_ticks: 3,
        pickup_kind: "machine", drop_kind: "belt", hand_size: 4, hand_sizes: new ItemMap(), stack_size: 4, handSizeOf: () => 4, ...ends };
}

const BUILD = { copies: 1 };
const of = (stock: StockRecording, ends?: Partial<CountedInserter>, build = BUILD) => countersOfStock(stock, [inserter(ends)], 0, build);
/** Counts a minute for a count over `ticks` ticks */
const perMinute = (count: number, ticks: number) => count * 3600 / ticks;

describe("inserter counters", () => {
    it("counts only transitions with an observed predecessor, including empty and one-update spans", () => {
        const cases = [
            { states: [], from: 0, ticks: 0, openings: 0 },
            { states: [WORKING], from: 0, ticks: 0, openings: 0 },
            { states: [OFF, WORKING], from: 0, ticks: 1, openings: 3600 },
            { states: [OFF, WORKING, OFF, WORKING], from: 3, ticks: 1, openings: 3600 },
            { states: [OFF, WORKING], from: 2, ticks: 0, openings: 0 },
        ];
        for (const { states, from, ticks, openings } of cases) {
            const { counters, wake_ups } = countersOfStock(stockOf(states, states.map(() => 0)), [inserter()], from, BUILD);
            expect(counters.ticks).toBe(ticks);
            expect(wake_ups.ticks).toBe(ticks);
            expect(counters.inserters[0].switch_ons_per_minute).toBe(openings);
        }
    });

    it("counts grabs, swings, part hand swings and the grabs beyond one a swing from the hand", () => {
        //              0  1  2  3  4  5  6  7  8  9 10 11 12
        const held =   [0, 0, 2, 2, 4, 4, 4, 0, 0, 0, 3, 0, 0];
        const { counters } = of(stockOf(held.map(() => WORKING), held));
        const count = counters.inserters[0];
        // grabs in ticks 2, 4 and 10; the hand falls to empty in ticks 7 and 11
        expect(count.grabs_per_minute).toBe(perMinute(3, 12));
        expect(count.swings_per_minute).toBe(perMinute(2, 12));
        // the swing of the grab to 3 left with fewer than the hand of 4; the first filled it in two grabs
        expect(count.part_hand_swings_per_minute).toBe(perMinute(1, 12));
        expect(count.extra_grabs_per_minute).toBe(perMinute(1, 12));
    });

    it("counts enabled ticks waiting at the source with items in hand separately from partial swings", () => {
        //               0       1       2                          3                          4       5       6      7       8
        const states = [WORKING, SOURCE, "waiting_for_more_items", "waiting_for_more_items", SOURCE,   OFF,   SPACE, WORKING, WORKING];
        const held =   [0,       0,      2,                         2,                         2,      2,     2,     4,       0];
        const { counters } = of(stockOf(states, held));
        const count = counters.inserters[0];
        // Ticks 2, 3, 4 wait at the source with held > 0 (3 ticks). Tick 1 has held === 0, tick 5 is disabled, tick 6 waits for space.
        // The swing fills to 4 before emptying at tick 8, so part_hand_swings_per_minute is 0 while part-hand wait ticks is 3.
        expect(count.waiting_for_items.ticks_per_minute).toBe(perMinute(4, 8));
        expect(Object.keys(count)).not.toContain("part_hand_wait_ticks_per_minute");
        expect(partHandWaitTicksOf(counters)?.get("inserter:1")).toBe(perMinute(3, 8));
        expect(count.part_hand_swings_per_minute).toBe(0);
    });

    it("counts the hand held at the first counted tick as a grab, so that a swing it ends has a grab (#626)", () => {
        //              0  1  2  3  4  5  6  7  8  9
        const held =   [0, 0, 4, 4, 4, 0, 0, 3, 3, 0];
        // counted from tick 3: the hand grabbed in tick 2 is held at its first tick, and falls to empty in tick 5
        const { counters } = countersOfStock(stockOf(held.map(() => WORKING), held), [inserter()], 3, BUILD);
        const count = counters.inserters[0];
        // ticks 3 to 9 are counted (7 ticks): swings in ticks 5 and 9, the grab to 3 in tick 7, and the hand held at tick 3
        expect(count.swings_per_minute).toBe(perMinute(2, 7));
        expect(count.grabs_per_minute).toBe(perMinute(2, 7));
        expect(count.grabs_per_minute).toBeGreaterThanOrEqual(count.swings_per_minute);
        // the hand held at tick 3 was a full one of 4; the grab to 3 left with fewer
        expect(count.part_hand_swings_per_minute).toBe(perMinute(1, 7));
        expect(count.extra_grabs_per_minute).toBe(0);
    });

    it("counts each grab of a repeat once where a hand is carried from one repeat into the next", () => {
        //                1  2  3  4  5  6
        const repeat =   [1, 4, 4, 0, 0, 1];
        const held = [1, ...repeat, ...repeat];
        // each repeat fills the carried hand in its second tick and begins the next hand in its last
        for (const [from, through] of [[1, 7], [7, 13], [1, 13]]) {
            const { counters } = countersOfStock(stockOf(held.map(() => WORKING), held), [inserter()], from, BUILD, through);
            expect(counters.inserters[0].grabs_per_minute).toBe(perMinute(2, 6));
            expect(counters.inserters[0].swings_per_minute).toBe(perMinute(1, 6));
            expect(counters.inserters[0].extra_grabs_per_minute).toBe(perMinute(1, 6));
        }
    });

    it("does not end a swing at a part hand dropped that stays above empty", () => {
        const held = [0, 0, 4, 4, 2, 2, 0, 0];
        const { counters } = of(stockOf(held.map(() => WORKING), held));
        expect(counters.inserters[0].swings_per_minute).toBe(perMinute(1, 7));
        expect(counters.inserters[0].part_hand_swings_per_minute).toBe(0);
    });

    it("tells a switch-on that finds the arm at rest from one that finds it moving", () => {
        //          0    1    2    3  4  5    6    7  8  9    10 11 12   13   14
        const states = [OFF, OFF, OFF, WORKING, WORKING, OFF, OFF, WORKING, WORKING, OFF, WORKING, WORKING, OFF, OFF, WORKING];
        const held =   [0,   0,   0,   0,       2,       2,   2,   2,       0,       0,   0,       0,       0,   0,   0];
        const { counters } = of(stockOf(states, held));
        const count = counters.inserters[0];
        // on in ticks 3 (hand empty, nothing before: at rest), 7 (a hand), 10 (the hand emptied in tick 8, the arm is still
        // away) and 14 (the arm has been home since tick 11: at rest)
        expect(count.switch_ons_per_minute).toBe(perMinute(4, 14));
        expect(count.switch_ons_at_rest_per_minute).toBe(perMinute(2, 14));
        expect(count.switch_ons_moving_per_minute).toBe(perMinute(2, 14));
        expect(count.switch_offs_per_minute).toBe(perMinute(3, 14));
        expect(counters.wired_inserters).toBe(1);
        expect(counters.unwired_inserters).toBe(0);
        expect(count.network_width).toBeNull();
    });

    it("gives an inserter that is never disabled no edges and no network", () => {
        const { counters } = of(stockOf([SOURCE, WORKING, WORKING, SOURCE], [0, 0, 1, 0]));
        const count = counters.inserters[0];
        expect(count.switch_ons_per_minute + count.switch_offs_per_minute).toBe(0);
        expect(count.network_width).toBe(0);
        expect(counters.wired_inserters).toBe(0);
        expect(counters.unwired_inserters).toBe(1);
    });

    it("counts the crafts the tick after a wake-up, while the inserter is still at its pickup, and no other", () => {
        //          0       1       2       3        4        5       6       7       8       9        10       11
        const states = [SOURCE, SOURCE, SOURCE, WORKING, WORKING, SOURCE, SOURCE, SOURCE, SOURCE, WORKING, WORKING, SOURCE];
        const held =   [0,      0,      0,      2,       2,       0,      0,      0,      0,      2,       2,       0];
        // it is woken in ticks 3 and 9; after the grab of tick 3 it is at its pickup when the craft of tick 4 finishes, after the
        // one of tick 9 it has begun the swing when the craft of tick 10 does
        const { counters, wake_ups } = of(stockOf(states, held, [3, 4, 9, 10], "inserter:1", [3]));
        expect(wake_ups.wake_ups_per_minute).toBe(perMinute(2, 11));
        expect(counters.inserters[0].merged_crafts_per_minute).toBe(perMinute(1, 11));
    });

    it("does not count a craft for a hand that waits for more items: that inserter is woken again", () => {
        const states = [SOURCE, SOURCE, "waiting_for_more_items", "waiting_for_more_items", SOURCE];
        const { counters, wake_ups } = of(stockOf(states, [0, 0, 1, 1, 0], [1, 2, 3], "inserter:1", [1, 2, 3], true));
        expect(wake_ups.wake_ups_per_minute).toBe(perMinute(3, 4));
        expect(counters.inserters[0].merged_crafts_per_minute).toBe(0);
    });

    it("keys the waits by the end they wait at and what is there, and reports no merged crafts for a belt pickup", () => {
        const states = [WORKING, SOURCE, SOURCE, SPACE, WORKING];
        const { counters } = of(stockOf(states, [0, 0, 0, 1, 1]), { pickup_kind: "belt", drop_kind: "chest", source_machine_id: null, pickup_has_backpressure: true }, { copies: 2 });
        const count = counters.inserters[0];
        expect(count.waiting_for_items).toEqual({ end: "source", kind: "belt", ticks_per_minute: perMinute(2, 4) });
        expect(count.waiting_for_space).toEqual({ end: "sink", kind: "chest", ticks_per_minute: perMinute(1, 4) });
        expect(count.working_ticks_per_minute).toBe(perMinute(1, 4));
        expect(count.belt_supply).toBe("backed-up");
        expect(count.merged_crafts_per_minute).toBeUndefined();
        expect(counters.copies).toBe(2);
    });

    it("reports a pickup from a belt as moving where no backpressure is given", () => {
        const { counters } = of(stockOf([WORKING, SOURCE], [0, 0]), { pickup_kind: "belt", drop_kind: "chest", source_machine_id: null });
        expect(counters.inserters[0].belt_supply).toBe("moving");
    });

    it("splits the wake-ups by the list that woke the inserter, and the parts add up to the wake-ups", () => {
        const stock = {
            ticks: 6,
            machines: [1, 2].map(number => ({ machine_id: `machine:${number}`, crafts_started: [0, 1, 1, 2, 2, 3], products_finished: [0, 0, 1, 1, 2, 2], outputs: number === 1 ? [{ item: itemRef("iron-plate"), series: [0, 0, 0, 0, 1, 0] }] : [] })),
            inserters: [{ inserter_id: "inserter:1", held: [0, 0, 0, 0, 0, 0], held_item: [null, null, null, null, null, null], factorio_state: [SPACE, SPACE, SOURCE, SOURCE, SOURCE, SOURCE] }],
        } as unknown as StockRecording;
        const { wake_ups, counters } = countersOfStock(stock, [inserter({ sink_machine_id: "machine:2", drop_kind: "machine" })], 0, BUILD);
        // asleep on the sink list after ticks 0 and 1: machine 2 starts a craft in tick 1; on the source list after ticks 2 to 4, and still on the
        // sink list: machine 2 starts crafts in ticks 3 and 5, and machine 1 finishes in tick 4
        const [wakes] = wake_ups.inserters;
        expect(wakes.input_wake_ups_per_minute).toBe(perMinute(3, 5));
        expect(wakes.output_wake_ups_per_minute).toBe(perMinute(1, 5));
        expect(wakes.input_wake_ups_per_minute + wakes.output_wake_ups_per_minute).toBe(wakes.wake_ups_per_minute);
        expect(counters.inserters[0].input_wake_ups_per_minute).toBe(wakes.input_wake_ups_per_minute);
        expect(counters.inserters[0].output_wake_ups_per_minute).toBe(wakes.output_wake_ups_per_minute);
    });
});

describe("countedInserters", () => {
    it("names every machine that places its results into the chest an inserter takes from, or puts into", () => {
        const at = (id: number) => ({ type: "chest", id }), plate = itemRef("iron-plate");
        const placers = countedInserters(ConfigSchema.parse({
            setpoint: { item: plate, items_per_second: 1, copies: 1 }, belts: [],
            machines: [1, 2].map(id => ({ id, recipe: itemRef("iron-gear-wheel-recycling"), prototype: "recycler", quality: "normal", crafting_speed: 1, productivity: 0, result_target: at(1) })),
            chests: [{ type: "car", id: 1 }, { type: "infinity-chest", id: 2, item_filter: [{ item_name: plate, request_count: 100 }] }],
            inserters: [{ source: at(2), sink: at(1), stack_size: 16, filters: [plate] }, { source: at(1), sink: at(2), stack_size: 16, filters: [plate] }],
        })).map(({ source_placer_ids, sink_placer_ids }) => ({ source_placer_ids, sink_placer_ids }));
        expect(placers).toEqual([{ sink_placer_ids: ["machine:1", "machine:2"] }, { source_placer_ids: ["machine:1", "machine:2"] }]);
    });

    it("names the containers an inserter waits at, and that at a car and a tank each take and each drop wakes all that wait", () => {
        const ends = (type: string, of: "source" | "sink") => {
            const { source_container_id, sink_container_id, source_container_wakes_all, sink_container_wakes_all } = countedInserters(ConfigSchema.parse({
                setpoint: { item: itemRef("iron-gear-wheel"), items_per_second: 1, copies: 1 }, machines: [], belts: [],
                chests: [{ type, id: 1 }, { type: "infinity-chest", id: 2, item_filter: [{ item_name: itemRef("iron-plate"), request_count: 100 }] }],
                inserters: [{ source: { type: "chest", id: 1 }, sink: { type: "chest", id: 2 }, stack_size: 16, filters: [itemRef("iron-plate")] },
                    { source: { type: "chest", id: 2 }, sink: { type: "chest", id: 1 }, stack_size: 16, filters: [itemRef("iron-plate")] }],
            }))[of === "source" ? 0 : 1];
            return { source_container_id, sink_container_id, source_container_wakes_all, sink_container_wakes_all };
        };
        for (const type of ["car", "tank"]) {
            expect(ends(type, "source")).toStrictEqual({ source_container_id: "chest:1", sink_container_id: undefined, source_container_wakes_all: true, sink_container_wakes_all: undefined });
            expect(ends(type, "sink")).toStrictEqual({ source_container_id: undefined, sink_container_id: "chest:1", source_container_wakes_all: undefined, sink_container_wakes_all: true });
        }
        for (const type of ["cargo-wagon", "rocket-silo"]) {
            expect(ends(type, "source")).toEqual({ source_container_id: "chest:1" });
            expect(ends(type, "sink")).toEqual({ sink_container_id: "chest:1" });
        }
    });

it("asks the lanes of a belt pickup whether they have backpressure, and leaves other pickups out", async () => {
        const config = await loadConfigFromFile(path.join(game_fixture_paths.FRONT_UNDERGROUND_EXIT, "config.json"));
        const pickups = (backed: boolean) => countedInserters(withEveryLaneEnd(config, backed ? "dead_end" : "infinite"))
            .map(inserter => [inserter.pickup_kind, inserter.pickup_has_backpressure] as const);
        const moving = pickups(false);
        const backed_up = pickups(true);
        expect(moving.some(([kind]) => kind === "belt")).toBe(true);
        expect(moving.filter(([kind]) => kind === "belt").every(([, backpressure]) => backpressure === false)).toBe(true);
        expect(backed_up.filter(([kind]) => kind === "belt").every(([, backpressure]) => backpressure === true)).toBe(true);
        expect([...moving, ...backed_up].filter(([kind]) => kind !== "belt").every(([, backpressure]) => backpressure === undefined)).toBe(true);
    });
});

describe("withNetwork", () => {
    const decider = (inserters: number[]) => ({ name: "decider-combinator", tags: { clock_generator: { inserters } } });
    const blueprint = { entities: [decider([1, 2, 3]), decider([3]), { name: "decider-combinator" }, { name: "inserter" }] } as unknown as FactorioBlueprint;

    it("gives each wired inserter the width of its widest decider times the copies, and leaves the original as it was", () => {
        const stock = stockOf([OFF, WORKING, OFF, WORKING], [0, 0, 0, 0], [], "inserter:3");
        const { counters } = of(stock, { inserter_id: "inserter:3" }, { copies: 2 });
        const filled = withNetwork(counters, blueprint, 2);
        expect(filled.deciders).toBe(2);
        expect(filled.inserters[0].network_width).toBe(3 * 2);
        expect(counters.inserters[0].network_width).toBeNull();
        expect(partHandWaitTicksOf(filled)?.get("inserter:3")).toBe(0);
    });
});

describe("withPartHandWaitTicks", () => {
    it("leaves part_hand_wait_ticks unknown (NaN) when a core tally waited for items but its stock series is absent", () => {
        const empty_stock = { ticks: 10, machines: [], inserters: [] } as unknown as StockRecording;
        const wake_ups = {
            ticks: 10,
            wake_ups_per_minute: 0,
            uncounted_per_minute: { "arm away": 0 },
            true_starts_unknown: [],
            inserters: [
                { inserter_id: "inserter:1", input_wake_ups_per_minute: 0, output_wake_ups_per_minute: 0, wake_ups_per_minute: 0, uncounted_per_minute: { "arm away": 0 }, alarms_per_minute: 0, enabled_share: 0, waiting_share: 0 },
                { inserter_id: "inserter:2", input_wake_ups_per_minute: 0, output_wake_ups_per_minute: 0, wake_ups_per_minute: 0, uncounted_per_minute: { "arm away": 0 }, alarms_per_minute: 0, enabled_share: 0, waiting_share: 0 },
            ],
            belts: [],
        };
        const input_tallies: InserterTally[] = [
            { inserter_id: "inserter:1", working: 0, waiting_for_items: 5, waiting_for_space: 0, disabled: 0, grabs: 0, swings: 0, part_hand_swings: 0, extra_grabs: 0, switch_ons: 0, switch_offs: 0, ons_at_rest: 0, merged: 0 },
            { inserter_id: "inserter:2", working: 0, waiting_for_items: 0, waiting_for_space: 0, disabled: 0, grabs: 0, swings: 0, part_hand_swings: 0, extra_grabs: 0, switch_ons: 0, switch_offs: 0, ons_at_rest: 0, merged: 0 },
        ];
        const tallies = withPartHandWaitTicks(input_tallies, empty_stock, 1, 10);
        expect(tallies[0].part_hand_wait_ticks).toBeUndefined();
        expect(tallies[1].part_hand_wait_ticks).toBe(0);
        const counted = [inserter({ inserter_id: "inserter:1" }), inserter({ inserter_id: "inserter:2" })];
        const counters = countersOfTallies(counted, tallies, wake_ups, 1);
        expect(Number.isNaN(partHandWaitTicksOf(counters)?.get("inserter:1"))).toBe(true);
        expect(partHandWaitTicksOf(counters)?.get("inserter:2")).toBe(0);
    });
});
