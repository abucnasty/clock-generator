import { beforeAll, describe, expect, it } from "vitest";
import type { Config } from "../../config";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { withoutOutsideSupply } from "../../config/outside-supply";
import { quiet } from "../generate-blueprint-test-helpers";
import { simulateClockOnly } from "../trial/trial-long-run";
import { wakeUpsAndCountersOfStock } from "../wake-ups/inserter-counters";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { modelOf, type BuildModel } from "./build-model";
import { walk } from "./build-walk";
import { LimitedWalks, wiredPlacesOf } from "./clock-checks";
import { windowsOf, type TickRange } from "./clock-parts";
import { settle, startsOnDemand } from "./settle";

type Windows = Record<string, TickRange[]>;
type Starts = Record<string, number[]>;

const loadBuild = async (path: string): Promise<Config> => withoutOutsideSupply(await loadConfigFromFile(path));

const inserterIdsOf = (windows: Windows) => Object.keys(windows).filter(id => id.startsWith("inserter"));

/** A walk from empty machines, with a hand planned for each window. A window opens a tick after its signal. */
function walkOf(model: BuildModel, windows: Windows, cycle_ticks: number, cycles: number, wired_places?: Map<string, number>) {
    const ids = inserterIdsOf(windows);
    const opened = new Map(ids.map(id => {
        const open = new Uint8Array(cycle_ticks);
        for (const [first, last] of windows[id]) for (let tick = first; tick <= last; tick++) open[(tick + 1) % cycle_ticks] = 1;
        return [id, open];
    }));
    const hands = new Map(ids.map(id => [id, windows[id].length]));
    return walk(model, { cycle_ticks, hands, dues: new Map(), slack: 0 },
        { cold: true, cycles, windows: opened, wired_places, counts_wakeups: true }, { walks: 0, ticks: 0 });
}

/** The ticks on which each inserter of the walk starts a hand. The walk ends where its state comes back, and its last cycles then go on as they were. */
function startsInWalk(model: BuildModel, windows: Windows, cycle_ticks: number, cycles: number, wired_places?: Map<string, number>): Starts {
    const { record, repeat } = walkOf(model, windows, cycle_ticks, cycles, wired_places);
    const whole = [...record];
    while (repeat > 0 && whole.length < cycles) whole.push(whole[whole.length - repeat]);
    return Object.fromEntries(inserterIdsOf(windows).map(id =>
        [id, whole.flatMap((made, cycle) => made.get(id)!.map(hand => cycle * cycle_ticks + hand.start))]));
}

/** The simulator's run from empty machines */
function simulated(config: Config, windows: Windows, cycle_ticks: number, cycles: number) {
    const clock = Object.fromEntries(Object.entries(windows).map(([id, ranges]) => [id, ranges.map(([start, end]) => ({ start, end }))]));
    return simulateClockOnly(config, clock, cycle_ticks, cycles, quiet, { cold_start: true, warmup_window_cycles: 0 });
}

/** The same ticks in the simulator: those on which the hand is not empty any more */
function startsInSimulator(config: Config, windows: Windows, cycle_ticks: number, cycles: number): Starts {
    const stock = simulated(config, windows, cycle_ticks, cycles);
    return Object.fromEntries(stock.inserters.map(({ inserter_id, held }) =>
        [inserter_id, held.flatMap((amount, tick) => amount > 0 && !(tick > 0 && held[tick - 1] > 0) ? [tick] : [])]));
}

const startsBefore = (starts: Starts, end: number): Starts => Object.fromEntries(Object.entries(starts).map(([id, ticks]) => [id, ticks.filter(tick => tick < end)]));

const TICKS_PER_MINUTE = 3600;

const countsOf = (starts: Starts) => Object.fromEntries(Object.entries(starts).map(([id, ticks]) => [id, ticks.length]));

