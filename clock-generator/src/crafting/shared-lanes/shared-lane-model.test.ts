import { afterEach, describe, expect, it, vi } from "vitest";
import { Config, ConfigSchema } from "../../config/schema";
import { Logger } from "../../common/logger";
import { OpenRange } from "../../data-types";
import { FlowDirection } from "../../entities/traits/lane-facts";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { copiesLossSeamInput, copiesSpanSeamInput, ladderSeamInput, SharedLaneLayout, lineEndsOf, sharedLaneLayoutOf } from "./shared-lane-model";
import { sharedLaneRunsOf } from "./shared-lane-verdict";
import { runAlone } from "./shared-lane-verdict-runs";
import { laneEndOf, recordedCopies } from "../../../tests/core/copies-trace";
import { automationRow } from "../../test-data/automation-row";

/** One copy: two takers of one belt lane, 12 tiles apart, and a machine for each */
function rowConfig(setpoint: Partial<Config["setpoint"]>, lane: Record<string, unknown> = {}): Config {
    return ConfigSchema.parse({
        setpoint: { item: { name: "processing-unit", quality: "normal" }, items_per_second: 1, copies: 1, ...setpoint },
        machines: [
            { id: 1, recipe: { name: "processing-unit", quality: 'normal' as const }, productivity: 0, crafting_speed: 1, position: { x: 0.5, y: -2 } },
            { id: 2, recipe: { name: "processing-unit", quality: 'normal' as const }, productivity: 0, crafting_speed: 1, position: { x: 12.5, y: -2 } },
        ],
        inserters: [
            { id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, position: { x: 0.5, y: 0.5 } },
            { id: 2, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 2 }, position: { x: 12.5, y: 0.5 } },
        ],
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "advanced-circuit", quality: "normal" }, stack_size: 4, ...lane }, { ingredient: null, stack_size: 4 }] }],
        chests: [],
    }) as Config;
}

/** Lane 1 of belt 1 laid out, its items moving `flow`, shared by the copies or not */
const rowsOf = (config: Config, flow: FlowDirection, shared = true) => sharedLaneLayoutOf(config, [{ belt_id: 1, lane: 1, flow, shared }]);

