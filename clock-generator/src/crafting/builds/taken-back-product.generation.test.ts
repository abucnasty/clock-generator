import { beforeAll, describe, expect, it } from "vitest";
import { reversed } from "../../../tests/configs/gears-and-sticks";
import { arm, at, item, sticksAndRails, withSecondStickBelt } from "../../../tests/configs/sticks-and-rails";
import { parseConfigFromObject } from "../../config/config-browser";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { quiet } from "../generate-blueprint-test-helpers";
import type { BlueprintGenerationResult } from "../plan/unclocked-run-types";
import { clockFromWindows } from "../plan/unclocked-run";
import { runBuild } from "../plan/unclocked-run-build";
import { LCM_STABILITY_TOLERANCE } from "../plan/unclocked-run-types";
import { buildAsBuiltConfig } from "../trial/trial-core";
import { exportShortfallsOfWindowCycle, exportedProductsOf, type ExportShortfall } from "../trial/export-delivery";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { disturbanceTrialOf, longRunOfFreeRunningBuild, targetOutputOf } from "../trial/trial-long-run";
import { exhaustiveStartPhases } from "../trial/trial-start-phases";
import { runClockOnBuild } from "../trial/trial-core";
import { checkSelectedClock, lossFrom, type CheckedClock, type ClockLoss } from "../trial/selected-clock-check";
import { withSettledOutput } from "../trial/trial";
import { productsOfClock } from "../alternatives/product-rates";
import { productsAfterLoss, type ProductStatus } from "../alternatives/product-status";
import { targetItemOf } from "../sequence/cycle/target-ends";
import { copiesDisturbanceTrial } from "../shared-lanes/shared-lane-trial";
import { OpenRange } from "../../data-types";
import type { ItemRef } from "../../data/item-ref";
import type { SerializableClockWindows } from "../clock/clock";

/**
 * What leaves of each product a second, from what the inserters moved in the run on the clock's windows alone: what the
 * inserters that drop onto a belt drop, less what those that take from a belt take back
 */
function leavingPerSecond(config: { inserters: readonly { id: number; source: { type: string }; sink: { type: string } }[] },
    { clock_only_run, serializable_transfer_history, simulation_duration }: BlueprintGenerationResult): Record<string, number> {
    const moved: Record<string, number> = { "iron-stick": 0, rail: 0 };
    const sign: Record<string, number> = Object.fromEntries(config.inserters.map(it => [`inserter:${it.id}`, (it.sink.type === "belt" ? 1 : 0) - (it.source.type === "belt" ? 1 : 0)]));
    for (const entity of (clock_only_run?.transfer_history ?? serializable_transfer_history).entities) {
        for (const { item_name, amount } of entity.transfers) {
            if (item_name.name in moved) moved[item_name.name] += (sign[entity.entity_id] ?? 0) * amount;
        }
    }
    return Object.fromEntries(Object.entries(moved).map(([name, items]) => [name, items * 60 / simulation_duration.ticks]));
}

function generated(raw: object) {
    const config = parseConfigFromObject(raw);
    const { alternatives, selected_index } = generateClockAlternatives(config, { logger: quiet });
    const selected = alternatives[selected_index];
    return { config, result: selected.result, verdict: selected.verdict, leaving: leavingPerSecond(raw as Parameters<typeof leavingPerSecond>[0], selected.result), products: selected.products };
}

// 2 sticks and 2 rails a second: the rails take 1 stick a second, so machine 1 makes 3
const raw = sticksAndRails(2, 2);
const productsOf = (made: ReturnType<typeof generated>) => made.products?.map(({ item: { name }, items_per_second, made_per_second, status }) => ({ name, items_per_second, made_per_second, status }))
    .sort((a, b) => a.name.localeCompare(b.name));
const both_hold = [
    { name: "iron-stick", items_per_second: 2, made_per_second: 2, status: "holds" },
    { name: "rail", items_per_second: 2, made_per_second: 2, status: "holds" },
];

