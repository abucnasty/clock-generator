// A clock whose planning run moved nothing, made by a stub of the clock maker: the real clock of a build whose inserters are all
// set to always enabled (no window, no clock of its own: its routes and blueprint agree), with the planning run's output count
// changed to 0 on the calls a test targets. Such a clock is not listed: it goes into the clocks not made, with its reason.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../config/loader";
import type { Config } from "../config/schema";
import { config_paths } from "../config/config-paths";
import { test_config_paths } from "../../tests/configs/paths";
import { loadConfigFromFile } from "../config/loader";
import { checkProperties } from "../../tests/game/builds/record-properties";
import { generateClockAlternatives } from "./alternatives";
import { planClockAlternatives } from "./alternatives-plan";
import { type ClockAlternativeContext, type ClockAlternativeTask } from "./alternatives-types";
import type { MakerLogEvent } from "./maker-log";
import type { BlueprintGenerationResult, GenerateClockOptions } from "./plan/unclocked-run-types";
import type { NotMadeClock } from "./why-not-stable";

/** One call of the clock maker: what it was asked for, and the result it gave (after the stub's change) */
interface MakerCall {
    index: number;
    config: Config;
    fractional: boolean;
    /** The loop windows asked for (`GenerateClockOptions.loop_windows`) */
    loop_windows: GenerateClockOptions["loop_windows"];
    result: BlueprintGenerationResult;
}

const stub = vi.hoisted(() => ({
    calls: [] as MakerCall[],
    /** The change a test makes to a call's result; none leaves it as made */
    change: undefined as ((result: BlueprintGenerationResult, call: Omit<MakerCall, "result">) => BlueprintGenerationResult) | undefined,
}));

vi.mock("./generate-clock", async importOriginal => {
    const actual = await importOriginal<typeof import("./generate-clock")>();
    const original = actual.generateClockWithSwingBackoff as (config: Config, options: GenerateClockOptions, ...rest: unknown[]) => BlueprintGenerationResult;
    return {
        ...actual,
        generateClockWithSwingBackoff: (config: Config, options: GenerateClockOptions, ...rest: unknown[]) => {
            const call = { index: stub.calls.length, config, fractional: (options as { fractional_swings?: boolean }).fractional_swings === true,
                loop_windows: options.loop_windows };
            const made = original(config, options, ...rest);
            const result = stub.change?.(made, call) ?? made;
            stub.calls.push({ ...call, result });
            return result;
        },
    };
});

beforeEach(() => {
    stub.calls.length = 0;
    stub.change = undefined;
});

const quiet = { log() { }, warn() { }, error() { }, debug() { } };
const reason = (ticks: number) => `Its planning run moved no items in ${ticks} ticks. No enable window came from it.`;

/** The planning run's output count set to 0 */
const movedNothing = (result: BlueprintGenerationResult): BlueprintGenerationResult =>
    ({ ...result, stability_check: { ...result.stability_check, actual_output_items: 0 } });

/** The clock's controls taken out: no windows, no inserter clock outside the plan, and each entity that had one always on */
function emptied(result: BlueprintGenerationResult): BlueprintGenerationResult {
    const ids = [...Object.keys(result.clock_windows), ...Object.keys(result.unplanned_inserter_clocks ?? {})];
    return { ...result, clock_windows: {}, unplanned_inserter_clocks: {},
        always_on_reasons: { ...Object.fromEntries(ids.map(id => [id, { kind: "no-swing" as const }])), ...result.always_on_reasons } };
}

/** Held by the planning run and by the as-built run */
const holding = (result: BlueprintGenerationResult): BlueprintGenerationResult => ({ ...result, stability_check: { ...result.stability_check, holds: true,
    as_built: { ...result.stability_check.as_built!, holds: true } } });

/** What the check of this piece reads, stated without it, so that a setup holds at the base too */
function meetsThePredicate(result: BlueprintGenerationResult): boolean {
    const check = result.stability_check;
    return Object.keys(result.clock_windows).length === 0 && !Object.values(result.unplanned_inserter_clocks ?? {}).some(it => it.own_clock === true)
        && check.actual_output_items === 0 && check.expected_output_items > 0 && (check.as_built === undefined || check.as_built.actual_output_items > 0);
}

