import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfigSchema } from "../../config/schema";
import { itemRef } from "../../data/item-ref";
import { OpenRange } from "../../data-types";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { phaseShiftedBatchClock } from "../candidates/phase-shifted-batch";
import { pitchPickupsClock } from "../candidates/pitch-pickups";
import { verificationPlanningConfigOf } from "../candidates/round-robin-polling-primitive-policy";
import { timeStudyWindowsClock } from "../candidates/time-study-windows";
import { quiet } from "../generate-blueprint-test-helpers";
import { windowMap } from "../installation";
import { clockOfPlan, exportClock } from "../plan/unclocked-run";
import * as build from "../plan/unclocked-run-build";
import { fractionalSwingsOf, trial_wiring, type TrialConfig } from "../plan/unclocked-run-types";
import { deciderBuildOrderOf, withExportedWiring } from "./trial-core";
import { longRunOfFreeRunningBuild } from "./trial-long-run";

const ORE = "inserter:5", PLATES = "inserter:6";
const chest = (id: number) => ({ type: "chest", id }), machine = (id: number) => ({ type: "machine", id }), belt = { type: "belt", id: 1 };
const stack = (source: object, sink: object) => ({ source, sink, prototype: "stack-inserter", quality: "legendary", stack_size: 16 });
const furnace = (id: number) => ({ id, recipe: itemRef("iron-plate"), crafting_speed: 86.18, productivity: 50, prototype: "electric-furnace" });
const supply = (id: number, item: string) => ({ id, type: "infinity-chest", item_filter: [{ item_name: itemRef(item), request_count: 200 }] });

/**
 * A silo that two furnaces take iron ore from and nobody takes copper plates from. The clock's windows time the inserter of the ore (5).
 * The inserter of the plates (6) is not in the plan: its blueprint has no combinator for it, so it is always enabled and fills the silo.
 */
const config = ConfigSchema.parse({
    setpoint: { item: itemRef("iron-plate"), items_per_second: 40, copies: 1 }, machines: [furnace(1), furnace(2)],
    drills: { configs: [] }, chests: [{ id: 1, type: "rocket-silo" }, supply(2, "copper-plate"), supply(3, "iron-ore")],
    belts: [{ id: 1, type: "turbo-transport-belt", lanes: [1, 2].map(() => ({ ingredient: itemRef("iron-plate"), stack_size: 4 })) }],
    inserters: [stack(chest(1), machine(1)), stack(chest(1), machine(2)), stack(machine(1), belt), stack(machine(2), belt), stack(chest(3), chest(1)),
        { ...stack(chest(2), chest(1)), prototype: "inserter", quality: "normal", stack_size: 1 }],
});

/** The two furnaces and the silo with a drill in place of the inserters that fill it */
const with_drill = ConfigSchema.parse({ ...config, chests: config.chests!.slice(0, 1), inserters: config.inserters.slice(0, 4),
    drills: { configs: [{ id: 5, type: "big-mining-drill", mined_item_name: itemRef("iron-ore"), speed_bonus: 17.5, productivity: 80000, target: chest(1) }] } });

/** Five furnaces with ten inserters: 1 to 5 fill the furnaces, 6 to 10 empty them */
const ten_inserters = ConfigSchema.parse({ ...config, machines: [1, 2, 3, 4, 5].map(furnace), chests: [supply(1, "iron-ore")],
    inserters: [...[1, 2, 3, 4, 5].map(id => stack(chest(1), machine(id))), ...[1, 2, 3, 4, 5].map(id => stack(machine(id), belt))] });

/** With two output swings for each output cycle, which leaves every search below a swing to move */
const two_swings = ConfigSchema.parse({ ...config, overrides: { terminal_swing_count: 2 } });

afterEach(() => {
    vi.restoreAllMocks();
});