/** The build written with `setpoint` for `first` and the other product as the rate of its lane, 2 a second */
function withSetpoint(first: string) {
    const { setpoints, copies, ...rest } = raw;
    const lanes = raw.belts[0].lanes.map(lane => lane.ingredient.name === first ? lane : { ...lane, consumption_per_second: 2 });
    return { ...rest, setpoint: { ...setpoints.find(it => it.item.name === first)!, copies }, belts: [{ ...raw.belts[0], strategy: "export", lanes }] };
}

describe.each(["iron-stick", "rail"])("the sticks and rails build written with setpoint %s", first => {
    let made: ReturnType<typeof generated>;
    beforeAll(() => {
        made = generated(withSetpoint(first));
    });

    it("keeps its setpoint as written and gets a stable clock that leaves 2 of each a second", () => {
        expect(made.config.setpoint.item.name).toBe(first);
        expect({ verdict: made.verdict, leaving: made.leaving, products: productsOf(made) }).toEqual({ verdict: "stable", leaving: { "iron-stick": 2, rail: 2 }, products: both_hold });
    });

    // the clock as if its first period had failed with no product short, and the other product fell short after it: in the
    // long run inserter 4 brings the rail machine its stone and steel in one of its two windows, or inserter 2 drops sticks
    // in 4 of its 6
    it("lists the other product as the long run found it, where that run alone finds it short", () => {
        const [id, kept] = first === "iron-stick" ? ["inserter:4", 1] : ["inserter:2", 4];
        const windows = { ...made.result.clock_windows, [id]: made.result.clock_windows[id].slice(0, kept) };
        const { as_built } = made.result.stability_check;
        const failed = { ...made.result, clock_windows: windows, stability_check: { ...made.result.stability_check, as_built: { ...as_built!, first_check_failed: true as const } } };
        expect(made.result.clock_windows[id]).toHaveLength(first === "iron-stick" ? 2 : 6);
        const settled = withSettledOutput(made.config, failed, 1920, quiet);
        const other = first === "iron-stick" ? "rail" : "iron-stick";
        const products = productsOfClock(made.config, settled, { items_per_second: 2, ranking: { meets_target_rate: true, rate_off_target: 0 } });
        const listed = products?.find(it => it.item.name === other);
        expect(listed?.status).toBe("underproduces");
        expect(listed!.made_per_second).toBeLessThan(2);
        // nothing of it in what the assessment and the digest read
        expect(JSON.stringify(settled.stability_check)).not.toContain("short\":true");
    });
});