const lane = (name: string, infinite: boolean) => ({ ingredient: name ? { name, quality: "normal" } : null, stack_size: 4, ...(infinite ? { lane_end: { kind: "infinite" } } : {}) });
const ALWAYS = { overrides: { enable_control: { mode: "ALWAYS" } } };

/** The machine makes 1 gear per second with both inserters always enabled, matching the setpoint. */
const gears = () => parseConfig(JSON.stringify({
    setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
    machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, prototype: "assembling-machine-3", crafting_speed: 0.5, productivity: 0 }],
    belts: [
        { id: 1, type: "transport-belt", lanes: [lane("iron-plate", true), lane("iron-plate", true)] },
        { id: 2, type: "transport-belt", lanes: [lane("iron-gear-wheel", false), lane("iron-gear-wheel", false)] },
    ],
    inserters: [
        { id: 1, source: { type: "belt", id: 1, near_lane: 1 }, sink: { type: "machine", id: 1 }, stack_size: 16, ...ALWAYS },
        { id: 2, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 2 }, stack_size: 16, ...ALWAYS },
    ],
    chests: [],
}));

/** A generation with its clocks not made and its maker log */
function generated(config: Config) {
    const not_made: NotMadeClock[] = [];
    const log: MakerLogEvent[] = [];
    const result = generateClockAlternatives(config, { logger: quiet, onNotMade: clock => not_made.push(clock), makerLog: event => log.push(event) });
    return { result, not_made, log, refusals: log.filter(event => event.event === "not_made") };
}

/** A plan with the context, tasks and signature its tasks were given, and its clocks not made */
function planned(config: Config, logged: string[] = []) {
    const not_made: NotMadeClock[] = [];
    let given: { context: ClockAlternativeContext; tasks: ClockAlternativeTask[]; signature: string | null } | undefined;
    const logger = { ...quiet, log: (line: string) => { logged.push(line); } };
    const plan = planClockAlternatives(config, { logger, onNotMade: clock => not_made.push(clock) },
        (context, tasks, signature) => { given = { context, tasks, signature }; });
    return { plan, not_made, given: given! };
}

describe("a task whose planning run moved nothing", () => {
    it("is not listed: it is a clock not made, with its reason and its code", async () => {
        stub.change = (result, call) => call.fractional ? movedNothing(result) : result;
        const { result, not_made, refusals } = generated(await gears());
        // the setup: the task ran, and its clock is the case
        const target = stub.calls.find(it => it.fractional);
        expect(target).toBeDefined();
        expect(meetsThePredicate(target!.result)).toBe(true);
        const ticks = target!.result.simulation_duration.ticks;
        expect(not_made.find(it => it.id === "fractional")).toEqual({ id: "fractional", label: "Euclidean Swings", reason: reason(ticks), only_where_nothing_holds: true });
        expect(refusals.find(it => it.id === "fractional")).toEqual({ event: "not_made", id: "fractional",
            reason: { code: "planning_run_moved_nothing", window_cycle_ticks: ticks, expected_items: target!.result.stability_check.expected_output_items } });
        expect(result.alternatives.map(it => it.maker)).not.toContain("fractional");
    });

    it("with no controls and a planning run that moved items stays listed", async () => {
        const { result, not_made } = generated(await gears());
        const target = stub.calls.find(it => it.fractional);
        expect(Object.keys(target!.result.clock_windows)).toEqual([]);
        expect(target!.result.stability_check.actual_output_items).toBeGreaterThan(0);
        expect(result.alternatives.map(it => it.maker)).toContain("fractional");
        expect(not_made.map(it => it.id)).not.toContain("fractional");
    });
});