describe("the lanes the copies share, laid out as rows", () => {
    it("stands the copies copy_offset apart downstream of the copy of the config, the reaches a tile long beside each inserter", () => {
        const [row] = rowsOf(rowConfig({ copies: 3, copy_offset: { x: 18, y: 0 } }), { x: 1, y: 0 }).rows;
        expect(row).toMatchObject({ belt_id: 1, lane: 1, copies: 3 });
        // the entry a tile upstream of the first reach, which spans the inserter's tile, 0 to 1
        expect(row.takers.map(taker => [taker.copy, taker.inserter_id, taker.edge_tiles])).toEqual([
            [0, "inserter:1", 2], [0, "inserter:2", 14], [1, "inserter:1", 20], [1, "inserter:2", 32], [2, "inserter:1", 38], [2, "inserter:2", 50],
        ]);
        expect(row.takers.every(taker => taker.length_tiles === 1)).toBe(true);
        expect(row.length_tiles).toBe(50);
    });

    it("starts the lane its supply length before the middle of copy 1's pickup tile, where the lane states one", () => {
        const [row] = rowsOf(rowConfig({ copies: 3, copy_offset: { x: 18, y: 0 } }, { supply_tiles: 11 }), { x: 1, y: 0 }).rows;
        // copy 1's first pickup tile has its middle at 0.5: the entry at -10.5, 10.5 tiles before the first reach, which ends at 1
        expect(row.takers.map(taker => [taker.copy, taker.inserter_id, taker.edge_tiles])).toEqual([
            [0, "inserter:1", 11.5], [0, "inserter:2", 23.5], [1, "inserter:1", 29.5], [1, "inserter:2", 41.5], [2, "inserter:1", 47.5], [2, "inserter:2", 59.5],
        ]);
        expect(row.length_tiles).toBe(59.5);
    });

    it("reads the copy order along the flow: against it, the inserters of a copy stand the other way round", () => {
        const [row] = rowsOf(rowConfig({ copies: 2, copy_offset: { x: 18, y: 0 } }), { x: -1, y: 0 }).rows;
        expect(row.takers.map(taker => [taker.copy, taker.inserter_id, taker.edge_tiles])).toEqual([
            [0, "inserter:2", 2], [0, "inserter:1", 14], [1, "inserter:2", 20], [1, "inserter:1", 32],
        ]);
    });

    it("gives a part copy its part of the takers, rounded up for each, the ones furthest upstream, with the machines they feed", () => {
        const layout = rowsOf(rowConfig({ copies: 2.5, copy_offset: { x: 18, y: 0 } }), { x: 1, y: 0 });
        expect(layout.rows[0].copies).toBe(3);
        expect(layout.rows[0].takers.filter(taker => taker.copy === 2).map(taker => taker.inserter_id)).toEqual(["inserter:1"]);
        // a whole copy, then the part copy: inserter 1, the machine it feeds and the belt
        expect(layout.copies.later.map(holds => holds === "whole" ? holds : [...holds].sort())).toEqual(["whole", ["belt:1", "inserter:1", "machine:1"]]);
    });

    it("stands the copies end to end, the copy's length from its positions, where copy_offset is unset", () => {
        const [row] = rowsOf(rowConfig({ copies: 2 }), { x: 1, y: 0 }).rows;
        // the positions span 0.5 to 12.5 along the flow: a copy of 13 tiles
        expect(row.takers.filter(taker => taker.copy === 1).map(taker => taker.edge_tiles)).toEqual([15, 27]);
    });

    /** The config without the positions of its inserters, its machines of the prototypes given (none: no prototype) */
    const unplaced = (config: Config, prototypes: (string | undefined)[] = []): Config => ({ ...config,
        machines: config.machines.map((machine, index) => prototypes[index] === undefined ? machine : { ...machine, prototype: prototypes[index] }),
        inserters: config.inserters.map(({ position: _p, ...inserter }) => inserter) });
    const placed = (config: Config) => rowsOf(config, { x: 1, y: 0 }).rows[0].takers.map(taker => [taker.copy, taker.inserter_id, taker.edge_tiles]);

    it("stands the takers of a config without positions a tile apart, and the copies the longer side of its widest machine apart", () => {
        // an assembling machine 3 is 3 tiles across, an electromagnetic plant 4
        expect(placed(unplaced(rowConfig({ copies: 2 }), ["assembling-machine-3", "electromagnetic-plant"]))).toEqual([
            [0, "inserter:1", 2], [0, "inserter:2", 3], [1, "inserter:1", 6], [1, "inserter:2", 7],
        ]);
    });

    it("stands the copies the smallest machine of the game data apart where no machine has a known size, and never under a tile a taker", () => {
        const config = unplaced(rowConfig({ copies: 2 }));
        // a stone furnace and a burner mining drill are 2 tiles across
        expect(placed({ ...config, inserters: config.inserters.slice(0, 1) })).toEqual([[0, "inserter:1", 2], [1, "inserter:1", 4]]);
        const third = { id: 3, source: { type: "belt" as const, id: 1 }, sink: { type: "machine" as const, id: 2 } };
        expect(placed({ ...config, inserters: [...config.inserters, third] })).toEqual([
            [0, "inserter:1", 2], [0, "inserter:2", 3], [0, "inserter:3", 4], [1, "inserter:1", 5], [1, "inserter:2", 6], [1, "inserter:3", 7],
        ]);
    });

    it("lays out the takers of the config's copy alone on a lane the copies do not share, and builds no other copy", () => {
        const layout = rowsOf(rowConfig({ copies: 3, copy_offset: { x: 18, y: 0 } }), { x: 1, y: 0 }, false);
        expect(layout.rows[0].takers.map(taker => taker.copy)).toEqual([0, 0]);
        expect(layout.copies.later).toEqual([]);
    });

    it("needs no copy spacing along a lane the copies do not share, or with one copy: the lane may run across copy_offset", () => {
        const south = { x: 0, y: 1 };
        expect(rowsOf(rowConfig({ copies: 3, copy_offset: { x: 18, y: 0 } }), south, false).rows[0].takers.map(taker => taker.copy)).toEqual([0, 0]);
        expect(rowsOf(rowConfig({ copies: 1, copy_offset: { x: 18, y: 0 } }), south, true).rows[0].takers.map(taker => taker.copy)).toEqual([0, 0]);
    });

    it("asks for the copy spacing along a lane that several copies share", () => {
        expect(() => rowsOf(rowConfig({ copies: 3, copy_offset: { x: 18, y: 0 } }), { x: 0, y: 1 })).toThrow("The copies on lane 1 of belt 1 need copy_offset along the lane");
        expect(() => rowsOf(rowConfig({ copies: 3, copy_offset: { x: 0, y: 0 } }), { x: 1, y: 0 })).toThrow("The copies on lane 1 of belt 1 need copy_offset along the lane");
    });
});