/** Copper cables for electronic circuits. Inserter 1 takes the cables to the circuits, and inserter 5, where there is one, to a belt. */
async function loadCablesAndCircuits(with_belt_taker: boolean): Promise<Config> {
    const cable = await loadBuild(config_paths.COPPER_CABLE_FAST), [feed, take] = cable.inserters, [plates, out] = cable.belts;
    const item = (name: string) => ({ name, quality: "normal" as const });
    return {
        ...cable,
        machines: [...cable.machines, { ...cable.machines[0], id: 2, recipe: item("electronic-circuit") }],
        belts: [
            { ...plates, lanes: [plates.lanes[0], { ...plates.lanes[1], ingredient: item("iron-plate") }] },
            { ...out, lanes: [with_belt_taker ? { ...out.lanes[0], ingredient: item("copper-cable"), consumption_per_second: 1 } : out.lanes[0], { ...out.lanes[1], ingredient: item("electronic-circuit") }] },
        ] as Config["belts"],
        inserters: [
            { ...take, id: 1, sink: { type: "machine", id: 2 } },
            { ...feed, id: 2 },
            { ...feed, id: 3, sink: { type: "machine", id: 2 }, filters: [item("iron-plate")] },
            { ...take, id: 4, source: { type: "machine", id: 2 }, filters: [item("electronic-circuit")] },
            ...with_belt_taker ? [{ ...take, id: 5 }] : [],
        ] as Config["inserters"],
        setpoint: { ...cable.setpoint, item: item("electronic-circuit"), items_per_second: 1 },
    };
}

