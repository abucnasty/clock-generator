import { beforeAll, describe, expect, it } from "vitest";
import { EnableControlMode } from "../../common/enable-control-types";
import type { Config } from "../../config";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { withoutOutsideSupply } from "../../config/outside-supply";
import { balance, flowsOf, modelOf } from "./build-model";
import { walk } from "./build-walk";
import { proposeClocks, type ProposedClock } from "./propose";

const loadBuild = async (path: string): Promise<Config> => withoutOutsideSupply(await loadConfigFromFile(path));
const always = () => true;
const clocksOf = (config: Config, plansPeriod: (ticks: number) => boolean = always): ProposedClock[] => {
    const proposal = proposeClocks(config, plansPeriod);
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

/** The config with windows of its own for its first inserter */
const withOwnWindow = (config: Config, window_cycle_ticks: number): Config => ({
    ...config,
    inserters: config.inserters.map((inserter, index) => index > 0 ? inserter : {
        ...inserter,
        overrides: { ...inserter.overrides, enable_control: { mode: EnableControlMode.CLOCKED, ranges: [{ start: 0, end: 0 }], window_cycle_ticks } },
    }),
});

/** The starts that each inserter makes with the windows of a clock, once the walk repeats, and the window cycles that repeat */
function startsWith(config: Config, { windows, window_cycle_ticks: cycle_ticks }: ProposedClock) {
    const model = modelOf(config), flows = flowsOf(config);
    balance(model, flows.hands);
    const output_cycles = cycle_ticks * flows.ticks_denominator / flows.ticks_numerator;
    const planned = new Map(model.inserters.map(({ id }) => [id, [...flows.hands.get(id)!.values()].reduce((sum, hands) => sum + hands, 0) * output_cycles]));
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
            expect(clocks.length).toBeLessThanOrEqual(6);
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

    it("are the same a second time, and the config is only read", () => {
        const before = structuredClone(from_chest);
        expect(proposeClocks(from_chest, always)).toEqual(proposeClocks(from_chest, always));
        expect(from_chest).toEqual(before);
    });

    it("are repeated until a planning run can be made on them", () => {
        const [once] = clocksOf(from_belt), ticks = once.window_cycle_ticks;
        const [three_times] = clocksOf(from_belt, asked => asked >= 3 * ticks);
        expect(three_times.window_cycle_ticks).toBe(3 * ticks);
        for (const [id, ranges] of Object.entries(once.windows)) {
            expect(three_times.windows[id], id).toEqual([0, 1, 2].flatMap(cycle => ranges.map(([first, last]) => [first + cycle * ticks, last + cycle * ticks])));
        }
        expect(clocksOf(from_belt, () => false)[0]).toEqual(once);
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

    it("refuses the build when it comes before a clock is proven", () => {
        expect(refusalOf(from_chest, 1)).toEqual({ code: "walk_limit", limit_ticks: 1, walks: 1 });
        expect(refusalOf(from_chest, 0)).toMatchObject({ code: "walk_limit", walks: 0 });
    });
});

describe("a build is refused", () => {
    it("where no period gives whole hands", () => {
        expect(refusalOf(withOwnWindow(from_chest, 7))).toMatchObject({ code: "no_whole_hand_period", inserter: "inserter:1", walks: 0 });
    });

    it("where its copies take from the same lane", async () => {
        expect(refusalOf(await loadBuild(config_paths.LOGISTIC_SCIENCE_240))).toMatchObject({ code: "copies_share_a_lane", walks: 0 });
    });

    it("where a machine can stand with a part of its ingredients", async () => {
        expect(refusalOf(await loadBuild(config_paths.IRON_GEAR_WHEEL_BULK))).toMatchObject({ code: "open_kit", machine: "machine:1", walks: 0 });
    });

    it("where no clock is proven", () => {
        const [{ window_cycle_ticks }] = clocksOf(from_chest);
        // one hand in the period is less than the inserter has to bring
        expect(refusalOf(withOwnWindow(from_chest, window_cycle_ticks))).toMatchObject({ code: "no_clock_proven", clocks_tried: expect.any(Number) });
    });
});