describe("a primary clock whose planning run moved nothing", () => {
    it("is not listed, and its tasks are planned as if no primary held, with no signature to merge into", async () => {
        stub.change = (result, call) => call.index === 0 ? holding(movedNothing(result)) : result;
        const { plan, not_made, given } = planned(await gears());
        // the setup: the first call made the primary, its clock is the case, and it holds
        expect(stub.calls.length).toBeGreaterThan(0);
        const primary = stub.calls[0].result;
        expect(meetsThePredicate(primary)).toBe(true);
        expect(primary.stability_check.as_built?.holds).toBe(true);
        expect(given).toBeDefined();
        expect(given.context.primary_stable).toBe(false);
        expect(given.context.fractional_is_primary).toBeUndefined();
        expect(given.signature).toBeNull();
        expect(plan.primary).toBeNull();
        expect(not_made).toEqual([{ id: "planned-belt-slack", label: "Takt Batches", reason: reason(primary.simulation_duration.ticks), only_where_nothing_holds: true }]);
    });

    it("that is kept by its as-built run moving nothing keeps that count after its output is settled by a long run", async () => {
        // no controls, no item moved by the planning run nor the as-built run: not the case; a long run settles the as-built count
        stub.change = (result, call) => call.index !== 0 ? result : { ...emptied(movedNothing(result)), stability_check: { ...result.stability_check,
            actual_output_items: 0, holds: false, as_built: { ...result.stability_check.as_built!, actual_output_items: 0, holds: false, first_check_failed: true } } };
        const config = await gears();
        const { result } = generated(config);
        // the setup: the check read an as-built count of 0, and the listing replaced it by a long-run mean above 0
        expect(stub.calls[0].result.stability_check.as_built?.actual_output_items).toBe(0);
        const listed = result.alternatives.find(it => it.maker === "planned-belt-slack");
        expect(listed).toBeDefined();
        expect(listed!.result.stability_check.as_built?.output_basis).toBe("long-run mean");
        expect(listed!.result.stability_check.as_built!.actual_output_items).toBeGreaterThan(0);
        expect(listed!.result.stability_check.checked_as_built_items).toBe(0);
        expect(checkProperties("stub", config, { alternatives: [listed!] }).problems.filter(it => it.property === "no-clock-from-empty-planning-run")).toEqual([]);
    });
});

describe("the fractional task beside a primary clock whose planning run moved nothing", () => {
    const military = async () => {
        const sample = await loadConfigFromFile(test_config_paths.MILITARY_SCIENCE_120_COAL_LANE_PER_COPY);
        return { ...sample, overrides: { ...sample.overrides, judged_start: "cold" as const } };
    };

    it("is left out where the primary's clock is the fractional task's, with the primary's controls taken out", async () => {
        stub.change = (result, call) => call.index === 0 ? holding(emptied(result)) : result;
        const { given } = planned(await military());
        expect(meetsThePredicate(stub.calls[0].result)).toBe(false);
        expect(given.context.fractional_is_primary).toBe(true);
        expect(given.tasks.map(it => it.id)).not.toContain("fractional");
    });

    it("is planned again where that primary is refused", async () => {
        stub.change = (result, call) => call.index === 0 ? holding(movedNothing(emptied(result))) : result;
        const { given } = planned(await military());
        expect(stub.calls[0].index).toBe(0);
        expect(meetsThePredicate(stub.calls[0].result)).toBe(true);
        expect(given.context.fractional_is_primary).toBeUndefined();
        expect(given.tasks.map(it => it.id)).toContain("fractional");
    });
});

