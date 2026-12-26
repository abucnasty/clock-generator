import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AssertionError } from "../../common/assert";
import { FeasibilityError } from "../../config";
import { ConfigSchema, type Config } from "../../config/schema";
import { generateClockAlternatives, recommendedForRegions, runRegionLayerTask } from "../alternatives/alternatives";
import { planClockAlternatives } from "../alternatives/alternatives-plan";
import type { ClockAlternativesResult } from "../alternatives/alternatives-types";
import { SecondaryPlanningInvariantError } from "../candidates/round-robin-polling-primitive-policy";
import { quiet } from "../generate-blueprint-test-helpers";
import { SimulatorExecutionError } from "../plan/run-backend";
import { CodedError, reasonOf } from "../run-log/maker-log";
import { combineClockAlternativeRuns } from "../search";

// the generation tests run the engine from dist/ (vitest.config.ts): the steps are changed on the modules the engine calls
const crafting = createRequire(__filename);
const layer: typeof import("../alternatives/region-layer") = crafting("../../../dist/crafting/alternatives/region-layer.js");
const feasibility: typeof import("../plan/feasibility/assert-feasible") = crafting("../../../dist/crafting/plan/feasibility/assert-feasible.js");
const definitions: typeof import("../alternatives/alternatives-definitions") = crafting("../../../dist/crafting/alternatives/alternatives-definitions.js");
const planner: typeof import("../search/ordinary/planner") = crafting("../../../dist/crafting/search/ordinary/planner.js");

/**
 * A gear machine that feeds two groups, each of a transport belt machine and a fast transport belt machine. Each group fills its own
 * lane of belt 2, so one group alone keeps the export of both lanes: at 2 a second on each, more than its transport belt machine crafts.
 */
function twoGroups(export_per_lane: number, target = 4): Config {
    const n = (name: string) => ({ name, quality: "normal" });
    const maker = (id: number, name: string, crafting_speed: number) => ({ id, recipe: n(name), prototype: "assembling-machine-3", crafting_speed, productivity: 0 });
    const arm = (id: number, source: [string, number], sink: [string, number], lane?: number) => ({ id, source: { type: source[0], id: source[1] },
        sink: { type: sink[0], id: sink[1], ...(lane !== undefined && { drop: { lane, position: 0 } }) },
        prototype: "stack-inserter", quality: "legendary", stack_size: 16 });
    const lane = { ingredient: n("transport-belt"), stack_size: 4, consumption_per_second: export_per_lane };
    const machine = (id: number): [string, number] => ["machine", id];
    const plates: [string, number] = ["chest", 1], out: [string, number] = ["chest", 2], belt: [string, number] = ["belt", 2];
    return ConfigSchema.parse({ format: 2, setpoint: { item: n("fast-transport-belt"), items_per_second: target, copies: 1 },
        machines: [maker(1, "iron-gear-wheel", 12), maker(2, "transport-belt", 1), maker(3, "transport-belt", 1),
            maker(4, "fast-transport-belt", 1), maker(5, "fast-transport-belt", 1)],
        belts: [{ id: 2, type: "turbo-transport-belt", strategy: "export", lanes: [lane, lane] }],
        chests: [{ id: 1, type: "infinity-chest", item_filter: [{ item_name: n("iron-plate"), request_count: 200 }] },
            { id: 2, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true }],
        inserters: [arm(1, plates, machine(1)), arm(2, plates, machine(2)), arm(3, plates, machine(3)), arm(4, machine(1), machine(2)),
            arm(5, machine(1), machine(3)), arm(6, machine(1), machine(4)), arm(7, machine(1), machine(5)), arm(8, machine(2), machine(4)),
            arm(9, machine(3), machine(5)), arm(10, machine(2), belt, 1), arm(11, machine(3), belt, 2), arm(12, machine(4), out), arm(13, machine(5), out)] });
}

const generate = (config: Config) => generateClockAlternatives(config, { logger: quiet });
const clocksOf = (generated: ClockAlternativesResult) => ({ selected: generated.selected_index, order: generated.order,
    clocks: generated.alternatives.map(it => [it.id, it.maker, it.verdict, it.result.clock_windows]) });