describe("a walk with windows starts each hand on the tick of the simulator", () => {
    it.each([
        {
            build: "from a chest", path: config_paths.IRON_PLATE_80_CAR_CHEST, cycle_ticks: 72, cycles: 30,
            windows: {
                "inserter:1": [[2, 2], [26, 26]], "inserter:2": [[14, 14], [38, 38]],
                "inserter:3": [[6, 6], [31, 31], [56, 56]], "inserter:4": [[18, 18], [43, 43], [68, 68]],
                "drill:1": [[0, 71]],
            } as Windows,
            hands: { "inserter:1": 60, "inserter:2": 60, "inserter:3": 89, "inserter:4": 89 },
        },
        {
            build: "from a belt", path: config_paths.COPPER_CABLE_FAST, cycle_ticks: 120, cycles: 20,
            windows: { "inserter:1": [[2, 7]], "inserter:2": [[55, 60], [103, 108]] } as Windows,
            hands: { "inserter:1": 20, "inserter:2": 40 },
        },
    ])("$build", async ({ path, windows, cycle_ticks, cycles, hands }) => {
        const config = await loadBuild(path);
        const walked = startsInWalk(modelOf(config), windows, cycle_ticks, cycles);
        expect(countsOf(walked)).toEqual(hands);
        expect(walked).toEqual(startsInSimulator(config, windows, cycle_ticks, cycles));
    });

    // the first case is recorded in the game: tests/game/mechanics/same-tick-switch
    it.each([
        { taker: "opens on that tick too", opens: 150, taker_opens: 150, take: 151, start: 151 },
        { taker: "opened before", opens: 161, taker_opens: 149, take: 162, start: 163 },
    ])("where a window opens at a full machine on the tick of a take, and the taker's $taker", async ({ opens, taker_opens, take, start }) => {
        const config = await loadBuild(config_paths.COPPER_CABLE_FAST), cycle_ticks = 240, cycles = 10;
        const windows: Windows = { "inserter:1": [[2, 100], [opens, 170]], "inserter:2": [[taker_opens, 170]] };
        const walked = startsInWalk(modelOf(config), windows, cycle_ticks, cycles, wiredPlacesOf(createEntityRegistryFromConfig(config), windows));
        expect(walked["inserter:2"]).toContain(take);
        expect(walked["inserter:1"].find(tick => tick > opens)).toBe(start);
        expect(walked).toEqual(startsInSimulator(config, windows, cycle_ticks, cycles));
    });

    it("where the inserter at a full machine is wired after a taker that puts into another machine", async () => {
        const config = await loadCablesAndCircuits(false);
        const windows: Windows = { "inserter:1": [[150, 170]], "inserter:2": [[2, 8], [150, 170]], "inserter:3": [[0, 239]], "inserter:4": [[0, 239]] };
        const walked = startsInWalk(modelOf(config), windows, 240, 1, wiredPlacesOf(createEntityRegistryFromConfig(config), windows));
        const simulated = startsInSimulator(config, windows, 240, 1);
        const after = (starts: Starts) => [starts["inserter:1"][0], starts["inserter:2"].find(tick => tick > 150)];
        expect([after(walked), after(simulated)]).toEqual([[151, 152], [151, 152]]);
    });

    it("where the windows of two takers open together and the machine holds the last items", async () => {
        const config = await loadCablesAndCircuits(true);
        // the circuits have waited for cables longer, but the inserter at the belt is wired last
        const windows: Windows = { "inserter:1": [[150, 170]], "inserter:2": [[2, 3]], "inserter:3": [[0, 239]], "inserter:4": [[0, 239]], "inserter:5": [[80, 85], [150, 170]] };
        const wired_places = wiredPlacesOf(createEntityRegistryFromConfig(config), windows);
        expect(wired_places.get("inserter:5")).toBeGreaterThan(wired_places.get("inserter:1")!);
        const ofTakers = (starts: Starts) => [starts["inserter:1"], starts["inserter:5"]];
        expect([ofTakers(startsInWalk(modelOf(config), windows, 240, 1, wired_places)), ofTakers(startsInSimulator(config, windows, 240, 1))])
            .toEqual([[[], [81, 151]], [[], [81, 151]]]);
    });

    it("where the windows of two takers open on the tick on which one of them comes back, or later", async () => {
        const cable = await loadBuild(config_paths.COPPER_CABLE_FAST), [feed, take] = cable.inserters, [plates, out] = cable.belts;
        const config = {
            ...cable, machines: [{ ...cable.machines[0], crafting_speed: 4 }],
            belts: [plates, { ...out, lanes: [out.lanes[1], out.lanes[1]] }],
            inserters: [
                { ...feed, stack_size: 1 }, { ...take, stack_size: 2 },
                { ...take, id: 3, stack_size: 2, sink: { ...take.sink, drop: { lane: 1, position: 0 } } },
            ],
        } as Config;
        const windows: Windows = { "inserter:1": [[0, 3]], "inserter:2": [[8, 8]], "inserter:3": [[8, 8]] }, cycle_ticks = 9, cycles = 12;
        const walked = startsInWalk(modelOf(config), windows, cycle_ticks, cycles, wiredPlacesOf(createEntityRegistryFromConfig(config), windows));
        // the two take turns: each time one of them has just come back, and the other one was back before
        expect([walked["inserter:3"].slice(0, 3), walked["inserter:2"].slice(0, 2)]).toEqual([[18, 36, 54], [27, 45]]);
        expect(walked).toEqual(startsInSimulator(config, windows, cycle_ticks, cycles));
    });

    it.each([
        { opens: "opens too", feeds: [[80, 80], [88, 88]] as TickRange[], start: 89 },
        { opens: "is open", feeds: [[80, 88]] as TickRange[], start: 89 },
        { opens: "is open and stays so", feeds: [[80, 90]] as TickRange[], start: 89 },
    ])("where an inserter comes back to a full machine on the tick on which the taker's window opens, and its own $opens", async ({ feeds, start }) => {
        const cable = await loadBuild(config_paths.COPPER_CABLE_FAST), [feed, take] = cable.inserters;
        const config = { ...cable, machines: [{ ...cable.machines[0], crafting_speed: 3.75 }], inserters: [{ ...take, id: 1 }, { ...feed, id: 2, stack_size: 1 }] } as Config;
        const windows: Windows = { "inserter:1": [[88, 90]], "inserter:2": [...Array.from({ length: 10 }, (_, k): TickRange => [k * 8, k * 8]), ...feeds] };
        const walked = startsInWalk(modelOf(config), windows, 120, 1, wiredPlacesOf(createEntityRegistryFromConfig(config), windows));
        expect([walked["inserter:1"], walked["inserter:2"].at(-1)]).toEqual([[89], start]);
        expect(walked).toEqual(startsInSimulator(config, windows, 120, 1));
    });

    it("where a craft wakes an inserter with an empty hand a tick before the taker's window opens", async () => {
        const config = await loadBuild(config_paths.UTILITY_SCIENCE_120_PROCESSING_UNIT_AND_LDS_ON_ONE_BELT);
        const windows: Windows = {
            "inserter:1": [[19, 27]],
            "inserter:2": [[12, 14], [17, 22], [57, 62], [117, 122], [177, 182], [217, 222], [293, 298]],
            "inserter:3": [[19, 38], [119, 127], [170, 178], [226, 234]],
        };
        const walked = startsInWalk(modelOf(config), windows, 336, 3, wiredPlacesOf(createEntityRegistryFromConfig(config), windows));
        expect([walked["inserter:2"].includes(178), walked["inserter:3"].includes(178)]).toEqual([true, true]);
        expect(walked).toEqual(startsInSimulator(config, windows, 336, 3));
    });

    it("where an inserter waits with several items at a full machine", async () => {
        const config = await loadBuild(config_paths.ELECTROMAGNETIC_SCIENCE_330), cycle_ticks = 352;
        const takes = Array.from({ length: 11 }, (_, k): TickRange => [k * 32, k * 32]);
        const feeds = Array.from({ length: 4 }, (_, k): TickRange[] => [[22 + k * 88, 32 + k * 88], [40 + k * 88, 50 + k * 88]]).flat();
        const windows: Windows = { "inserter:1": feeds, "inserter:2": takes, "inserter:3": takes };
        // the walk notes a hand when it is full, so the second cycle is run for the last hands of the first
        const walked = startsBefore(startsInWalk(modelOf(config), windows, cycle_ticks, 2, wiredPlacesOf(createEntityRegistryFromConfig(config), windows)), cycle_ticks);
        // its window opens on tick 287, and the machine is emptied on tick 289
        expect(walked["inserter:1"]).toContain(290);
        expect(walked).toEqual(startsBefore(startsInSimulator(config, windows, cycle_ticks, 2), cycle_ticks));
    });

    it.each([
        {
            hand: "slept at the full machine: a tick after the take", path: config_paths.LOGISTIC_SCIENCE_240, cycle_ticks: 88, take: 186, rest: 187,
            windows: { "inserter:1": [[5, 13], [58, 66]], "inserter:2": [[9, 9], [55, 55]] } as Windows,
        },
        {
            hand: "took items on the tick before: on the tick of the take", path: config_paths.LOGISTIC_SCIENCE_240, cycle_ticks: 88, take: 111, rest: 111,
            windows: { "inserter:1": [[2, 10], [19, 27]], "inserter:2": [[22, 27], [68, 73]] } as Windows,
        },
        {
            hand: "is woken by a craft on the tick before: on the tick of the take", path: config_paths.AUTOMATION_SCIENCE_240, cycle_ticks: 72, take: 397, rest: 397,
            windows: { "inserter:1": [[29, 39], [47, 57]], "inserter:2": [[0, 0], [36, 36]] } as Windows,
        },
        {
            hand: "took items on the tick before and is wired after the taker: on the tick of the take", path: config_paths.LOGISTIC_SCIENCE_240, cycle_ticks: 88, take: 111, rest: 111,
            windows: { "inserter:1": [[22, 27], [68, 73]], "inserter:2": [[2, 10], [19, 27]] } as Windows, taker_is_first: true,
        },
    ])("where a take opens the machine for the rest of a hand from a belt that $hand", async ({ path, windows, cycle_ticks, take, rest, taker_is_first = false }) => {
        const build = await loadBuild(path), cycles = 7;
        const config = taker_is_first ? { ...build, inserters: build.inserters.map(it => ({ ...it, id: 3 - it.id! })) } : build;
        const [hand, taker] = taker_is_first ? ["inserter:2", "inserter:1"] : ["inserter:1", "inserter:2"];
        const wired_places = wiredPlacesOf(createEntityRegistryFromConfig(config), windows);
        const { record } = walkOf(modelOf(config), windows, cycle_ticks, cycles, wired_places);
        const fullIn = (id: string) => record.flatMap((made, cycle) => made.get(id)!.map(hand => cycle * cycle_ticks + hand.end));
        expect(fullIn(taker)).toContain(take);
        expect(fullIn(hand)).toContain(rest);
        // the walk notes a hand when it is full, so the last cycle is run for the last hands of those before it
        expect(startsBefore(startsInWalk(modelOf(config), windows, cycle_ticks, cycles, wired_places), 6 * cycle_ticks))
            .toEqual(startsBefore(startsInSimulator(config, windows, cycle_ticks, cycles), 6 * cycle_ticks));
    });

    it("over a long stop of the output inserter", async () => {
        const cycles = 30, ticks = 360 * cycles;
        const repeated = (...ranges: TickRange[]) => Array.from({ length: cycles }, (_, cycle) =>
            ranges.map(([first, last]): TickRange => [first + cycle * 360, last + cycle * 360])).flat();
        const windows = {
            "inserter:1": repeated([2, 9], [76, 83]),
            "inserter:2": repeated([297, 302]).filter(([first, last]) => last < 1800 || first > 5400),
        };
        const config = await loadBuild(config_paths.IRON_GEAR_WHEEL_BULK);
        const walked = startsInWalk(modelOf(config), windows, ticks, 1);
        expect(countsOf(walked)).toEqual({ "inserter:1": 40, "inserter:2": 20 });
        const planned = { ...config, overrides: { ...config.overrides, terminal_swing_count: cycles } };
        expect(walked).toEqual(startsInSimulator(planned, windows, ticks, 1));
    });
});

