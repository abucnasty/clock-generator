import { beforeAll, describe, expect, it } from "vitest";
import { ComparisonOperator, EnableControlMode, RuleOperator, ValueReferenceType } from "../../common/enable-control-types";
import { windowCycleTicks, type WindowCycle } from "../../common/subtick-window-cycle";
import type { Config } from "../../config";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { withoutOutsideSupply } from "../../config/outside-supply";
import { containerClockCases, containerClockConfig } from "../../../tests/game/builds/container-clock-fixtures";
import { fraction } from "../../data-types/fraction";
import { DEFAULT_WARMUP_WINDOW_CYCLES } from "../plan/unclocked-run-build";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { quiet } from "../generate-blueprint-test-helpers";
import { simulateClockOnly } from "../trial/trial-long-run";
import { wakeUpsAndCountersOfStock } from "../wake-ups/inserter-counters";
import { balance, flowsOf, modelOf } from "./build-model";
import { walk } from "./build-walk";
import { openTicksOf, wiredPlacesOf } from "./clock-checks";
import { DistinctClocks } from "./clock-parts";
import { copiesModelOf } from "./copies-model";
import { laneUsesOf } from "./lane-pace";
import { handPlanOf, placeHands } from "./place-hands";
import { proposeClocks, type ProposedClock } from "./propose";

const loadBuild = async (path: string): Promise<Config> => withoutOutsideSupply(await loadConfigFromFile(path));
const always = () => true;
const clocksOf = (config: Config, plansPeriod: Parameters<typeof proposeClocks>[1] = always, limit?: number): ProposedClock[] => {
    const proposal = proposeClocks(config, plansPeriod, limit);
    if ("refusal" in proposal) throw new Error(`refused: ${proposal.refusal.code}`);
    return proposal.clocks;
};
const refusalOf = (config: Config, limit?: number) => {
    const proposal = proposeClocks(config, always, limit);
    return "refusal" in proposal ? { ...proposal.refusal, walks: proposal.work.walks } : null;
};

let from_chest: Config, from_belt: Config, two_steps: Config;
beforeAll(async () => {
    from_chest = await loadBuild(config_paths.IRON_PLATE_80_CAR_CHEST);
    from_belt = await loadBuild(config_paths.COPPER_CABLE_FAST);
    two_steps = await loadBuild(config_paths.ELECTRONIC_CIRCUIT_LONG_HANDED);
});

type EnableControl = NonNullable<NonNullable<Config["inserters"][number]["overrides"]>["enable_control"]>;

const CONDITIONAL_CONTROL: EnableControl = {
    mode: EnableControlMode.CONDITIONAL,
    rule_set: {
        operator: RuleOperator.AND,
        rules: [{
            left: { type: ValueReferenceType.CONSTANT, value: 1 },
            operator: ComparisonOperator.EQUAL,
            right: { type: ValueReferenceType.CONSTANT, value: 1 },
        }],
    },
};

/** The config with an own enable control for its first inserter */
const withFirstControl = (config: Config, enable_control: EnableControl): Config => ({
    ...config,
    inserters: config.inserters.map((inserter, index) => index > 0 ? inserter : {
        ...inserter,
        overrides: { ...inserter.overrides, enable_control },
    }),
});

/** The config with windows of its own for its first inserter */
const withOwnWindow = (config: Config, window_cycle_ticks?: number): Config =>
    withFirstControl(config, {
        mode: EnableControlMode.CLOCKED,
        ranges: [{ start: 0, end: 0 }],
        ...(window_cycle_ticks !== undefined && { window_cycle_ticks }),
    });

/** The config with its output inserters always enabled */
const withOutputAlwaysOn = (config: Config, ...outputs: number[]): Config => ({
    ...config,
    inserters: config.inserters.map((inserter, index) => outputs.includes(inserter.id ?? index + 1)
        ? { ...inserter, overrides: { ...inserter.overrides, enable_control: { mode: EnableControlMode.ALWAYS } } } : inserter),
});

/** The hands of each inserter that the output needs in a window cycle */
function plannedHands(config: Config, cycle_ticks: number) {
    const model = modelOf(config), flows = flowsOf(config);
    balance(model, flows.hands);
    const output_cycles = fraction(cycle_ticks).divide(flows.ticks);
    const planned = new Map(model.inserters.map(({ id }) => [id, [...flows.hands.get(id)!.values()].reduce((sum, hands) => sum.add(hands), fraction(0)).multiply(output_cycles).toDecimal()]));
    return { model, planned };
}