/** The region step as the page runs it: a task of its own, after the whole build's clocks */
function regionTaskOf(config: Config) {
    const plan = planClockAlternatives(config, { logger: quiet });
    const before = combineClockAlternativeRuns([plan.primary], clock => clock.ranking);
    const recommended = recommendedForRegions(before.alternatives[before.selected_index]);
    expect(layer.regionCutOf(config, plan.context.regions!)).not.toBeNull();
    const run = () => runRegionLayerTask(config, { regions: plan.context.regions!, recommended }, { logger: quiet });
    return { run, before, after: (region: ReturnType<typeof run>) => combineClockAlternativeRuns([plan.primary, region], clock => clock.ranking) };
}

afterEach(() => { vi.restoreAllMocks(); });

describe("a build whose one group alone is refused", () => {
    it("keeps the whole build's clocks and choice in one generation", () => {
        const generated = generate(twoGroups(2));
        expect(generated.alternatives.length).toBeGreaterThan(0);
        expect(JSON.stringify(generated.not_made)).not.toContain("No clock can hold");
        vi.spyOn(layer, "regionCutOf").mockReturnValue(null);
        expect(clocksOf(generated)).toEqual(clocksOf(generate(twoGroups(2))));
    });

    it("gives no clock and no refusal where the region step is a task of its own", () => {
        const { run, before, after } = regionTaskOf(twoGroups(2));
        const region = run();
        expect(region).toBeNull();
        expect(after(region)).toEqual(before);
    });

    it("is still refused as a whole where the whole build is not feasible", () => {
        const config = twoGroups(2, 40);
        let refusal: unknown;
        try { feasibility.assertFeasible(config); } catch (error) { refusal = error; }
        expect(refusal).toMatchObject({ name: "FeasibilityError" });
        expect(() => generate(config)).toThrow(FeasibilityError);
        expect(() => generate(config)).toThrow((refusal as Error).message);
    });
});

describe("an error of the region step", () => {
    /** The first check of the cut group alone fails with `error` */
    const failTheCut = (error: Error) => {
        const check = feasibility.assertFeasible;
        vi.spyOn(feasibility, "assertFeasible").mockImplementation(config => {
            if (config.machines.length < 5) throw error;
            check(config);
        });
    };

    it.each([
        new CodedError("Output shares cannot fit", reasonOf("output_share_limit")),
        new Error("Inserter 2 cannot keep up"),
    ])("gives no clock where the cut group has no plan: $message", error => {
        const { run } = regionTaskOf(twoGroups(1));
        failTheCut(error);
        expect(run()).toBeNull();
    });

    it.each([
        new SimulatorExecutionError("the simulator panicked"),
        new SecondaryPlanningInvariantError("a broken invariant"),
        new AssertionError("a broken assertion"),
        new TypeError("a fault of the code"),
    ])("ends the run where it is internal: $message", error => {
        const { run } = regionTaskOf(twoGroups(1));
        failTheCut(error);
        expect(run).toThrow(error);
        expect(() => generate(twoGroups(1))).toThrow(error);
    });

    it("ends the run where the cut group had a plan already", () => {
        const { run } = regionTaskOf(twoGroups(1));
        const define = definitions.alternativeDefinitions;
        // the first call lists the tasks of the plan, the second makes them
        let calls = 0;
        vi.spyOn(definitions, "alternativeDefinitions").mockImplementation((...args) => {
            if (++calls === 2) throw new Error("a fault after the plan");
            return define(...args);
        });
        expect(run).toThrow("a fault after the plan");
        expect(calls).toBe(2);
    });

    it("ends the run where the search does not take the cut group's first clock", () => {
        const { run } = regionTaskOf(twoGroups(1));
        const advance = planner.advance;
        vi.spyOn(planner, "advance").mockImplementation((state, event) =>
            !(state.request.nested && event.kind === "reply" && event.ticket.id === "primary") && advance(state, event));
        expect(run).toThrow("Unexpected synchronous ordinary reply");
        expect(() => generate(twoGroups(1))).toThrow("Unexpected synchronous ordinary reply");
    });
});