describe.each(["iron-stick", "rail"])("a clock of the sticks and rails build written with setpoint %s", first => {
    // the windows a period of 1920 ticks: inserter 2 swings 6 hands of 16, 3 sticks a second, and inserter 3 takes 2, 1 a second.
    // The faulty clock keeps 4 of inserter 2's windows: it drops 2 sticks a second, of which inserter 3 takes 1 back, so 1 leaves
    const ticks = (...starts: number[]) => starts.map(start => ({ start, end: start }));
    const windows: SerializableClockWindows = {
        "inserter:1": ticks(2, 642, 1282), "inserter:2": ticks(0, 320, 640, 960, 1280, 1600), "inserter:3": [{ start: 2, end: 10 }, { start: 962, end: 970 }],
        "inserter:4": [{ start: 2, end: 10 }, { start: 962, end: 970 }], "inserter:5": ticks(0, 480, 960, 1440),
    };
    const clockOf = (faulty: boolean): [CheckedClock, SerializableClockWindows] => {
        const picked = faulty ? { ...windows, "inserter:2": ticks(0, 320, 960, 1280) } : windows;
        return [{ config: parseConfigFromObject(withSetpoint(first)), windows: new Map(Object.entries(picked).map(([id, list]) => [id, list.map(range => OpenRange.from(range.start, range.end))])),
            window_cycle_ticks: 1920, expected_output_items: 64, counter: { ticks: 1920, scale: 1 }, swings: {} }, picked];
    };
    const checks: [string, (clock: CheckedClock, windows: SerializableClockWindows) => boolean][] = [
        ["the first period", clock => runClockOnBuild(clock.config, clock.windows, 1920, quiet, {}).stability_check.holds],
        ["the long run", clock => longRunOfFreeRunningBuild(clock.config, clock.windows, 1920, 64, quiet, 108_000, {}, "hands")!.keeps_up],
        ["the recovery after a loss", (clock, windows) => disturbanceTrialOf(clock.config, windows, 1920, 64, quiet).undisturbed.recovers],
        ["the last check of the selected clock", clock => !("loss" in checkSelectedClock(clock, quiet))],
        ["the proof of the start phases", clock => exhaustiveStartPhases(clock.config, clock.windows, 1920, quiet)!.holds],
    ];

    it.each(checks)("%s holds the clock, and not the clock that drops 2 sticks a second of which 1 is taken back", (_check, holds) => {
        expect([holds(...clockOf(false)), holds(...clockOf(true))]).toEqual([true, false]);
    });

    // inserters 3 to 5 have no window, so they are always on: the rail machine takes more sticks back than planned. What counts
    // is what inserter 3 took, not what the plan has it take
    it("the first period finds too few sticks where the inserters of the rail machine are always on", () => {
        const [clock] = clockOf(false);
        const free = new Map([...clock.windows].filter(([id]) => id === "inserter:1" || id === "inserter:2"));
        const check = runClockOnBuild(clock.config, free, 1920, quiet, {}).stability_check;
        expect(check.holds).toBe(false);
        const sticks = first === "iron-stick" ? check.actual_output_items * 60 / 1920 : check.export_shortfalls?.find(it => it.item.name === "iron-stick")?.delivered_per_second;
        expect(sticks).toBeLessThan(1.9);
    });

    // the schema lets a build number its inserters as high as it likes, also as the copies of a run are numbered
    it.each([["the inserter that takes sticks back", 3], ["the output inserter of the sticks", 2], ["the output inserter of the rails", 5]])("every check judges it alike where %s has a number above 100,000", (_name, id) => {
        const renumbered = ([clock, picked]: ReturnType<typeof clockOf>): ReturnType<typeof clockOf> => {
            const key = (it: string) => it === `inserter:${id}` ? `inserter:${100_000 + id}` : it;
            const raw = withSetpoint(first);
            const config = parseConfigFromObject({ ...raw, inserters: raw.inserters.map(it => it.id === id ? { ...it, id: 100_000 + id } : it) });
            return [{ ...clock, config, windows: new Map([...clock.windows].map(([it, list]) => [key(it), list])) }, Object.fromEntries(Object.entries(picked).map(([it, list]) => [key(it), list]))];
        };
        expect(checks.map(([name, holds]) => [name, holds(...renumbered(clockOf(false))), holds(...renumbered(clockOf(true)))])).toEqual(checks.map(([name]) => [name, true, false]));
    });

    // inserter 1 brings plates in 2 of its 3 windows, and inserter 4 the rail machine's stone and steel in 1 of its 2: machine 1
    // makes 2 sticks a second where it has to make 3, and machine 2 1 rail a second, of the 2 it has to make
    it("tells of the other product beside a loss of the first, where both products fall short", () => {
        const [clock] = clockOf(false);
        const stopped = { ...clock, windows: new Map([...clock.windows].map(([id, list]) => [id, id === "inserter:1" ? list.slice(0, 2) : id === "inserter:4" ? list.slice(0, 1) : list])) };
        const loss = lossFrom(stopped, { build: "judged", place: 0 }, quiet);
        expect(loss).not.toBeNull();
        expect(loss).not.toBe("none");
        const { export_shortfalls, products_short } = loss as ClockLoss;
        const other = first === "iron-stick" ? "rail" : "iron-stick";
        expect({ export_shortfalls, products_short }).toMatchObject({ export_shortfalls: undefined, products_short: [{ item: { name: other }, expected_per_second: 2 }] });
        expect(products_short![0].delivered_per_second).toBeLessThan(2);
        expect(structuredClone(loss)).toEqual(loss);
        const after = productsAfterLoss([...both_hold].sort((a, b) => Number(b.name === first) - Number(a.name === first)).map(({ name, items_per_second, made_per_second, status }) => ({ item: item(name) as ItemRef, items_per_second, made_per_second, status: status as ProductStatus })),
            { ...(loss as ClockLoss), items_per_second: 1 });
        expect(after.map(({ item: { name }, status }) => ({ name, status }))).toEqual([{ name: first, status: "underproduces" }, { name: other, status: "underproduces" }]);
        expect(after.find(it => it.item.name === other)!.made_per_second).toBe(2 * products_short![0].delivered_per_second / 2);
    });

    // the early stop watches the setpoint's item alone: it stops a run of 20 periods in the first period of its second half
    // whose sticks are off by more than a hand
    it.runIf(first === "iron-stick")("the run that ends where its output is off runs the clock to its end, and stops the clock that drops 2 sticks a second of which 1 is taken back", () => {
        const ticks = (faulty: boolean) => { const [clock] = clockOf(faulty); return runBuild(buildAsBuiltConfig(clock.config, clock.windows, 1920), { logger: quiet,
            window_cycle_ticks: 1920, warmup_window_cycles: 0, simulate_window_cycles: 20, factorio_states: false,
            stop_off_output: { from_tick: 19_200, bin_ticks: 1920, expected: 64, tolerance: 4 } }).recorded_duration.ticks; };
        expect([ticks(false), ticks(true)]).toEqual([38_400, 21_120]);
    });
});