/** The starts that each inserter makes with the windows of a clock, once the walk repeats, and the window cycles that repeat */
function startsWith(config: Config, { windows, window_cycle_ticks: cycle_ticks }: ProposedClock) {
    const { model, planned } = plannedHands(config, cycle_ticks);
    const opened = new Map(Object.entries(windows).filter(([id]) => id.startsWith("inserter")).map(([id, ranges]) => {
        const open = new Uint8Array(cycle_ticks);
        for (const [first, last] of ranges) for (let tick = first; tick <= last; tick++) open[(tick + 1) % cycle_ticks] = 1;
        return [id, open];
    }));
    const { record, repeat } = walk(model, { cycle_ticks, hands: new Map([...planned].map(([id, hands]) => [id, Math.round(hands)])), dues: new Map(), slack: 0 },
        { cold: true, cycles: 40, windows: opened }, { walks: 0, ticks: 0 });
    const last = record.slice(-repeat);
    const starts = new Map(model.inserters.map(({ id }) => [id, last.flatMap((made, cycle) => (made.get(id) ?? []).map(hand => cycle * cycle_ticks + hand.start))]));
    return { model, planned, starts, repeat };
}

describe("the clocks of a build", () => {
    it("move whole hands, and two starts of an inserter are never closer than its swing", () => {
        for (const config of [from_chest, from_belt, two_steps]) {
            const clocks = clocksOf(config);
            expect(clocks.length).toBeGreaterThan(0);
            expect(clocks.length).toBeLessThanOrEqual(12);
            expect(clocks[0].is_proven).toBe(true);
            for (const clock of clocks.filter(it => it.is_proven)) {
                const { model, planned, starts, repeat } = startsWith(config, clock);
                expect(repeat).toBeGreaterThan(0);
                for (const { id, items } of model.inserters) {
                    const hands = planned.get(id)!, ticks = starts.get(id)!;
                    expect(hands, id).toBeCloseTo(Math.round(hands), 6);
                    expect(ticks, id).toHaveLength(Math.round(hands) * repeat);
                    const gaps = ticks.map((tick, index) => (ticks[index + 1] ?? ticks[0] + repeat * clock.window_cycle_ticks) - tick);
                    expect(Math.min(...gaps), id).toBeGreaterThanOrEqual(Math.min(...items.map(it => it.cycle)));
                }
            }
        }
    });

    it("have a spare enable window in one of eight periods where a machine can stand with a part of its ingredients", async () => {
        const clocks = clocksOf(await loadBuild(config_paths.IRON_GEAR_WHEEL_BULK));
        expect(clocks.map(it => it.is_proven)).toEqual(clocks.map(() => true));
        expect(clocks.map(it => it.window_cycle_ticks)).toEqual([360, 360, 360, 360, 8 * 360, 8 * 360]);
        // one window more than eight periods have
        expect(clocks[4].windows["inserter:2"]).toHaveLength(9);
    });

    it("start with a spare enable window in one of 32 periods where that saves wakeups and can be planned, with the one in eight periods next", async () => {
        const grenades = await loadBuild(config_paths.GRENADE_240_FILLS_BELT_EXACTLY), period_ticks = 112, asked: WindowCycle[] = [];
        const proposal = proposeClocks(grenades, ticks => {
            asked.push(ticks);
            return true;
        });
        expect("clocks" in proposal).toBe(true);
        if (!("clocks" in proposal)) return;
        const [rarer, next, ...others] = proposal.clocks_by_way[0];
        expect([rarer.window_cycle_ticks, rarer.is_proven, next.window_cycle_ticks]).toEqual([32 * period_ticks, true, 8 * period_ticks]);
        expect(others).toHaveLength(4);
        expect([...new Set(asked)]).toEqual([period_ticks, 32 * period_ticks]);
        // the whole build is refused when one of its clocks cannot be planned
        const without_proposal = proposeClocks(grenades, ticks => ticks !== 32 * period_ticks);
        expect("clocks" in without_proposal).toBe(true);
        if (!("clocks" in without_proposal)) return;
        const without = without_proposal.clocks_by_way[0];
        expect(without.slice(0, 5)).toEqual([next, ...others]);
        expect(without).toHaveLength(6);
    });

    it("are the same a second time, and the config is only read", () => {
        const before = structuredClone(from_chest);
        expect(proposeClocks(from_chest, always)).toEqual(proposeClocks(from_chest, always));
        expect(from_chest).toEqual(before);
    });

    it("are each another one, and each that holds was asked whether it comes back after a stop", async () => {
        // without the last question the fourth clock counts as one that leaves a part of a transfer group
        const lds = await loadBuild(config_paths.LDS_240);
        const clocks = clocksOf({ ...lds, setpoint: { ...lds.setpoint, items_per_second: 160 } }), distinct = new DistinctClocks();
        expect(clocks.length).toBeGreaterThanOrEqual(6);
        expect(clocks.length).toBeLessThanOrEqual(12);
        expect(clocks.map(it => distinct.add(it))).toEqual(clocks.map(() => true));
        expect(clocks.map(it => it.is_proven)).toEqual(clocks.map(() => true));
    });

    it("come with the fewest openings first, where a window that goes on over the end of the window cycle opens once", async () => {
        const proposal = proposeClocks(await loadBuild(config_paths.INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK), always);
        expect("clocks" in proposal).toBe(true);
        if (!("clocks" in proposal)) return;
        const clocks = proposal.clocks_by_way[0];
        const openings = clocks.map(({ windows, window_cycle_ticks }) => {
            const signals = new Set(Object.values(windows).map(ranges => {
                const open = new Array<boolean>(window_cycle_ticks).fill(false);
                for (const [first, last] of ranges) open.fill(true, first, last + 1);
                return open.flatMap((is_open, tick) => is_open && !open.at(tick - 1) ? [tick] : []).join();
            }));
            return [...signals].reduce((sum, ticks) => sum + (ticks ? ticks.split(",").length : 0), 0);
        });
        expect(clocks.some(({ windows, window_cycle_ticks }) => Object.values(windows).some(ranges => ranges[0][0] === 0 && ranges.at(-1)![1] === window_cycle_ticks - 1))).toBe(true);
        expect(openings).toEqual([...openings].sort((a, b) => a - b));
    });

    it("come with the short windows first where the first clock wastes looks, and with the long ones where it wastes none", () => {
        const tank = containerClockCases().find(it => it.name === "container-tank-mixed")!;
        const longestOf = ({ windows }: ProposedClock) => Math.max(...windows["inserter:1"].map(([from, to]) => to - from + 1));
        const longerBy = (config: Config) => {
            // the clock with rarer spare enable windows that can stand in front has another window cycle
            const [first, second] = clocksOf(config).filter((it, _, [, { window_cycle_ticks }]) => it.window_cycle_ticks === window_cycle_ticks);
            return longestOf(first) - longestOf(second);
        };
        // windows of 1 and of 6 ticks. In the simulator the clock with the short ones has 4.7 wakeups a minute, the other one 7.0
        expect(longerBy(withoutOutsideSupply(containerClockConfig(tank)))).toBe(1 - 6);
        expect(longerBy(from_chest)).toBe(6 - 1);
    });

    it("come with one first that wakes its inserters seldom in the simulator, where the clocks waste as many looks", async () => {
        const config = await loadBuild(config_paths.IRON_BACTERIA_380_CULTIVATION);
        const wakeUpsOf = ({ windows, window_cycle_ticks }: ProposedClock) => {
            const clock = Object.fromEntries(Object.entries(windows).map(([id, ranges]) => [id, ranges.map(([start, end]) => ({ start, end }))]));
            const stock = simulateClockOnly(config, clock, window_cycle_ticks, 20, quiet);
            return wakeUpsAndCountersOfStock(stock, config, 10 * window_cycle_ticks).wake_ups.wake_ups_per_minute;
        };
        const [first, ...others] = clocksOf(config).filter(it => it.is_proven).map(wakeUpsOf);
        // some of the others have about 400 a minute
        expect(first).toBeLessThan(Math.max(...others) / 2);
    });

    it("are accepted only where they make their full output right after the simulator's warm-up, not a window cycle later", async () => {
        const build = await loadBuild(config_paths.MILITARY_SCIENCE_240), entity_registry = createEntityRegistryFromConfig(build);
        const accepted = clocksOf(build).filter(it => it.is_proven);
        expect(accepted.length).toBeGreaterThan(0);
        const items_per_second = accepted.map(({ windows, window_cycle_ticks: cycle_ticks }) => {
            const { model, planned } = plannedHands(build, cycle_ticks);
            const { record, repeat } = walk(model, { cycle_ticks, hands: planned, dues: new Map(), slack: 0 }, {
                cold: true, cycles: DEFAULT_WARMUP_WINDOW_CYCLES + 1, windows: openTicksOf(windows, cycle_ticks), wired_places: wiredPlacesOf(entity_registry, windows),
            }, { walks: 0, ticks: 0 });
            // a walk that repeats before that stays as it is
            const after_warm_up = record.slice(-(repeat || 1));
            const hands = after_warm_up.flatMap(cycle => [...cycle.get("inserter:1")!, ...cycle.get("inserter:2")!]).length;
            return hands * 16 / (after_warm_up.length * cycle_ticks) * 60;
        });
        // the sample makes 240 packs a second with five copies
        expect(items_per_second).toEqual(accepted.map(() => 240 / 5));
    });

    it("say that the output falls short where one copy alone does not hold from every start, not that it does so after a stop", async () => {
        const build = await loadBuild(config_paths.AUTOMATION_SCIENCE_240);
        // the sample with the numbers of its two inserters swapped: the one that puts packs on the belt is wired first, so it acts last when both open together
        const clocks = clocksOf({ ...build, inserters: build.inserters.map(it => ({ ...it, id: 3 - it.id! })) });
        expect(clocks.map(it => it.refused_for)).toEqual([null, null, null, null, null, "output"]);
    });

    it("keep the windows that the user sets for an inserter, also at the pace of a shared lane", async () => {
        const config = await loadBuild(config_paths.FLYING_ROBOT_FRAME_80), id = "inserter:2";
        const [{ windows: { [id]: own }, window_cycle_ticks }] = clocksOf(config);
        const with_own: Config = { ...config, inserters: config.inserters.map((inserter, index) => `inserter:${inserter.id ?? index + 1}` !== id ? inserter : {
            ...inserter,
            overrides: { ...inserter.overrides, enable_control: { mode: EnableControlMode.CLOCKED, ranges: own.map(([start, end]) => ({ start, end })), window_cycle_ticks } },
        }) };
        // the first clocks of this build are at the pace of the lanes: they left the inserter without windows, so always enabled
        const clocks = clocksOf(with_own);
        expect(clocks[0].is_proven).toBe(true);
        expect(clocks.map(it => [it.window_cycle_ticks, it.windows[id]])).toEqual(clocks.map(() => [window_cycle_ticks, own]));
    });

    it("are repeated until a planning run can be made on them", () => {
        const [once] = clocksOf(from_belt), ticks = once.window_cycle_ticks;
        const [three_times] = clocksOf(from_belt, asked => windowCycleTicks(asked) >= 3 * ticks);
        expect(three_times.window_cycle_ticks).toBe(3 * ticks);
        for (const [id, ranges] of Object.entries(once.windows)) {
            expect(three_times.windows[id], id).toEqual([0, 1, 2].flatMap(cycle => ranges.map(([first, last]) => [first + cycle * ticks, last + cycle * ticks])));
        }
    });
});