/** One copy of a gear build: one taker of an iron plate lane into an assembler, its gears into a chest */
function gearConfig(lane: Record<string, unknown>, copies = 1): Config {
    return ConfigSchema.parse({
        setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 2.5 * copies, copies, copy_offset: { x: 4, y: 0 } },
        machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, productivity: 0, crafting_speed: 1.25, position: { x: 0.5, y: -2 } }],
        inserters: [
            { id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 16, position: { x: 0.5, y: 0.5 } },
            { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 1 }, stack_size: 16, position: { x: 1.5, y: -4 } },
        ],
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4, ...lane }, { ingredient: null, stack_size: 4 }] }],
        chests: [{ type: "buffer-chest", id: 1, storage_size: 48, item_filter: { name: "iron-gear-wheel", quality: "normal" } }],
    }) as Config;
}

const gear_windows = new Map([
    ["inserter:1", [OpenRange.from(0, 30)]],
    ["inserter:2", [OpenRange.from(40, 60)]],
]);
const quiet = { log: () => {}, warn: () => {}, error: () => {}, debug: () => {} } as unknown as Logger;

/** The hands inserter 1 of the simulated copy put down in a run of the gear build, with the model's rows or without */
function handsOfTaker(config: Config, layout: SharedLaneLayout | null) {
    const hands = layout === null
        ? runAlone(config, ["inserter:1"], gear_windows, 120, 30, quiet).recorders.get("inserter:1")!.hands
        : laneEndOf(config, gear_windows, 120, layout, 30, quiet).takers.find(taker => taker.copy === 0 && taker.inserter_id === "inserter:1")!.hands;
    return hands.map(({ tick, items }) => ({ tick, items }));
}

describe("the line ends of a row's lane, from its underground entrances", () => {
    // nine copies 9 tiles apart, one taker a copy without positions, as automation science 240 has them
    const automation = (): Config => {
        const config = rowConfig({ copies: 9, copy_offset: { x: 9, y: 0 } });
        return { ...config, machines: config.machines.slice(0, 1), inserters: [{ id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 } }] } as Config;
    };
    const row = () => rowsOf(automation(), { x: 1, y: 0 }).rows[0];

    it("puts each entrance in tiles from the lane's entry, copy 1's pickup tile a tile and a half from it, and leaves out one upstream of the entry", () => {
        // the entrances of the automation science scaffold, as measured on it: the one 7 tiles upstream of copy 1 is not on this lane
        expect(row().length_tiles).toBe(74);
        expect(lineEndsOf(row(), [-7, 1, 10, 19, 28, 37, 46, 55, 64])).toEqual([2.5, 11.5, 20.5, 29.5, 38.5, 47.5, 56.5, 65.5]);
    });

    it("is none for a lane that states no entrances, or none on the lane", () => {
        expect(lineEndsOf(row(), undefined)).toBeNull();
        expect(lineEndsOf(row(), [-7])).toBeNull();
    });

    it("refuses an entrance at or past the lane's end, the last copy's reach, naming the lane and the fix", () => {
        expect(() => lineEndsOf(row(), [1, 72.5])).toThrow("Lane 1 of belt 1 states underground entrances at 72.5 tiles from copy 1's pickup, at or past the lane's end at 72.5 tiles, "
            + "the last copy's reach. Remove them: only an entrance with an exit after it, upstream of the last copy, cuts the lane.");
    });

    it("runs the copies on a lane in lines where the lane states its entrances, and on one line where it states none: the lane keys its lines", () => {
        // four gear copies 4 tiles apart: the lane runs 1.5 tiles to copy 1's pickup tile's middle and ends at 14
        const lanesOf = (lane: Record<string, unknown>) => {
            const config = gearConfig({ lane_end: { kind: "dead_end" }, ...lane }, 4);
            return laneEndOf(config, gear_windows, 120, rowsOf(config, { x: 1, y: 0 }), 2, quiet).lanes[0].cuts;
        };
        expect(lanesOf({})).toBeNull();
        expect(lanesOf({ underground_entrances: [1, 5, 9] })).not.toBeNull();
        // the lines run to a dead end only: a lane with an infinite end is one line, whatever it states
        expect(lanesOf({ lane_end: { kind: "infinite" }, underground_entrances: [1, 5, 9] })).toBeNull();
    });
});

