import { describe, expect, it } from "vitest";
import { ConfigSchema } from "../../config/schema";
import { itemRef } from "../../data/item-ref";
import { OpenRange } from "../../data-types";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { verificationPlanningConfigOf } from "../candidates/round-robin-polling-primitive-policy";
import { quiet } from "../generate-blueprint-test-helpers";
import { windowMap } from "../installation";
import { clockOfPlan, exportClock } from "../plan/unclocked-run";
import { unclockedRun } from "../plan/unclocked-run-build";
import { fractionalSwingsOf, trial_wiring, type TrialConfig } from "../plan/unclocked-run-types";
import { withExportedWiring } from "./trial-core";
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

describe("a clock is checked with the wiring of its blueprint", () => {
    it.each<[string, string[]]>([["after", [ORE, PLATES]], ["before", [PLATES, ORE]]])("an inserter outside the plan with the windows of a planned one, listed %s it", (_, order) => {
        const plan = unclockedRun(config, { logger: quiet });
        const planned = clockOfPlan(plan);
        const all_open = [OpenRange.from(0, plan.run.duration.ticks - 1)];
        const windows = new Map<string, OpenRange[]>([...order.map(id => [id, all_open] as const), ...Array.from(planned.windows).filter(([id]) => !order.includes(id))]);
        const wired = (plan.config as TrialConfig)[trial_wiring]!.resolve(windows, new Map())!;
        const { schedule } = exportClock(plan, planned, windows);
        expect(Array.from(wired).sort()).toEqual(schedule.inserter_combinators.flatMap(it => it.inserter_ids.map(id => `inserter:${id}`)).sort());
        expect(wired.has(ORE)).toBe(true);
        expect(wired.has(PLATES)).toBe(false);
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