// Two builds that were worked out by hand, each as one of its copies and with all of them
describe("a build worked out by hand", () => {
    const oneCopyOf = async (path: string, items_per_second: Config["setpoint"]["items_per_second"]): Promise<Config> => {
        const config = await loadBuild(path);
        return { ...config, setpoint: { item: config.setpoint.item, items_per_second, copies: 1 } };
    };
    /** The ticks that the calculation gives the hands of each inserter in a period */
    const calculated = (config: Config, period_ticks: number) => {
        const model = modelOf(config), flows = flowsOf(config);
        balance(model, flows.hands);
        const plan = handPlanOf(config, model.facts, flows.hands);
        const placed = placeHands(plan, { period_ticks, output_cycles: fraction(period_ticks).divide(flows.ticks).round() }, false);
        return Object.fromEntries([...placed].map(([id, ticks]) => [id, ticks.map(it => it.tick)]));
    };

    it("gets its period, its hands and its windows, where one machine makes logistic science", async () => {
        const config = await oneCopyOf(config_paths.LOGISTIC_SCIENCE_240, { numerator: 240, denominator: 11 });
        expect(calculated(config, 88)).toEqual({ "inserter:1": [2, 13], "inserter:2": [0, 44] });
        expect(clocksOf(config)[0]).toEqual({ window_cycle_ticks: 88, is_proven: true, refused_for: null, windows: { "inserter:1": [[2, 10], [19, 27]], "inserter:2": [[22, 27], [68, 73]] } });
    });

    it("gets its period and its hands, and few windows by joined hands, where six machines make inserters", async () => {
        const config = await oneCopyOf(config_paths.INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK, 80);
        expect(calculated(config, 72)).toEqual({
            // the output, then gears and circuits for the same machine
            "inserter:9": [0, 17, 24, 41, 48, 65], "inserter:5": [2, 19, 27, 43, 51, 67], "inserter:8": [2, 19, 30, 43, 54, 67],
            // plates for that machine and for the gears
            "inserter:6": [2, 26, 50], "inserter:7": [2, 26, 50], "inserter:10": [4, 29, 53], "inserter:11": [4, 29, 53],
            // ore
            "inserter:1": [4, 28], "inserter:2": [4, 28], "inserter:3": [6, 31], "inserter:4": [6, 31],
        });
        const [first] = clocksOf(config);
        expect(first).toMatchObject({ window_cycle_ticks: 72, is_proven: true });
        expect(first.windows).toMatchObject({ "inserter:8": [[2, 65]], "inserter:9": [[0, 71]] });
    });

    it("gets each hand on the tick that the fractions give, where the decimals lie just below it", async () => {
        const hands = calculated(await loadBuild(config_paths.ADVANCED_CIRCUIT_230), 6336);
        // hand n of 253 leaves after n * 6336 / 253 ticks, or in the part of 11 hands that begins every 6336 / 23 ticks. As decimals: 3455.9999999999995
        expect([138, 161, 207].map(hand => hands["inserter:7"][hand])).toEqual([3456, 4032, 5184]);
        expect(hands["inserter:8"][195]).toBe(4896);
        // and what one of them needs moves with it
        expect(hands["inserter:3"][101]).toBe(3458);
    });

    /** Walks a clock on all copies, with their lanes between them: the output hands of each copy in a window cycle, and the longest pickup from a belt */
    const onAllCopies = (config: Config, { windows, window_cycle_ticks: cycle_ticks }: ProposedClock, output: string) => {
        const { model, copies, ways } = copiesModelOf(config, modelOf(config))!, opened = openTicksOf(windows, cycle_ticks);
        const ofOriginal = <T>(values: ReadonlyMap<string, T>) => new Map(model.inserters.map(({ id, original_id }) => [id, values.get(original_id)!]));
        const hands = ofOriginal(new Map(Object.entries(windows).map(([id, { length }]) => [id, length])));
        const shared_lanes = ways[0]();
        const { record, repeat } = walk(model, { cycle_ticks, hands, dues: new Map(), slack: 0 },
            { cold: true, cycles: 200, windows: ofOriginal(opened), shared_lanes }, { walks: 0, ticks: 0 });
        const last = record.slice(-repeat), ofInserter = (id: string) => last.flatMap(cycle => cycle.get(id)!);
        return {
            copies, repeat, lanes: laneUsesOf(shared_lanes),
            output_hands: model.inserters.filter(it => it.original_id === output).map(({ id }) => ofInserter(id).length / repeat),
            longest_pickup: Math.max(...model.inserters.filter(it => it.source.kind === "lane").flatMap(({ id }) => ofInserter(id).map(({ start, end }) => end - start))),
        };
    };

    it("keeps its clock with eleven copies on two full lanes, where the longest pickup from a belt takes three ticks", async () => {
        const config = await loadBuild(config_paths.LOGISTIC_SCIENCE_240), [first] = clocksOf(config);
        expect(first).toEqual({ window_cycle_ticks: 88, is_proven: true, refused_for: null, windows: { "inserter:1": [[2, 10], [19, 27]], "inserter:2": [[22, 27], [68, 73]] } });
        const { copies, repeat, lanes, output_hands, longest_pickup } = onAllCopies(config, first, "inserter:2");
        expect({ copies, output_hands, longest_pickup }).toEqual({ copies: 11, output_hands: Array.from({ length: 11 }, () => 2), longest_pickup: 3 });
        expect(repeat).toBeGreaterThan(0);
        expect(lanes).toHaveLength(2);
        for (const { lane, takers } of lanes) {
            expect(takers.map(it => (it.parts_from_entry - takers[0].parts_from_entry) / lane.speed)).toEqual(Array.from({ length: 11 }, (_, copy) => 48 * copy));
            // one hand of 16 a period for each copy
            expect(lane.supply * 88).toBe(11 * 16);
        }
    });

    it("keeps the clock with joined hands where three copies of the six machines share their lanes", async () => {
        const config = await loadBuild(config_paths.INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK), [first] = clocksOf(config);
        expect(first).toMatchObject({ window_cycle_ticks: 72, is_proven: true, windows: { "inserter:8": [[2, 65]], "inserter:9": [[0, 71]] } });
        expect(onAllCopies(config, first, "inserter:9")).toMatchObject({ copies: 3, output_hands: [6, 6, 6] });
    });
});