describe("a clock is checked with the wiring of its blueprint", () => {
    it.each<[string, string[]]>([["after", [ORE, PLATES]], ["before", [PLATES, ORE]]])("an inserter outside the plan with the windows of a planned one, listed %s it", (_, order) => {
        const plan = build.unclockedRun(config, { logger: quiet });
        const planned = clockOfPlan(plan);
        const all_open = [OpenRange.from(0, plan.run.duration.ticks - 1)];
        const windows = new Map<string, OpenRange[]>([...order.map(id => [id, all_open] as const), ...Array.from(planned.windows).filter(([id]) => !order.includes(id))]);
        const wired = (plan.config as TrialConfig)[trial_wiring]!.resolve(windows, new Map())!;
        const { schedule } = exportClock(plan, planned, windows);
        expect(Array.from(wired).sort()).toEqual(schedule.inserter_combinators.flatMap(it => it.inserter_ids.map(id => `inserter:${id}`)).sort());
        expect(wired.has(ORE)).toBe(true);
        expect(wired.has(PLATES)).toBe(false);
    });

    it.each([["after", ["inserter:2", "inserter:1", "drill:5"]], ["before", ["drill:5", "inserter:2", "inserter:1"]]])("a drill with the windows of planned inserters, listed %s them, has a combinator of its own", (_, order) => {
        const plan = build.unclockedRun(with_drill, { logger: quiet });
        const planned = clockOfPlan(plan);
        const shared = planned.windows.get("inserter:1")!;
        const windows = new Map<string, OpenRange[]>([...order.map(id => [id, shared] as const), ...Array.from(planned.windows).filter(([id]) => !order.includes(id))]);
        const { schedule } = exportClock(plan, planned, windows);
        const groups = schedule.inserter_combinators.map(it => it.inserter_ids.slice().sort());
        expect(groups).toContainEqual([1, 2]);
        const wired = (plan.config as TrialConfig)[trial_wiring]!.resolve(windows, new Map());
        const checked = wired === undefined ? Array.from(windows.keys()) : Array.from(wired);
        expect(checked.filter(id => id.startsWith("inserter:")).sort()).toEqual(groups.flat().map(id => `inserter:${id}`).sort());
        const place = deciderBuildOrderOf(plan.config, windows, plan.run.duration.ticks);
        expect(place["drill:5"]).not.toBe(place["inserter:1"]);
    });

    it("the inserters of one decider have their places in the order in which its schedule names them", () => {
        const plan = build.unclockedRun(config, { logger: quiet });
        const planned = clockOfPlan(plan);
        const first = [OpenRange.from(0, 9)], windows = new Map([["inserter:3", first], ["inserter:4", [OpenRange.from(40, 60)]], ["inserter:1", first],
            ["inserter:2", first], [PLATES, [OpenRange.from(10, 20)]], [ORE, [OpenRange.from(50, 90)]]]);
        const { schedule } = exportClock(plan, planned, windows);
        const in_blueprint = schedule.inserter_combinators.slice().sort((a, b) => a.entity_number - b.entity_number).map(it => it.inserter_ids);
        expect(in_blueprint).toContainEqual([3, 1, 2]);
        const place = deciderBuildOrderOf(plan.config, windows, plan.run.duration.ticks);
        expect(Object.keys(place).filter(id => id !== PLATES).sort((a, b) => place[a] - place[b])).toEqual(in_blueprint.flat().map(id => `inserter:${id}`));
    });

    it("ten inserters have their deciders in the order of their numbers, in the blueprint and in the check", () => {
        const plan = build.unclockedRun(ten_inserters, { logger: quiet });
        const planned = clockOfPlan(plan);
        // each inserter has a window of its own, and the last is listed first
        const windows = new Map<string, OpenRange[]>([10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map(id => [`inserter:${id}`, [OpenRange.from(id, id + 20)]]));
        const { schedule } = exportClock(plan, planned, windows);
        const in_blueprint = schedule.inserter_combinators.slice().sort((a, b) => a.entity_number - b.entity_number).flatMap(it => it.inserter_ids);
        expect(in_blueprint).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
        const place = deciderBuildOrderOf(plan.config, windows, plan.run.duration.ticks);
        expect(Object.keys(place).sort((a, b) => place[a] - place[b])).toEqual(in_blueprint.map(id => `inserter:${id}`));
    });

    it("an inserter without a combinator does not change the order that the others are built in", () => {
        const plan = build.unclockedRun(config, { logger: quiet });
        const planned = clockOfPlan(plan);
        const first = [OpenRange.from(0, 9)], windows = new Map([[PLATES, first], ["inserter:1", first], ["inserter:3", [OpenRange.from(0, 20)]],
            ["inserter:2", [OpenRange.from(30, 39)]], ["inserter:4", [OpenRange.from(40, 60)]], [ORE, [OpenRange.from(50, 90)]]]);
        const { schedule } = exportClock(plan, planned, windows);
        const in_blueprint = schedule.inserter_combinators.slice().sort((a, b) => a.entity_number - b.entity_number).map(it => it.inserter_ids.map(id => `inserter:${id}`));
        const place = deciderBuildOrderOf(plan.config, windows, plan.run.duration.ticks);
        const in_check = Object.keys(place).filter(id => id !== PLATES).sort((a, b) => place[a] - place[b]).map(id => [id]);
        expect(in_check).toEqual(in_blueprint);
    });

    it.each([
        ["Pitch Pickups", () => pitchPickupsClock(two_swings, { logger: quiet })],
        ["Phase-Shifted Batch", () => phaseShiftedBatchClock(two_swings, { logger: quiet })],
        ["Time-Study Windows", () => timeStudyWindowsClock(two_swings, { logger: quiet }, "always")],
        ["Time-Study Windows with a moved output swing", () => timeStudyWindowsClock(two_swings, { logger: quiet }, "moved_output_swing")],
    ])("%s tries its windows with the inserter of the plates always enabled", (_, make) => {
        const runs = vi.spyOn(build, "runBuild");
        make();
        const controls = runs.mock.calls.map(([{ inserters }]) => inserters.map(it => it.overrides?.enable_control?.mode)).filter(it => it.includes("CLOCKED"));
        expect(controls.length).toBeGreaterThan(0);
        expect(controls.filter(it => it[5] !== "ALWAYS")).toHaveLength(0);
    });

    it("holds exactly the clocks that make their output on their blueprint's wiring", () => {
        const { alternatives, selected_index } = generateClockAlternatives(config, { logger: quiet });
        const keeps_up = alternatives.map(({ result }) => {
            const { ticks, exact_ticks } = result.simulation_duration;
            const planning = verificationPlanningConfigOf(config, result);
            const as_built = withExportedWiring({ ...planning, overrides: { ...planning.overrides, derive_clock_windows: false } }, result);
            return longRunOfFreeRunningBuild(as_built, windowMap(result.clock_windows), ticks, result.stability_check.expected_output_items, quiet,
                undefined, fractionalSwingsOf(result.output_cycle_plan, exact_ticks))!.keeps_up;
        });
        expect(alternatives.map(it => it.assessment.holds)).toEqual(keeps_up);
        // the plates fill the silo on every clock, the recommended one too
        expect(alternatives[selected_index]).toMatchObject({ verdict: "unstable", assessment: { holds: false, items_per_second: 0 } });
    });
});