describe("a walk with windows counts the wakeups of the simulator", () => {
    /** The wakeups of each window cycle in the walk and in the simulator */
    function wakeupsOf(config: Config, windows: Windows, cycle_ticks: number, cycles: number) {
        const { wakeups, misses } = walkOf(modelOf(config), windows, cycle_ticks, cycles, wiredPlacesOf(createEntityRegistryFromConfig(config), windows));
        const stock = simulated(config, windows, cycle_ticks, cycles);
        const counted = misses.map((_, cycle) => {
            const { wake_ups } = wakeUpsAndCountersOfStock(stock, config, cycle * cycle_ticks, (cycle + 1) * cycle_ticks);
            return Math.round(wake_ups.wake_ups_per_minute * cycle_ticks / TICKS_PER_MINUTE);
        });
        return { walked: wakeups, counted };
    }

    it.each([
        { where: "whose window has closed", windows: { "inserter:1": [[2, 100], [161, 170]], "inserter:2": [[149, 170]] } as Windows, wakeups: [6, 4, 1, 6] },
        { where: "whose window stays open", windows: { "inserter:1": [[2, 170]], "inserter:2": [[100, 101], [149, 170]] } as Windows, wakeups: [10, 8, 6, 8] },
        // on tick 103 a take and a craft wake it, which is one wakeup
        { where: "that a take wakes on the same tick", windows: { "inserter:1": [[2, 170]], "inserter:2": [[102, 102], [149, 170]] } as Windows, wakeups: [9, 7, 6, 9] },
    ])("where each craft wakes an inserter at a full machine $where", async ({ windows, wakeups }) => {
        expect(wakeupsOf(await loadBuild(config_paths.COPPER_CABLE_FAST), windows, 240, wakeups.length)).toEqual({ walked: wakeups, counted: wakeups });
    });

    it.each([
        { hand: "a stack", stack_size: 4, wakeups: [11, 13, 8, 13] },
        // the belt moves only after the second one
        { hand: "half a stack", stack_size: 2, wakeups: [10, 10, 9, 11] },
    ])("where the belt wakes an inserter once another one has taken hands of $hand from it", async ({ stack_size, wakeups }) => {
        const build = await loadCablesAndCircuits(false);
        const config = { ...build, inserters: build.inserters.map(it => it.id === 2 ? { ...it, stack_size } : it) };
        const windows: Windows = {
            "inserter:1": [[100, 110], [200, 210]], "inserter:2": [5, 30, 60, 80, 130, 160, 190].map(tick => [tick, tick]),
            "inserter:3": [[0, 239]], "inserter:4": [[220, 235]],
        };
        expect(wakeupsOf(config, windows, 240, wakeups.length)).toEqual({ walked: wakeups, counted: wakeups });
    });
});