describe("a build whose output inserter is always enabled", () => {
    it("has only the clocks accepted that bring all its ingredients", async () => {
        const clocks = clocksOf(withOutputAlwaysOn(await loadBuild(config_paths.LOGISTIC_SCIENCE_240), 2));
        const faultOf = (windows: ProposedClock["windows"]) => clocks.find(it => JSON.stringify(it.windows) === JSON.stringify(windows))?.refused_for;
        expect(faultOf({ "inserter:1": [[2, 10], [75, 83]] })).toBeNull();
        // the simulator does not find this one stable
        expect(faultOf({ "inserter:1": [[13, 17], [67, 86]] })).toBe("output");
        for (const { is_proven, refused_for } of clocks) expect(is_proven).toBe(refused_for === null);
    });

    it("is refused where no other inserter has a hand to plan", async () => {
        const config = withOutputAlwaysOn(await loadBuild(config_paths.STONE_BRICK_120_DRILL_DIRECT_INSERT), 1);
        expect(refusalOf(config)).toEqual({ code: "no_clock_proven", clocks_tried: 0, walks: 0 });
    });
});

describe("the limit", () => {
    it("stops a build at the same count each time, and keeps the clocks that were proven before", () => {
        const whole = proposeClocks(from_chest, always), limit = Math.floor(whole.work.ticks / 2);
        const cut = proposeClocks(from_chest, always, limit);
        expect(cut).toEqual(proposeClocks(from_chest, always, limit));
        expect(cut.work.walks).toBeLessThan(whole.work.walks);
        expect("clocks" in cut && cut.clocks.some(it => it.is_proven)).toBe(true);
    });

    it("gives only proven clocks when it stops the work, wherever that is", () => {
        const { ticks } = proposeClocks(from_belt, always).work;
        const stopped = Array.from({ length: 40 }, (_, step) => proposeClocks(from_belt, always, Math.floor(ticks * (step + 1) / 40)));
        const offered = [proposeClocks(from_belt, always, 7200), ...stopped].flatMap(it => "clocks" in it ? [it.clocks] : []);
        expect(offered.length).toBeGreaterThan(1);
        for (const clocks of offered) expect(clocks.map(it => it.is_proven)).toEqual(clocks.map(() => true));
    });

    it("gives only proven clocks when the try of a rarer spare enable window reaches it, also where that clock is taken", async () => {
        const grenades = await loadBuild(config_paths.GRENADE_240_FILLS_BELT_EXACTLY);
        const config: Config = { ...grenades, setpoint: { ...grenades.setpoint, items_per_second: { numerator: 8960, denominator: 41 } } };
        const [{ window_cycle_ticks }] = clocksOf(config), whole = proposeClocks(config, always).work.ticks;
        const without = proposeClocks(config, ticks => ticks !== window_cycle_ticks);
        expect("clocks" in without && without.clocks.some(it => !it.is_proven)).toBe(true);
        // the first limit cuts the try, the second one is reached with its last walk
        const cut = clocksOf(config, always, without.work.ticks + 1), taken = clocksOf(config, always, whole);
        expect([cut[0].window_cycle_ticks, taken[0].window_cycle_ticks]).toEqual([window_cycle_ticks / 4, window_cycle_ticks]);
        for (const clocks of [cut, taken]) expect(clocks.map(it => it.is_proven)).toEqual(clocks.map(() => true));
    });

    it("offers no clock whose check of a transfer group it cut", async () => {
        const gears = await loadBuild(config_paths.IRON_GEAR_WHEEL_BULK), whole = proposeClocks(gears, always).work;
        const stopped = Array.from({ length: 20 }, (_, step) => proposeClocks(gears, always, Math.floor(whole.ticks * (step + 1) / 20)));
        const offered = stopped.flatMap(it => "clocks" in it ? [it.clocks] : []);
        expect(offered.length).toBeGreaterThan(1);
        expect(offered.length).toBeLessThan(stopped.length);
        for (const clocks of offered) expect(clocks.map(it => it.is_proven)).toEqual(clocks.map(() => true));
    });

    it("counts the walks of all copies, and offers no clock that they had not accepted before it", async () => {
        const shared = await loadBuild(config_paths.LOGISTIC_SCIENCE_240), whole = proposeClocks(shared, always).work;
        const one_copy: Config = { ...shared, setpoint: { ...shared.setpoint, items_per_second: { numerator: 240, denominator: 11 }, copies: 1 } };
        const { ticks } = proposeClocks(one_copy, always).work;
        expect(whole.ticks).toBeGreaterThan(2 * ticks);
        // enough for the clocks of one copy, but not for a walk of all copies after each stop
        expect(refusalOf(shared, ticks)).toMatchObject({ code: "walk_limit", limit_ticks: ticks });
        const stopped = Array.from({ length: 6 }, (_, step) => proposeClocks(shared, always, Math.floor(whole.ticks * (step + 1) / 7)));
        const offered = stopped.flatMap(it => "clocks" in it ? [it.clocks] : []);
        expect(offered.length).toBeGreaterThan(0);
        for (const clocks of offered) expect(clocks.map(it => it.is_proven)).toEqual(clocks.map(() => true));
    });

    it("refuses the build when it comes before a clock is proven", () => {
        expect(refusalOf(from_chest, 1)).toEqual({ code: "walk_limit", limit_ticks: 1, walks: 1 });
        expect(refusalOf(from_chest, 0)).toMatchObject({ code: "walk_limit", walks: 0 });
    });
});