describe.each([["sticks first", raw], ["rails first", reversed(raw)]])("sticks that the build takes back off their belt for the rails it makes, with the %s", (_order, build) => {
    let made: ReturnType<typeof generated>;
    beforeAll(() => {
        made = generated(build);
    });

    it("get a stable clock that leaves each product at its rate", () => {
        expect({ verdict: made.verdict, leaving: made.leaving }).toEqual({ verdict: "stable", leaving: { "iron-stick": 2, rail: 2 } });
        expect(productsOf(made)).toEqual(both_hold);
    });

    it("are not stable where the rail machine takes back more sticks than it should", () => {
        // inserter 2 keeps its windows and drops 3 sticks a second. With inserters 3 to 5 always on, the rail machine runs
        // at its full 5 rails a second and takes 2.5 of the sticks back: the belt gets 0.5 of the 2.
        const ticks = made.result.simulation_duration.ticks;
        const open = [{ start: 0, end: ticks - 1 }];
        const judged = clockFromWindows(made.config, { ...made.result.clock_windows, "inserter:3": open, "inserter:4": open, "inserter:5": open }, ticks, quiet);
        expect(judged.stability_check.as_built?.holds).toBe(false);
    });

    it("are judged alike by the engine and the simulator, with the histories recorded and without", () => {
        const ticks = made.result.simulation_duration.ticks;
        const open = [{ start: 0, end: ticks - 1 }];
        const asWindows = (raw: SerializableClockWindows) => new Map(Object.entries(raw).map(([id, list]) => [id, list.map(range => OpenRange.from(range.start, range.end))]));
        for (const [windows, holds] of [[made.result.clock_windows, true], [{ ...made.result.clock_windows, "inserter:3": open, "inserter:4": open, "inserter:5": open }, false]] as const) {
            const built = buildAsBuiltConfig(made.config, asWindows(windows), ticks);
            const base = { logger: quiet, cold_start: true, window_cycle_ticks: ticks, warmup_window_cycles: 5, factorio_states: false };
            const on = runBuild(built, { ...base, record_histories: true });
            const off = runBuild(built, { ...base, record_histories: false });
            expect(off.stability_check).toEqual(on.stability_check);
            expect(on.stability_check.holds).toBe(holds);
            // the engine's own sums over the period from what each inserter moved: what the fillers drop, less what the takers take
            const moved = (id: string, item: { name: string }) => [...on.final_history.entries()].filter(([entity]) => entity.id === id)
                .flatMap(([, transfers]) => transfers).filter(it => it.item_name.name === item.name).reduce((sum, it) => sum + it.amount, 0);
            const registry = createEntityRegistryFromConfig(built);
            const output = targetOutputOf(targetItemOf(built.setpoint), registry);
            const sum = (ids: Iterable<string>) => [...ids].reduce((items, id) => items + moved(id, output.item), 0);
            expect(on.stability_check.actual_output_items).toBe(sum(output.output_ids) - sum(output.taker_ids));
            const by_engine = exportShortfallsOfWindowCycle(exportedProductsOf(built, registry), moved, ticks, LCM_STABILITY_TOLERANCE);
            const fields = (list: readonly ExportShortfall[] | undefined, near: (value: number) => unknown = value => value) => (list ?? [])
                .map(({ item, expected_per_second, delivered_per_second, belt_id, inserter_ids, taker_ids }) =>
                    ({ item: item.name, expected_per_second, delivered_per_second: near(delivered_per_second), belt_id, inserter_ids, taker_ids }));
            expect(fields(on.stability_check.export_shortfalls)).toEqual(fields(by_engine, value => expect.closeTo(value, 9)));
        }
    });
});