describe("a walk without windows", () => {
    let model: BuildModel;
    const plan = { cycle_ticks: 120, hands: new Map([["inserter:1", 1], ["inserter:2", 2]]), dues: new Map([["inserter:2", 0]]), slack: 2 };

    beforeAll(async () => {
        model = modelOf(await loadBuild(config_paths.COPPER_CABLE_FAST));
    });

    it("gives the same answer twice, leaves the model as it was and counts itself", () => {
        const before = structuredClone(model);
        const count = { walks: 0, ticks: 0 };
        const first = walk(model, plan, { cold: true, cycles: 6 }, count);
        expect(first.record.some(hands => hands.get("inserter:2")!.length > 0)).toBe(true);
        expect(walk(model, plan, { cold: true, cycles: 6 }, count)).toEqual(first);
        expect(model).toEqual(before);
        expect(count).toEqual({ walks: 2, ticks: 2 * first.cycles * plan.cycle_ticks });
    });

    it("says which latched start a hand answers", () => {
        const starts = new Map([["inserter:1", [10]], ["inserter:2", [60, 100]]]);
        const { record } = walk(model, plan, { cold: true, cycles: 6, starts }, { walks: 0, ticks: 0 });
        expect(record[0].get("inserter:1")![0]).toMatchObject({ start: 10, latched_start: 0, late: 0 });
    });

    it("gives a start that comes while the hand before still fills a hand of its own", async () => {
        const config = await loadBuild(config_paths.LOGISTIC_SCIENCE_240), cycle_ticks = 880, feed = Array.from({ length: 40 }, (_, k) => k * 22);
        const starts = new Map([["inserter:1", feed], ["inserter:2", [41, 61]]]);
        const hands = new Map([...starts].map(([id, ticks]) => [id, ticks.length]));
        const { record } = walk(modelOf(config), { cycle_ticks, hands, dues: new Map(), slack: 0 }, { cold: true, cycles: 1, starts }, { walks: 0, ticks: 0 });
        expect(record[0].get("inserter:2")!.map(hand => hand.latched_start)).toEqual([0, 1]);
    });

    it("asks for a hand at each of two starts on one tick", () => {
        const starts = new Map([["inserter:1", [10]], ["inserter:2", [60, 60]]]);
        const { record } = walk(model, plan, { cold: true, cycles: 6, starts }, { walks: 0, ticks: 0 });
        expect(record[1].get("inserter:2")!.map(hand => hand.latched_start)).toEqual([0, 1]);
    });
});