describe("a build is refused", () => {
    it("where no period gives whole hands, for each own-control reason and for a calculation fault", () => {
        const check = (config: Config, inserter: string | null, message: string) => {
            const proposal = proposeClocks(config, always);
            expect(proposal.work).toEqual({ walks: 0, ticks: 0 });
            expect("refusal" in proposal).toBe(true);
            if (!("refusal" in proposal)) return;
            expect(proposal.refusal).toMatchObject({ code: "no_whole_hand_period", inserter });
            expect(proposal.refusal.code === "no_whole_hand_period" && proposal.refusal.error).toBeInstanceOf(Error);
            expect((proposal.refusal.code === "no_whole_hand_period" ? proposal.refusal.error as Error : null)?.message).toBe(message);
        };
        check(withFirstControl(from_chest, CONDITIONAL_CONTROL), "inserter:1", "inserter:1 is CONDITIONAL");
        check(withOwnWindow(from_chest, 7), "inserter:1", "inserter:1 is CLOCKED on 7 ticks, which does not divide 72");
        check(withOwnWindow(from_chest), "inserter:1", "inserter:1 is CLOCKED on no stated ticks, which does not divide 72");
        check({ ...from_chest, machines: [] }, null, "Entity with ID machine:1 does not exist");
    });

    it("before any walk, where no planning run can be made on the period or on a repeat of it", () => {
        const [{ window_cycle_ticks: period_ticks }] = clocksOf(from_belt), asked: WindowCycle[] = [];
        const { work, ...rest } = proposeClocks(from_belt, ticks => {
            asked.push(ticks);
            return false;
        });
        expect(rest).toEqual({ refusal: { code: "no_planning_run", period_ticks } });
        expect(work).toEqual({ walks: 0, ticks: 0 });
        // a clock with spare enable windows can cover up to eight periods
        expect(asked).toEqual([1, 2, 3, 4, 5, 6, 8].map(it => it * period_ticks));
    });

    it("with the error where the lanes that its copies share cannot be laid out, and not checked as one copy", async () => {
        const config = await loadBuild(config_paths.FLYING_ROBOT_FRAME_80);
        const without_distance: Config = { ...config, setpoint: { ...config.setpoint, copy_offset: { x: 0, y: 0 } } };
        expect(() => proposeClocks(without_distance, always)).toThrow("The copies on lane 1 of belt 2 need copy_offset along the lane");
    });

    it("where no clock is proven", () => {
        const [{ window_cycle_ticks }] = clocksOf(from_chest);
        // one hand in the period is less than the inserter has to bring
        expect(refusalOf(withOwnWindow(from_chest, window_cycle_ticks))).toMatchObject({ code: "no_clock_proven", clocks_tried: expect.any(Number) });
    });
});