describe("the samples whose shared lanes cross underground entrances", () => {
    // each scaffold's entrances with an exit after them, in tiles from copy 1's pickup: every lane the copies share
    // that crosses them states them, and its run of the copies cuts it there
    it.each([
        ["AUTOMATION_SCIENCE_240", ["1/1", "1/2"], 9],
        ["ELECTROMAGNETIC_SCIENCE_330", ["1/1", "1/2"], 10],
        ["LOGISTIC_SCIENCE_240", ["2/1", "2/2"], 10],
        ["MILITARY_SCIENCE_240", ["3/1", "3/2", "4/1", "4/2"], 4],
    ] as const)("%s loads, and its lanes %j run in lines (%i line ends each)", async (name, keys, ends) => {
        const config = await loadConfigFromFile(config_paths[name]);
        const rows = sharedLaneRunsOf(config).readings.flatMap(reading => reading.layouts.flatMap(layout => layout.rows)).filter(it => it.copies > 1);
        const cut = new Map(rows.map(it => [`${it.belt_id}/${it.lane}`,
            lineEndsOf(it, config.belts.find(belt => belt.id === it.belt_id)!.lanes[it.lane - 1].underground_entrances)?.length ?? 0]));
        expect(keys.map(key => cut.get(key))).toEqual(keys.map(() => ends));
    });
});

describe("the model run with one copy and one taker on the lane", () => {
    it.each([[{ lane_end: { kind: "dead_end" } }], [{ lane_end: { kind: "infinite" } }]])("gives the hands of the run without it (%j)", lane => {
        const config = gearConfig(lane);
        expect(handsOfTaker(config, rowsOf(config, { x: 1, y: 0 }))).toEqual(handsOfTaker(config, null));
    });
});

describe("the model run with copies in a row", () => {
    it("runs every copy with its own machine on the lane, and a dead end fed below what the copies take leaves the last copy short", () => {
        const config = gearConfig({ lane_end: { kind: "dead_end" }, supply_rate: 6 }, 4);
        const model = laneEndOf(config, gear_windows, 120, rowsOf(config, { x: 1, y: 0 }), 30, quiet);
        const items = (copy: number) => model.takers.find(taker => taker.copy === copy)!.hands.reduce((sum, hand) => sum + hand.items, 0);
        expect(model.takers.map(taker => taker.copy)).toEqual([0, 1, 2, 3]);
        expect(items(3)).toBeLessThan(items(0));
        // what the takers took is what stood on the lane at the start and came on since, less what is on it at the end,
        // give or take what the hands hold at the end
        const lane = model.lanes[0], taken = items(0) + items(1) + items(2) + items(3);
        expect(lane.initial + lane.supplied - lane.items - taken).toBeGreaterThanOrEqual(0);
        expect(lane.initial + lane.supplied - lane.items - taken).toBeLessThanOrEqual(4 * 16);
    });
});

describe("a lane with belt path positions", () => {
    function folded(addPath: (index: number) => boolean): Config {
        const config = rowConfig({}, { lane_end: { kind: "dead_end" } });
        const inserters = [1, 2, 3, 4].map((id, index) => ({
            id, position: { x: index === 0 || index === 3 ? 0.5 : 12.5, y: index < 2 ? 0.5 : 3.5 },
            source: { type: "belt", id: 1, ...(addPath(index) && { path_position: { 1: 4.5 + 12 * index } }) },
            sink: { type: "machine", id: index % 2 + 1 },
        }));
        return ConfigSchema.parse({ ...config, inserters });
    }
    const read = (row: SharedLaneLayout["rows"][number]) => row.takers.map(taker => [taker.inserter_id, taker.edge_tiles]);

    it("lays out all four takers in path order, even without map positions, and runs one way", () => {
        const config = folded(() => true);
        const expected = [["inserter:1", 2], ["inserter:2", 14], ["inserter:3", 26], ["inserter:4", 38]];
        expect(read(rowsOf(config, { x: 1, y: 0 }).rows[0])).toEqual(expected);
        const unplaced = { ...config, inserters: config.inserters.map(({ position: _position, ...inserter }) => inserter) };
        const { layouts } = sharedLaneRunsOf(unplaced).readings[0];
        expect(layouts).toHaveLength(1);
        expect(read(layouts[0].rows[0])).toEqual(expected);
    });

    it.each(["partial", "omitted"])("uses map positions and both ways when path positions are %s", coverage => {
        const { layouts } = sharedLaneRunsOf(folded(index => coverage === "partial" && index !== 3)).readings[0];
        expect(layouts.map(layout => read(layout.rows[0]))).toEqual([
            [["inserter:1", 2], ["inserter:4", 2], ["inserter:2", 14], ["inserter:3", 14]],
            [["inserter:2", 2], ["inserter:3", 2], ["inserter:1", 14], ["inserter:4", 14]],
        ]);
    });

    it("reads finite nonnegative positions and rejects invalid positions and ends", () => {
        const config = folded(() => false);
        const one = config.inserters[0];
        const parse = (source: object, sink: object = one.sink, copies = 1) =>
            ConfigSchema.safeParse({ ...config, setpoint: { ...config.setpoint, copies }, inserters: [{ ...one, source, sink }] });
        const valid = parse({ ...one.source, path_position: { 1: 0 } });
        expect(valid.success && valid.data.inserters[0].source).toMatchObject({ path_position: { 1: 0 } });
        for (const path_position of [{}, { 3: 0 }, { 1: -1 }, { 1: Infinity }, { 1: null }]) {
            expect(parse({ ...one.source, path_position }).success, JSON.stringify(path_position)).toBe(false);
        }
        expect(parse({ ...one.source, path_position: { 1: 1 } }, one.sink, 2).success).toBe(false);
        expect(parse({ ...one.sink, path_position: { 1: 1 } }).success).toBe(false);
        expect(parse(one.source, { ...one.sink, path_position: { 1: 1 } }).success).toBe(false);
        expect(parse(one.sink, { ...one.source, path_position: { 1: 1 } }).success).toBe(false);
    });
});