describe("two copies of the sticks and rails build that share an input belt", () => {
    const shared = (id: number, name: string) => ({ id, type: "turbo-transport-belt", flow_direction: 4, lanes: [{ ingredient: item(name), stack_size: 4 }, { ingredient: null, stack_size: 4 }] });
    const ticks = (...starts: number[]) => starts.map(start => ({ start, end: start }));
    const windows: SerializableClockWindows = {
        "inserter:1": ticks(2, 642, 1282), "inserter:2": ticks(0, 320, 640, 960, 1280, 1600), "inserter:3": [{ start: 2, end: 10 }, { start: 962, end: 970 }],
        "inserter:4": [{ start: 2, end: 10 }, { start: 962, end: 970 }], "inserter:5": ticks(0, 480, 960, 1440),
    };

    it("get a stable clock for both products, and the trials on the copies tell a clock that leaves too few rails from it", () => {
        const plates = { ...sticksAndRails(4, 4), copies: 2 };
        const raw = { ...plates, belts: [...plates.belts, shared(2, "iron-plate")], inserters: plates.inserters.map(it => it.id === 1 ? { ...it, source: at("belt", 2) } : it) };
        const made = generated(raw);
        expect({ verdict: made.verdict, products: made.products?.map(it => it.status) }).toEqual({ verdict: "stable", products: ["holds", "holds"] });
        const { clock_windows, simulation_duration: { ticks: period } } = made.result;
        const trial = copiesDisturbanceTrial(made.config, clock_windows, period, 2 * period / 60, quiet);
        expect(trial).toMatchObject({ survives: true });
        expect(trial).not.toHaveProperty("not_tried");
        // inserter 5 drops rails in none of its windows but the first: no loss is tried on a clock that is short with nothing cut,
        // as the checks of one copy refuse it
        const few_rails = { ...clock_windows, "inserter:5": clock_windows["inserter:5"].slice(0, 1) };
        expect(copiesDisturbanceTrial(made.config, few_rails, period, 2 * period / 60, quiet)).toMatchObject({ not_tried: expect.stringContaining("not at the expected output") });
    });

    // inserter 3 takes sticks and stone off belt 1, so it counts each item. Both copies drop 96 sticks a period and take 32 back
    it("counts of a later copy's taker only the sticks it takes, where it takes stone too", () => {
        const base = sticksAndRails(4, 4);
        const [sticks_lane] = base.belts[0].lanes;
        const config = parseConfigFromObject({
            ...base, setpoints: [base.setpoints[0]], copies: 2, overrides: { terminal_swing_count: 4 },
            belts: [{ ...base.belts[0], lanes: [{ ...sticks_lane, lane_end: { kind: "infinite" } }, { ingredient: item("stone"), stack_size: 4 }] }, shared(3, "steel-plate")],
            chests: [...base.chests, { id: 2, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true }],
            inserters: [...base.inserters.filter(it => it.id < 3), arm(3, at("belt", 1), at("machine", 2), "iron-stick", "stone"),
                arm(4, at("belt", 3), at("machine", 2), "steel-plate"), arm(5, at("machine", 2), at("chest", 2), "rail")],
        });
        const trial = copiesDisturbanceTrial(config, { ...windows, "inserter:3": [{ start: 0, end: 1919 }] }, 1920, 64, quiet);
        expect(trial).toMatchObject({ survives: true, recovered_after_window_cycles: 1 });
        expect(trial).not.toHaveProperty("not_tried");
    });
});