describe("the settled starts give every planned hand in the simulator", () => {
    const oneHandEach = (...ticks: number[]) => ticks.map(tick => ({ tick, ends_hand: true }));

    it.each([
        {
            when: "a start comes while the hand before still fills", path: config_paths.LOGISTIC_SCIENCE_240, period_ticks: 88,
            first: { "inserter:1": oneHandEach(3, 14), "inserter:2": oneHandEach(41, 61) },
            hands: { "inserter:1": 2, "inserter:2": 2 }, output_hands_before: 1, most_rounds: 24,
        },
        {
            when: "a hand has two takes", path: config_paths.PROCESSING_UNIT_15_CHEST_FED, period_ticks: 128,
            first: {
                "inserter:1": oneHandEach(3, 11, 19, 27, 35, 43, 67, 75, 83, 99, 107),
                "inserter:2": [1, 33, 65, 97].map((tick, take) => ({ tick, ends_hand: take % 2 === 1 })),
            },
            hands: { "inserter:1": 11, "inserter:2": 2 }, output_hands_before: null, most_rounds: 4,
        },
    ])("where $when", async ({ path, period_ticks, first, hands, output_hands_before, most_rounds }) => {
        const config = await loadBuild(path), model = modelOf(config), cycles = 10;
        const planned = new Map(Object.entries(first)), last_cycle = (cycles - 1) * period_ticks;
        const made = (starts: Map<string, number[]>) => {
            const windows = windowsOf(new Map([...starts].map(([id, ticks]) => [id, { hands: ticks, parts: [] }])), model, period_ticks, 1);
            return countsOf(Object.fromEntries(Object.entries(startsInSimulator(config, windows, period_ticks, cycles)).map(([id, ticks]) => [id, ticks.filter(tick => tick >= last_cycle)])));
        };
        if (output_hands_before !== null) {
            const ticks = new Map([...planned].map(([id, takes]) => [id, takes.map(it => it.tick)]));
            expect(made(ticks)["inserter:2"]).toBe(output_hands_before);
        }
        const plan = { period_ticks, hands: new Map(Object.entries(hands)), dues: new Map([["inserter:2", 0]]) };
        const walks = new LimitedWalks(model, 1e6);
        expect(made(settle(plan, walks, planned, 1, { rounds: 24, settle_cycles: 40 })!)).toEqual(hands);
        // it goes on to the last round where a planned hand is still late
        expect(walks.count.walks).toBeLessThanOrEqual(most_rounds);
    });
});