describe("the feeders of a lane with a belt stack size of 3", () => {
    it.each([
        ["stack-inserter", 16, [15, 12, 9, 6, 3, 0]],
        ["stack-inserter", 2, [2, 0]],
        ["inserter", 4, [4, 3, 2, 1, 0]],
    ])("put down a hand as their kind does (%s with a hand of %i)", (prototype, stack_size, falls) => {
        const row = automationRow({ machines: 1, pitch: 9, feeders: true, copies: 2, copy_offset: { x: 9, y: 0 }, items_per_second: 20 });
        const config = ConfigSchema.parse({ ...row,
            belts: row.belts.map(belt => ({ ...belt, lanes: belt.lanes.map(lane => ({ ...lane, stack_size: 3 })) })),
            inserters: row.inserters.map((inserter, k) => k >= 4 ? inserter
                : { ...inserter, prototype, stack_size, sink: { ...inserter.sink, drop: { lane: k < 2 ? 1 : 2, position: k % 2 } } }),
        }) as Config;
        const [{ under, layouts }] = sharedLaneRunsOf(config).readings;
        const windows = new Map([["inserter:5", [OpenRange.from(0, 71)]], ["inserter:6", [OpenRange.from(0, 71)]]]);
        const { rows } = recordedCopies(under, windows, 72, layouts[0], quiet, { start: { phase: "after_inserters", first_tick: 1 }, rows: 600,
            lane: { index: 0, first_row: 0, last_row: 599 } }, []);
        // the hand of the most upstream feeder, each count once in turn: from its first full hand after an empty one, to the next empty one
        const counts = rows.map(([, lane]) => lane!.feeders[0]).filter((hand, tick, hands) => hand !== hands[tick - 1]);
        const full = counts.indexOf(0) + 1;
        expect(counts.slice(full, counts.indexOf(0, full) + 1)).toEqual(falls);
    });
});

describe("whole repeats judged, in the runs of the copies", () => {
    afterEach(() => vi.unstubAllEnvs());

    it("holds for the loss trials, and not for the runs read for the rate", () => {
        const { under, layouts } = sharedLaneRunsOf(automationRow({ machines: 1, pitch: 9, copies: 2, copy_offset: { x: 9, y: 0 } })).readings[0];
        const windows = new Map([["inserter:1", [OpenRange.from(1, 60)]]]);
        const quiet: Logger = { log: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
        const optionsOf = () => ({
            ladder: ladderSeamInput(under, windows, 240, layouts[0], 4, quiet, { window_cycles: [1, 2], stop_at: null }).options,
            span: copiesSpanSeamInput(under, windows, 240, layouts[0], 1, quiet).options,
            loss: copiesLossSeamInput(under, windows, 240, layouts[0], 1, quiet, { loss: { kind: "none" }, window_cycle_ticks: 240, expected_output_items: 96 }).options,
        });
        const without = optionsOf();
        for (const options of Object.values(without)) expect(options).not.toHaveProperty("orbit_judging");
        vi.stubEnv("CLOCK_ORBIT_JUDGING", "1");
        const whole = optionsOf();
        expect(whole.loss.orbit_judging).toBe(true);
        expect(whole.ladder.orbit_judging).toBe(false);
        expect(whole.span.orbit_judging).toBe(false);
    });
});