describe("a chest drill fallback whose planning run moved nothing", () => {
    const stack = (source: object, sink: object, extra: object = {}) => ({ source, sink, prototype: "stack-inserter", quality: "legendary", stack_size: 16, ...extra });
    /** A big mining drill on iron ore into a car, and two furnaces fed from it by inserters on AUTO; the furnaces' output inserters always enabled */
    const drillIntoChest = () => parseConfig(JSON.stringify({
        setpoint: { item: { name: "iron-plate", quality: "normal" }, items_per_second: 80, copies: 1 },
        machines: [1, 2].map(id => ({ id, recipe: { name: "iron-plate", quality: 'normal' as const }, crafting_speed: 86.18, productivity: 50, prototype: "electric-furnace" })),
        drills: { configs: [{ id: 1, type: "big-mining-drill", mined_item_name: { name: "iron-ore", quality: "normal" }, speed_bonus: 17.5, productivity: 80000, target: { type: "chest", id: 1 } }] },
        inserters: [stack({ type: "chest", id: 1 }, { type: "machine", id: 1 }), stack({ type: "chest", id: 1 }, { type: "machine", id: 2 }),
            stack({ type: "machine", id: 1 }, { type: "belt", id: 1 }, ALWAYS), stack({ type: "machine", id: 2 }, { type: "belt", id: 1 }, ALWAYS)],
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }, { ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }] }],
        chests: [{ id: 1, type: "car" }],
    }));
    /** The fallback a call was made for, told by the drill's settings in its config (chestDrillFallbackConfig) */
    const fallbackOf = (config: Config) => {
        const overrides = config.drills?.configs[0].overrides;
        return overrides?.enable_control?.mode === "ALWAYS" ? "always enabled" : overrides?.extra_window_ticks === 1 ? "one tick longer" : "fewest windows";
    };
    const failing = (result: BlueprintGenerationResult): BlueprintGenerationResult => ({ ...result, stability_check: { ...result.stability_check, holds: false,
        ...(result.stability_check.as_built !== undefined && { as_built: { ...result.stability_check.as_built, holds: false } }) } });

    it("is refused, and the clock a tick longer before it stays", async () => {
        stub.change = (result, call) => fallbackOf(call.config) === "always enabled" ? emptied(movedNothing(result)) : failing(result);
        const logged: string[] = [];
        const { plan, not_made } = planned(await drillIntoChest(), logged);
        // the setup: the drill has windows on the fewest, both fallbacks ran, the always-enabled one last, and its clock is the case
        expect(stub.calls.map(it => fallbackOf(it.config))).toEqual(["fewest windows", "one tick longer", "always enabled"]);
        expect(stub.calls[0].result.chest_drills?.some(drill => drill.planned && drill.enabled_ticks !== null)).toBe(true);
        expect(meetsThePredicate(stub.calls[2].result)).toBe(true);
        expect(plan.primary).not.toBeNull();
        expect(Object.keys(plan.primary!.alternatives[0].result.clock_windows)).toContain("drill:1");
        // the clock listed is the one a tick longer, not the first
        expect(plan.primary!.alternatives[0].result.clock_windows).toEqual(stub.calls[1].result.clock_windows);
        expect(plan.primary!.alternatives[0].result.clock_windows).not.toEqual(stub.calls[0].result.clock_windows);
        expect(not_made).toEqual([]);
        expect(logged).toContain(`Clock "Takt Batches" with its drill enable windows always enabled could not be generated: ${reason(stub.calls[2].result.simulation_duration.ticks)}`);
    });
});

describe("a loop remake whose planning run moved nothing", () => {
    it("is refused, and the clock made before it stays", async () => {
        const failing = (result: BlueprintGenerationResult): BlueprintGenerationResult => ({ ...result, stability_check: { ...result.stability_check, holds: false,
            ...(result.stability_check.as_built !== undefined && { as_built: { ...result.stability_check.as_built, holds: false } }) } });
        stub.change = (result, call) => call.loop_windows !== undefined ? emptied(movedNothing(result)) : failing(result);
        const logged: string[] = [];
        const { plan, not_made } = planned(await loadConfigFromFile(config_paths.IRON_BACTERIA_380_CULTIVATION), logged);
        // the setup: the first clock has loop windows, both remakes (loop's own inserters, then all loop inserters always enabled) ran, and their clocks are the case
        expect(stub.calls[0].result.loop_windows).toBeDefined();
        expect(stub.calls.map(it => it.loop_windows)).toEqual([undefined, "out-of-loop", false]);
        expect(meetsThePredicate(stub.calls[1].result)).toBe(true);
        expect(meetsThePredicate(stub.calls[2].result)).toBe(true);
        expect(plan.primary).not.toBeNull();
        expect(Object.keys(plan.primary!.alternatives[0].result.clock_windows).length).toBeGreaterThan(0);
        expect(plan.primary!.alternatives[0].result.clock_windows).toEqual(stub.calls[0].result.clock_windows);
        expect(not_made).toEqual([]);
        expect(logged).toContain(`Clock "Takt Batches" with the loop's own inserters always enabled could not be generated: ${reason(stub.calls[1].result.simulation_duration.ticks)}`);
        expect(logged).toContain(`Clock "Takt Batches" with the inserters out of its loop always enabled could not be generated: ${reason(stub.calls[2].result.simulation_duration.ticks)}`);
    });
});