describe("a planned start without a hand", () => {
    const oneHandEach = (...ticks: number[]) => ticks.map(tick => ({ tick, ends_hand: true }));

    it("leaves no settled starts where the build cannot make that hand", async () => {
        // the machine makes two full hands in a period, and three are planned
        const model = modelOf(await loadBuild(config_paths.LOGISTIC_SCIENCE_240));
        const plan = { period_ticks: 88, hands: new Map([["inserter:1", 2], ["inserter:2", 3]]), dues: new Map([["inserter:2", 0]]) };
        const first = new Map([["inserter:1", oneHandEach(3, 14)], ["inserter:2", oneHandEach(10, 41, 61)]]);
        expect(settle(plan, new LimitedWalks(model, 1e6), first, 1, { rounds: 24, settle_cycles: 40 })).toBeNull();
    });

    it("is spare where another inserter makes the hand on demand", () => {
        const handsAt = (...ticks: number[]) => ticks.map(tick => ({ start: tick, end: tick, item: "iron-plate", topped: undefined }));
        const cycle = new Map([["inserter:1", handsAt(0, 60)], ["inserter:2", handsAt(10, 30, 50, 70)]]);
        const starts = startsOnDemand({ period_ticks: 100, hands: new Map([["inserter:1", 3], ["inserter:2", 3]]) }, { record: [cycle], cycles: 1, repeat: 1, misses: [0], wakeups: [] });
        expect(starts.get("inserter:1")).toEqual([{ tick: 0, ends_hand: true }, { tick: 30, ends_hand: false }, { tick: 60, ends_hand: true }]);
        expect(starts.get("inserter:2")!.filter(it => it.ends_hand)).toHaveLength(4);
    });
});