describe("a list of products that the build all takes back: sticks for the rails, and rails for production science packs", () => {
    // machine 3 takes rails back off the belt through inserter 6, and drops the packs into a chest that empties itself
    const both = {
        ...raw,
        machines: [...raw.machines, { id: 3, recipe: item("production-science-pack"), prototype: "assembling-machine-3", crafting_speed: 1.25, productivity: 0 }],
        chests: [...raw.chests, { id: 2, type: "infinity-chest", item_filter: [item("electric-furnace"), item("productivity-module")].map(it => ({ item_name: it, request_count: 200 })) },
            { id: 3, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true }],
        inserters: [...raw.inserters, arm(6, at("belt", 1), at("machine", 3), "rail"), arm(7, at("chest", 2), at("machine", 3), "electric-furnace", "productivity-module"),
            arm(8, at("machine", 3), at("chest", 3), "production-science-pack")],
    };

    it("parses, keeping the first product of the list first", () => {
        expect(parseConfigFromObject(both).setpoint.item.name).toBe("iron-stick");
    });

    // Generate cannot plan it: machine 3's packs have no rate, so the planner has no transfers for inserter 6. It is judged
    // on the clock of the sticks and rails build, with inserters 6 to 8 always on
    it("is judged net in both products", () => {
        const config = parseConfigFromObject(both);
        const ticks = (...starts: number[]) => starts.map(start => OpenRange.from(start, start));
        const open = [OpenRange.from(0, 1919)];
        const windows = new Map(Object.entries({
            "inserter:1": ticks(2, 642, 1282), "inserter:2": ticks(0, 320, 640, 960, 1280, 1600), "inserter:3": [OpenRange.from(2, 10), OpenRange.from(962, 970)],
            "inserter:4": [OpenRange.from(2, 10), OpenRange.from(962, 970)], "inserter:5": ticks(0, 480, 960, 1440), "inserter:6": open, "inserter:7": open, "inserter:8": open,
        }));
        const built = buildAsBuiltConfig(config, windows, 1920);
        const run = runBuild(built, { logger: quiet, cold_start: true, window_cycle_ticks: 1920, warmup_window_cycles: 5, factorio_states: false, record_histories: true });
        const moved = (id: string, name: string) => [...run.final_history.entries()].filter(([entity]) => entity.id === id)
            .flatMap(([, transfers]) => transfers).filter(it => it.item_name.name === name).reduce((sum, it) => sum + it.amount, 0);
        // the sticks: what inserter 2 drops less what inserter 3 takes; the rails: what inserter 5 drops less what inserter 6 takes
        expect(run.stability_check.actual_output_items).toBe(moved("inserter:2", "iron-stick") - moved("inserter:3", "iron-stick"));
        const rails = (run.stability_check.export_shortfalls ?? []).find(it => it.item.name === "rail");
        expect(rails?.delivered_per_second).toBeCloseTo((moved("inserter:5", "rail") - moved("inserter:6", "rail")) * 60 / 1920, 9);
    });
});

describe("sticks that leave on a belt that the build takes from, where its lane states an infinite end, and on a belt of their own", () => {
    it("get a stable clock that leaves both products at their rates", () => {
        const made = generated(withSecondStickBelt());
        expect({ verdict: made.verdict, leaving: made.leaving, products: productsOf(made) }).toEqual({ verdict: "stable", leaving: { "iron-stick": 2, rail: 2 }, products: both_hold });
    });
});