describe("planning with and without output turns", () => {
    const keyOf = ({ window_cycle_ticks, windows }: ProposedClock) => JSON.stringify([window_cycle_ticks, windows]);

    it("tries both ways, keeps at most six clocks from each, counts duplicates once, and keeps each way's order", async () => {
        const lds = await loadBuild(config_paths.LDS_240);
        const proposal = proposeClocks(lds, always);
        expect("clocks" in proposal).toBe(true);
        if (!("clocks" in proposal)) return;

        const [with_turns, without_turns] = proposal.clocks_by_way;
        expect(with_turns.length).toBeGreaterThan(0);
        expect(with_turns.length).toBeLessThanOrEqual(6);
        expect(without_turns.length).toBeGreaterThan(0);
        expect(without_turns.length).toBeLessThanOrEqual(6);

        const with_keys = new Set(with_turns.map(keyOf));
        const unique_without = without_turns.filter(it => !with_keys.has(keyOf(it)));
        expect(unique_without.length).toBeGreaterThan(0);
        expect(proposal.clocks.length).toBeGreaterThan(with_turns.length);
        expect(proposal.clocks.length).toBeLessThanOrEqual(12);

        const distinct = new DistinctClocks();
        expect(proposal.clocks.map(it => distinct.add(it))).toEqual(proposal.clocks.map(() => true));
        expect(proposal.clocks.map(keyOf)).toEqual([...with_turns, ...unique_without].map(keyOf));
        expect(proposal.clocks[0]).toEqual(with_turns[0]);
        expect(proposal.clocks[with_turns.length]).toEqual(unique_without[0]);

        // When both ways produce the same clocks, duplicates are counted once.
        const single = proposeClocks(from_belt, always);
        expect("clocks" in single).toBe(true);
        if (!("clocks" in single)) return;
        expect(single.clocks_by_way[0].length).toBeLessThanOrEqual(6);
        expect(single.clocks_by_way[1].length).toBeLessThanOrEqual(6);
        expect(single.clocks.length).toBeLessThan(single.clocks_by_way[0].length + single.clocks_by_way[1].length);
        expect(single.clocks.length).toBeLessThanOrEqual(6);
    });

    const expectMixedWay = (way: readonly ProposedClock[]) => {
        expect(way.length).toBeGreaterThan(0);
        expect(way.length).toBeLessThanOrEqual(6);
        expect(way.some(it => it.is_proven)).toBe(true);
        expect(way.some(it => !it.is_proven)).toBe(true);
        for (const clock of way) {
            expect(clock.is_proven).toBe(clock.refused_for === null);
        }
        const first_failed = way.findIndex(it => !it.is_proven);
        expect(first_failed).toBeGreaterThan(0);
        expect(way.slice(0, first_failed).every(it => it.is_proven)).toBe(true);
        expect(way.slice(first_failed).every(it => !it.is_proven)).toBe(true);
    };

    it("keeps proven clocks before failed ones in each way, marks failed clocks with their fault, and omits a way with no proven clock", async () => {
        const iron_bacteria = await loadBuild(config_paths.IRON_BACTERIA_380_CULTIVATION);
        const both_mixed = proposeClocks(iron_bacteria, always);
        expect("clocks" in both_mixed).toBe(true);
        if (!("clocks" in both_mixed)) return;
        const [with_turns, without_turns] = both_mixed.clocks_by_way;
        expectMixedWay(with_turns);
        expectMixedWay(without_turns);
        expect(with_turns.filter(it => !it.is_proven).map(it => it.refused_for)).toContain("output");
        expect(without_turns.filter(it => !it.is_proven).map(it => it.refused_for)).toContain("stop");
        for (const clock of both_mixed.clocks) {
            expect(clock.is_proven).toBe(clock.refused_for === null);
        }

        const foundry_chain = await loadBuild(config_paths.UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN);
        const partial = proposeClocks(foundry_chain, always);
        expect("clocks" in partial).toBe(true);
        if (!("clocks" in partial)) return;
        expectMixedWay(partial.clocks_by_way[0]);
        expect(partial.clocks_by_way[1]).toEqual([]);
        expect(partial.clocks).toEqual(partial.clocks_by_way[0]);
    });

    it("offers only proven clocks when the tick limit stops a build that otherwise includes failed clocks", async () => {
        const iron_bacteria = await loadBuild(config_paths.IRON_BACTERIA_380_CULTIVATION);
        const whole = proposeClocks(iron_bacteria, always);
        expect("clocks" in whole && whole.clocks.some(it => !it.is_proven)).toBe(true);
        const stopped = Array.from({ length: 6 }, (_, step) =>
            proposeClocks(iron_bacteria, always, Math.floor(whole.work.ticks * (step + 1) / 7)));
        const offered = stopped.flatMap(it => "clocks" in it ? [it] : []);
        expect(offered.length).toBeGreaterThan(0);
        for (const proposal of offered) {
            expect(proposal.clocks.every(it => it.is_proven && it.refused_for === null)).toBe(true);
            for (const way of proposal.clocks_by_way) {
                expect(way.length).toBeLessThanOrEqual(6);
                expect(way.every(it => it.is_proven && it.refused_for === null)).toBe(true);
            }
        }
    });
});
