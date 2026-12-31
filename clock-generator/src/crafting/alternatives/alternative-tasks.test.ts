import { planningPeriodOf } from "../../config/planning-period";
import {afterEach, beforeAll, describe, expect, it, vi} from "vitest";
import {ChestType} from "../../common/entity-types";
import {config_paths} from "../../config/config-paths";
import { test_config_paths } from "../../../tests/configs/paths";
import {loadConfigFromFile, parseConfig} from "../../config/loader";
import {withUnstatedLaneEnds} from "../../entities/traits/lane-ends";
import { type Config } from "../../config/schema";
import { EnableControlMode } from "../../common/enable-control-types";
import {Duration} from "../../data-types";
import { generateClockAlternatives } from "./alternatives";
import { withoutBackwardScheduling } from "../../../tests/crafting/backward-scheduling-test-helpers";
import { planClockAlternatives, runClockAlternativeTask, runClockAlternativeTaskWithParts } from "./alternatives-plan";
import { runTaktWitnessTask } from "./alternatives-tasks";
import * as timeStudy from "../candidates/time-study-windows";
import { combineClockAlternativeRuns, wakeLessFallbacksToRun } from "../search";
import {TAKT_WITNESS_MAKER, taktWitnessTaskOf} from "./takt-witness-task";
import {quiet} from "../generate-blueprint-test-helpers";
import * as generation from "../generate/generate-clock";
import type {NotMadeClock} from "../explain/why-not-stable";
import {canRoundRobinPollingShorten, hasInsertersOutsideRoundRobinPlan} from "../candidates/round-robin-polling";
import { isWakeLessSwingsCandidate } from "./alternatives-definitions";
import { isWakeLessLongRunPeriod } from "../trial/trial-long-run";
import {outputSwingRanking, withInternalTerminalSwingCount, type OutputSwingPass} from "../generate/output-swing-pass";
import {withoutOutsideSupply} from "../../config/outside-supply";
import {createEntityRegistryFromConfig} from "../sequence/config-registry";
import {OutputCyclePlan, usesMachineOutputShares} from "../sequence/cycle/output-cycle";
import {EntityTransferCountMap} from "../sequence/cycle/swing-counts";
import {TargetProductionRate} from "../generate/target-production-rate";
import {ignoredLcmItemsOf} from "../plan/allocation";
import {fraction} from "../../data-types/fraction";
import * as setpointRate from "../../config/setpoint-rate";
import {AssertionError} from "../../common/assert";
import {gearSetpoint} from "../../../tests/configs/fractional-setpoint";
import { withCopies } from "../../../tests/configs/small-builds";

const options = {logger: quiet, factorio_states: false, fuel_consumption_view: false};

/** The config with the search for fewer wake-ups forced on or off */
const withSearch = (config: Config, search_for_fewer_wake_ups: boolean): Config =>
    ({...config, overrides: {...config.overrides, search_for_fewer_wake_ups}});
/** The plan's tasks for one output swing count each */
const swingTasks = (plan: ReturnType<typeof planClockAlternatives>) => plan.tasks.filter(task => /^swings-\d+$/.test(task.id));

// every spy and environment stub is put back after its test, also where the test fails
afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

describe("belt supply alternative tasks", () => {
    // clocks are made for the supply the config names: no task is the same build with the other supply
    const otherSupply = (plan: ReturnType<typeof planClockAlternatives>) =>
        plan.tasks.filter(task => task.id === "planned" || task.id === "planned-moving-belt");

    const beltFed = async () => {
        const sample = await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK);
        return { ...sample, belts: sample.belts.map(belt => ({ ...belt, lanes: belt.lanes.map(({ lane_end: _end, ...lane }) => lane) })) as typeof sample.belts };
    };

    it("offers no clock for another supply to a config whose belts move, with or without belt windows", async () => {
        const config = await beltFed();
        expect(config.inserters.some(inserter => inserter.source.type === "belt")).toBe(true);
        expect(otherSupply(planClockAlternatives(config, options))).toEqual([]);
        const always_enabled = {...config, inserters: config.inserters.map(inserter => inserter.source.type === "belt"
            ? {...inserter, overrides: {...inserter.overrides, enable_control: {mode: EnableControlMode.ALWAYS}}}
            : inserter)};
        expect(otherSupply(planClockAlternatives(always_enabled, options))).toEqual([]);
    });

    it("offers no clock for another supply where the only belt pickup supplies fuel", async () => {
        const config = await loadConfigFromFile(test_config_paths.BIOCHAMBER_FUEL);
        config.chests = [{type: ChestType.INFINITY_CHEST, id: 1,
            item_filter: [{item_name: { name: "yumako-mash", quality: "normal" }, request_count: 32}]}];
        config.inserters[0].source = {type: "chest", id: 1};
        const plan = planClockAlternatives(config, options);
        expect(plan.primary?.alternatives[0].result.unplanned_inserter_clocks?.["inserter:3"]?.kind).toBe("fuel");
        expect(otherSupply(plan)).toEqual([]);
    });

    it("offers no clock for another supply to a config whose belts are backed up, not even as a fallback", async () => {
        const config = await beltFed();
        const plan = planClockAlternatives(withSearch(withUnstatedLaneEnds(config, "dead_end"), true), options);
        expect(otherSupply(plan)).toEqual([]);
        expect(plan.tasks.filter(task => task.only_when_needed && task.fallback === true).map(task => task.id)).not.toContain("planned-moving-belt");
    });

    it("has the same tasks whichever supply a config without a belt pickup names", async () => {
        const config = await loadConfigFromFile(config_paths.PROCESSING_UNIT_15_CHEST_FED);
        const ids = (backed: boolean) => planClockAlternatives(withUnstatedLaneEnds(config, backed ? "dead_end" : "infinite"), options)
            .tasks.map(task => task.id);
        expect(ids(true)).toEqual(ids(false));
    });
});

describe("Round-Robin Polling with metered takers", () => {
    it("is a fallback task: it waits until no clock made before it is stable", async () => {
        const plan = planClockAlternatives(await loadConfigFromFile(config_paths.STONE_BRICK_120_DRILL_DIRECT_INSERT), options);
        expect(plan.tasks.find(task => task.id === "metered-takers"))
            .toEqual({id: "metered-takers", label: "Round-Robin Polling, metered takers", only_when_needed: true, fallback: true});
    });
});

describe("output swing counts above the planned one", () => {
    const swingIds = (plan: ReturnType<typeof planClockAlternatives>) => swingTasks(plan).map(task => task.id);

    // a cycle takes its output swings from a machine that holds the planned count when they start: the count three
    // above it held on no sample or fixture but as a multiple of the planned count (6 at 3)
    it("are tried up to two above it, and three above only where that is a multiple of it, 3 and 5 never", async () => {
        const base = await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK);
        const gearWithHands = (input: number, output: number): Config => {
            const copy = structuredClone(base);
            copy.inserters[0].stack_size = input;
            copy.inserters[1].stack_size = output;
            copy.setpoint.items_per_second = 1;
            return copy;
        };
        const planned2 = planClockAlternatives(gearWithHands(16, 4), options);
        expect(planned2.context.planned_swings).toBe(2);
        expect(swingIds(planned2)).toEqual(["swings-4", "swings-1"]);
        const planned3 = planClockAlternatives(gearWithHands(12, 4), options);
        expect(planned3.context.planned_swings).toBe(3);
        expect(swingIds(planned3)).toEqual(["swings-4", "swings-6", "swings-2", "swings-1"]);
        // a planned count of 1 is not counted as having multiples: 4 at 1 held nowhere
        const planned1 = planClockAlternatives(gearWithHands(16, 8), options);
        expect(planned1.context.planned_swings).toBe(1);
        expect(swingIds(planned1)).toEqual(["swings-2"]);
    }, 120_000);

    // machines of speeds 5/4 and 3/4 make 1 swing each on count 1, and 3 and 1 on count 2: what is true of the planned
    // count is not true of the other
    it("are named by their own swings, not by those of the planned count", () => {
        const config: Config = {...weightedShares(), setpoint: {...weightedShares().setpoint, items_per_second: 1}};
        const plan = planClockAlternatives(config, options);
        expect(plan.context.planned_swings).toBe(1);
        expect(swingTasks(plan).map(task => task.label)).toEqual(["Takt Batches, swing count 2"]);
        const made = runClockAlternativeTask(config, plan.context, "swings-2", options)!;
        expect(made.alternatives.map(clock => clock.label)).toEqual([expect.stringMatching(/, swing count 2$/)]);
    }, 120_000);
});

describe("the fractional swings task", () => {
    const ids = (plan: ReturnType<typeof planClockAlternatives>) => plan.tasks.map(task => task.id);

    // every inserter's hands a cycle come out whole at the primary's own count, which it held on its first plan
    // on logistic science it is left out as well, where the primary keeps the belt pickup slack inside its windows
    // and the run of fractional swings, which adds the slack, makes the same windows with it: a clock the primary beats
    it("is left out where it would make the primary clock again, which made anyway it does", async () => {
        const config = await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK);
        let signature = "";
        const plan = planClockAlternatives(config, options, (_context, _tasks, primary) => { signature = primary ?? ""; });
        expect(plan.context.fractional_is_primary).toBe(true);
        expect(ids(plan)).not.toContain("fractional");
        const made = runClockAlternativeTask(config, { ...plan.context, fractional_is_primary: undefined }, "fractional", options, [signature]);
        // merged into the primary's run: it lists nothing, says its own check holds, and still carries the clocks it made as parts
        // of the per-branch clock
        expect({ ...made, parts: undefined }).toEqual({ signature, alternatives: [], merged_away: { holds: true }, parts: undefined });
    });

    it("is made where a swing of the first plan is fractional", async () => {
        const plan = planClockAlternatives(await loadConfigFromFile(config_paths.PROCESSING_UNIT_15_CHEST_FED), options);
        expect(plan.context.fractional_is_primary).toBeUndefined();
        expect(ids(plan)).toContain("fractional");
    });
});

describe("the primary window cycle limit for observed windows", () => {
    const makers = [
        { id: "derived", label: "Time-Study Windows" },
        { id: "uneven-output", label: "Moved Output Swing" },
    ];
    const observed = (entry: { id: string }) => makers.some(maker => maker.id === entry.id);

    function planAtPeriod(config: Config, ticks: number) {
        const original = generation.generateClockWithSwingBackoff;
        const duration = Duration.ofTicks(ticks);
        let planning = true;
        // Give the task planner the exact boundary period. Assess the clock on the repeat it was built for.
        vi.spyOn(generation, "generateClockWithSwingBackoff").mockImplementationOnce((...args) => {
            const clock = original(...args);
            return { ...clock, get simulation_duration() { return planning ? duration : clock.simulation_duration; } };
        });
        const not_made: NotMadeClock[] = [];
        const plan = planClockAlternatives(config, { ...options, onNotMade: entry => not_made.push(entry) },
            () => { planning = false; });
        expect(plan.context.window_cycle_ticks).toBe(ticks);
        return { tasks: plan.tasks, notMade: not_made.filter(observed) };
    }

    it.each([
        [2_399, false],
        [2_400, false],
        [2_400, true],
    ])("offers both searches at %i ticks with forced search %s", async (ticks, force_search) => {
        const config = withSearch(await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK), force_search);
        const { tasks, notMade } = planAtPeriod(config, ticks);
        expect(tasks.filter(observed)).toEqual(makers.map(maker => ({ ...maker, only_when_needed: !force_search })));
        expect(notMade).toEqual([]);
    });

    it.each([false, true])("reports both absent tasks over the limit with forced search %s", async force_search => {
        const config = withSearch(await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK), force_search);
        const { tasks, notMade } = planAtPeriod(config, 2_401);
        expect(tasks.filter(observed)).toEqual([]);
        expect(notMade).toEqual(makers.map(maker => ({
            ...maker, reason: expect.stringMatching(/primary.+2,401.+period.+2,400.+limit/i),
        })));
    });

    it("keeps a fluid setpoint on the fluid-only path", async () => {
        const config = await parseConfig(JSON.stringify({
            setpoint: { item: { name: "water", quality: "normal" }, items_per_second: 10, copies: 1 },
            machines: [{ id: 1, recipe: { name: "ice-melting", quality: 'normal' as const }, prototype: "chemical-plant", crafting_speed: 1, productivity: 0 }],
            inserters: [{ id: 1, prototype: "bulk-inserter", quality: "normal", stack_size: 1,
                source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, filters: [{ name: "ice", quality: "normal" }] }],
            chests: [{ id: 1, type: "infinity-chest", item_filter: [{ item_name: { name: "ice", quality: "normal" }, request_count: 50 }] }],
            belts: [],
        }));
        const { tasks, notMade } = planAtPeriod(config, 2_401);
        expect(tasks).toEqual([]);
        expect(notMade).toEqual([]);
    });

    it("does not report observed-window refusals for a destroyed-item setpoint", async () => {
        const config = await loadConfigFromFile(config_paths.IRON_ORE_VOIDER_400_EXACT_SPEED);
        expect(config.setpoint.counts).toBe("destroyed");
        const { tasks, notMade } = planAtPeriod(config, 2_401);
        expect(tasks.filter(observed)).toEqual([]);
        expect(notMade).toEqual([]);
    });
});

describe("merging observed clocks after the hand room comparison", () => {
    const task = "derived";
    const search_options = { ...options, confirmation_cut: false as const };
    let base_config: Config;
    let base_context: ReturnType<typeof planClockAlternatives>["context"];
    let base_wide_result: NonNullable<ReturnType<typeof runClockAlternativeTask>>["alternatives"][number]["result"];

    beforeAll(async () => {
        base_config = withSearch(await loadConfigFromFile(config_paths.PROCESSING_UNIT_15_CHEST_FED), true);
        base_context = planClockAlternatives(base_config, search_options).context;
        base_wide_result = runClockAlternativeTask(base_config, base_context, task,
            { ...search_options, time_study_hand_room_outside: true })!.alternatives[0].result;
    });

    async function observedPair(cost_change: number) {
        const config = base_config;
        const context = base_context;
        const wide_result = base_wide_result;
        const as_built = wide_result.stability_check.as_built!;
        const tight_result = {
            ...wide_result,
            derived_clock_windows: { ...wide_result.derived_clock_windows!, hand_room_inside: true as const },
            stability_check: { ...wide_result.stability_check, as_built: {
                ...as_built, wake_ups: { ...as_built.wake_ups!,
                    wake_ups_per_minute: as_built.wake_ups!.wake_ups_per_minute + cost_change },
            } },
        };
        const make = timeStudy.timeStudyWindowsClock;
        const spy = vi.spyOn(timeStudy, "timeStudyWindowsClock").mockImplementation((given, opts, mode) =>
            mode !== "always" ? make(given, opts, mode) : opts?.time_study_hand_room_outside ? wide_result : tight_result);
        const run = (assessed_signatures: string[] = []) =>
            runClockAlternativeTaskWithParts(config, context, task, search_options, assessed_signatures).run!;
        const wide = () => runClockAlternativeTask(config, context, task,
            { ...search_options, time_study_hand_room_outside: true })!;
        return { config, run, wide, spy };
    }

    it("merges the wider clock it keeps when it costs fewer wake-ups and was assessed already", async () => {
        const { run, wide } = await observedPair(1);
        const baseline = wide();
        expect(run().signature).toBe(baseline.signature);
        expect(run([baseline.signature])).toEqual({
            signature: baseline.signature, alternatives: [], merged_away: { holds: baseline.alternatives[0].assessment.holds },
        });
    });

    it("uses the wider clock's parts when it was assessed already and the tighter clock improves on it", async () => {
        const { run, wide } = await observedPair(-1);
        const baseline = wide();
        const unmerged = run();
        expect(unmerged.signature).not.toBe(baseline.signature);
        const worker = run([baseline.signature]);
        expect(worker.signature).toBe(unmerged.signature);
        expect(worker.wider_composition).toEqual({
            signature: baseline.signature, parts: baseline.parts,
            alternatives: baseline.alternatives.map(({ id, strategy, ranking }) => ({ id, strategy, ranking })),
        });
    });

    it("lists a better wider clock even when the tighter clock was assessed already", async () => {
        const { config, run, wide, spy } = await observedPair(1);
        const baseline = wide();
        const make = spy.getMockImplementation()!;
        // Read the tighter signature before enabling the comparison against the wider clock.
        spy.mockImplementation((given, opts, mode) => {
            if (mode === "always" && opts?.time_study_hand_room_outside) throw new Error("no wider clock");
            return make(given, opts, mode);
        });
        const tight = run();
        spy.mockImplementation(make);
        expect(tight.signature).not.toBe(baseline.signature);
        const worker = run([tight.signature]);
        expect(worker.signature).toBe(baseline.signature);
        expect(worker.merged_away).toBeUndefined();
        const node = generateClockAlternatives(config, search_options).alternatives.find(clock => clock.maker === task);
        expect(node).toBeDefined();
        expect(worker.alternatives[0]).toMatchObject({
            id: node!.id, verdict: node!.verdict, ranking: node!.ranking,
            result: { clock_windows: node!.result.clock_windows, derived_clock_windows: node!.result.derived_clock_windows },
        });
    });
});

describe("the final timed-output task", () => {
    it("is absent from the plan and considers every shipped listing, including a later listing from the same run", async () => {
        const config = await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK);
        const plan = planClockAlternatives(config, options);
        expect(plan.tasks.map(task => task.id)).not.toContain(TAKT_WITNESS_MAKER);
        const stable = plan.primary!.alternatives[0];
        const unstable = { ...stable, id: stable.id + "_short", assessment: { ...stable.assessment, holds: false } };
        const primary = { signature: "first", alternatives: [unstable] };
        const settled = combineClockAlternativeRuns([{ ...primary, also: [{ signature: "second", alternatives: [stable] }] }], clock => clock.ranking);
        expect(taktWitnessTaskOf(config, [unstable])?.id).toBe(TAKT_WITNESS_MAKER);
        expect(taktWitnessTaskOf(config, settled.alternatives)).toBeNull();
        expect(taktWitnessTaskOf(config, [unstable], { is_fluid_setpoint: true })).toBeNull();
        expect(taktWitnessTaskOf(config, [unstable], { shared_windows: true })).toBeNull();
        expect(taktWitnessTaskOf({ ...config, overrides: { derive_clock_windows: true } }, [unstable])).toBeNull();
        expect(runTaktWitnessTask({ ...config, overrides: { terminal_swing_count: 1 } }, options)).toBeNull();
    });
});

describe("swing counts whose counter is too long for the long run to count wake-ups", () => {
    // the counts of STONE_BRICK_HALF_DRILL_BELT whose window cycle is 36,000 ticks or more (record at 946ac12a: odd 39 to 99 at
    // 960 ticks a swing, and 2 mod 4 from 78 to 98 at 480): the long run of one window cycle counts no wake-ups for them
    const stone_wake_less = [...Array.from({length: 31}, (_, at) => 39 + 2 * at), 78, 82, 86, 90, 94, 98];
    const stone = async () => withoutOutsideSupply(await loadConfigFromFile(config_paths.STONE_BRICK_HALF_DRILL_BELT));
    const recycler = async () => withoutOutsideSupply(await loadConfigFromFile(config_paths.ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED));

    describe("the long run of a window cycle", () => {
        it("counts no wake-ups from a window cycle of the standard check or longer, without orbit judging", () => {
            expect(isWakeLessLongRunPeriod(35_520)).toBe(false);
            expect(isWakeLessLongRunPeriod(36_000)).toBe(true);
            expect(isWakeLessLongRunPeriod(95_040)).toBe(true);
            expect(isWakeLessLongRunPeriod(57_600 / 13, {numerator: 57_600, denominator: 13})).toBe(false);
            expect(isWakeLessLongRunPeriod(72_001 / 2, {numerator: 72_001, denominator: 2})).toBe(true);
        });

        it("counts no wake-ups only past the longest long run, with orbit judging", () => {
            vi.stubEnv("CLOCK_ORBIT_JUDGING", "1");
            expect(isWakeLessLongRunPeriod(36_000)).toBe(false);
            expect(isWakeLessLongRunPeriod(95_040)).toBe(false);
            expect(isWakeLessLongRunPeriod(108_000)).toBe(false);
            // not a subtick window cycle (no p/q with q up to 1000): its whole ticks, 108,000, are within the longest long run
            expect(isWakeLessLongRunPeriod(108_000 + 1 / 1009)).toBe(false);
            // a subtick window cycle of 216,001 / 2 ticks: its counter repeats on 216,001 ticks, past the longest long run
            expect(isWakeLessLongRunPeriod(108_000.5)).toBe(true);
            expect(isWakeLessLongRunPeriod(108_001)).toBe(true);
            expect(isWakeLessLongRunPeriod(120_000)).toBe(true);
            expect(isWakeLessLongRunPeriod(72_001 / 2, {numerator: 72_001, denominator: 2})).toBe(false);
            expect(isWakeLessLongRunPeriod(107_999 / 3, {numerator: 107_999, denominator: 3})).toBe(false);
            expect(isWakeLessLongRunPeriod(108_001 / 3, {numerator: 108_001, denominator: 3})).toBe(true);
        });
    });

    describe("a swing count left until no stable clock with counted wake-ups is on offer", () => {
        it("is a swing count whose counter the long run cannot count, and no other", async () => {
            const config = await stone();
            for (const count of stone_wake_less) expect(isWakeLessSwingsCandidate(config, count), `swings-${count}`).toBe(true);
            // 35,520 ticks, 24,000 ticks, 36,480 / 4 ticks
            for (const count of [37, 100, 76]) expect(isWakeLessSwingsCandidate(config, count), `swings-${count}`).toBe(false);
        });

        it("is never a count the config forces", async () => {
            const config = await stone();
            expect(isWakeLessSwingsCandidate(config, 99)).toBe(true);
            expect(isWakeLessSwingsCandidate({...config, overrides: {...config.overrides, terminal_swing_count: 99}}, 99)).toBe(false);
        });

        it("counts only past the longest long run with orbit judging", async () => {
            const config = await stone();
            vi.stubEnv("CLOCK_ORBIT_JUDGING", "1");
            // 95,040 ticks: within the longest long run; 113 swings, 108,480 ticks: past it
            expect(isWakeLessSwingsCandidate(config, 99)).toBe(false);
            expect(isWakeLessSwingsCandidate(config, 113)).toBe(true);
        });

        it("is decided on the config's own count, where a primitive primary plans the others on an internal count", async () => {
            const config = await recycler();
            expect(config.output_lines).toBeUndefined();
            // 48,400 and 72,600 ticks; the by-product inserter keeps Round-Robin Polling from shortening them
            expect(isWakeLessSwingsCandidate(config, 2)).toBe(true);
            expect(isWakeLessSwingsCandidate(config, 3)).toBe(true);
            expect(canRoundRobinPollingShorten(...shortening(config, 2))).toBe(false);
            expect(hasInsertersOutsideRoundRobinPlan(config, createEntityRegistryFromConfig(config))).toBe(true);
            // an internal count without output lines reads as the user's own: the reason the config's own is passed
            expect(isWakeLessSwingsCandidate(withInternalTerminalSwingCount(config, 1), 2)).toBe(false);
        });

        it("is not a count Round-Robin Polling can make on a shorter whole window cycle", async () => {
            const config = withoutOutsideSupply(await loadConfigFromFile(config_paths.PRODUCTIVITY_MODULE_80_CHEST_CHAIN));
            // 52,272 and 104,544 ticks in the record, but one cycle makes every hand whole for Round-Robin Polling
            expect(isWakeLessLongRunPeriod(shortening(config, 2)[2].total_duration_ticks.toDecimal() * shortening(config, 2)[3])).toBe(true);
            expect(hasInsertersOutsideRoundRobinPlan(config, createEntityRegistryFromConfig(config))).toBe(false);
            expect(canRoundRobinPollingShorten(...shortening(config, 2))).toBe(true);
            expect(isWakeLessSwingsCandidate(config, 2)).toBe(false);
            expect(isWakeLessSwingsCandidate(config, 4)).toBe(false);
        });

        it("is decided where Round-Robin Polling refuses a drill that drops onto a belt", async () => {
            const config = await stone();
            expect(hasInsertersOutsideRoundRobinPlan(config, createEntityRegistryFromConfig(config))).toBe(false);
            expect(canRoundRobinPollingShorten(...shortening(config, 99))).toBe(false);
        });

        it("is not a count planned on output shares weighted by machine", () => {
            const config = weightedShares();
            // 20 swings: 67,200 ticks
            const [, registry, cycle, effective_lcm] = shortening(config, 20);
            expect(usesMachineOutputShares(cycle)).toBe(true);
            expect(isWakeLessLongRunPeriod(cycle.total_duration_ticks.toDecimal() * effective_lcm)).toBe(true);
            expect(registry.getAll().length).toBeGreaterThan(0);
            expect(isWakeLessSwingsCandidate(config, 20)).toBe(false);
        });

        it("is not a count whose arithmetic fails: the alternative is made and refused as before", async () => {
            const config = await stone();
            expect(isWakeLessSwingsCandidate(config, 99)).toBe(true);
            vi.spyOn(setpointRate, "composedPeriod").mockImplementation(() => {
                throw new AssertionError("The length of the period at 1 items/s exceeds exact precision.");
            });
            expect(isWakeLessSwingsCandidate(config, 99)).toBe(false);
        });

        it("waits as a fallback of its own in the tasks", async () => {
            const plan = planClockAlternatives(await stone(), options);
            const swings = swingTasks(plan);
            expect(swings.filter(task => task.wake_less_fallback === true).map(task => Number(task.id.slice(7))).sort((a, b) => a - b))
                .toEqual([...stone_wake_less].sort((a, b) => a - b));
            expect(swings.find(task => task.id === "swings-99")).toMatchObject({only_when_needed: true, fallback: true, wake_less_fallback: true});
            const initial = swings.find(task => task.id === "swings-24");
            expect(initial).toMatchObject({only_when_needed: false});
            expect(initial?.deferred_lower_swings).toBeUndefined();
            const deferred = swings.find(task => task.id === "swings-100");
            expect(deferred).toMatchObject({only_when_needed: true, deferred_lower_swings: true});
            expect(deferred?.fallback).toBeUndefined();
            expect(deferred?.wake_less_fallback).toBeUndefined();
        });

        it("waits as a fallback of its own on a build whose primary plans the other counts on an internal count", async () => {
            const config = withCopies(await recycler(), 1);
            const swings = swingTasks(planClockAlternatives(config, options));
            // 48,400 ticks
            expect(swings.filter(task => task.wake_less_fallback === true).map(task => task.id).sort()).toEqual(["swings-2"]);
            expect(swings.find(task => task.id === "swings-2")).toMatchObject({only_when_needed: true, fallback: true, wake_less_fallback: true});
        });
    });

    describe("the stage they run in", () => {
        const clock = (id: string, fields: {verdict?: string; wake_ups?: number | null; judged_output_wait?: number}) => ({
            id, label: id, verdict: fields.verdict ?? "stable", judged_output_wait: fields.judged_output_wait,
            ranking: {meets_target_rate: (fields.verdict ?? "stable") !== "unstable", rate_off_target: 0, holds_expected_output: true,
                wake_ups_per_minute: fields.wake_ups === undefined ? 1 : fields.wake_ups, window_count: 1},
        });
        const run = (...clocks: ReturnType<typeof clock>[]) => ({signature: clocks[0].id, alternatives: clocks});
        const rank = (it: ReturnType<typeof clock>) => it.ranking;
        const waiting = ["swings-99", "swings-97"];

        it("is skipped when a stable clock with counted wake-ups is on offer", () => {
            expect(wakeLessFallbacksToRun([run(clock("primary", {wake_ups: null})), run(clock("swings-100", {wake_ups: 3.9}))], rank, waiting))
                .toEqual([]);
        });

        it("runs where every clock so far is unstable", () => {
            expect(wakeLessFallbacksToRun([run(clock("primary", {verdict: "unstable"})), null], rank, waiting)).toEqual(waiting);
        });

        it("runs where the only stable clock counts no wake-ups", () => {
            expect(wakeLessFallbacksToRun([run(clock("primary", {wake_ups: null})), run(clock("even-hands", {verdict: "unstable"}))], rank, waiting))
                .toEqual(waiting);
        });

        it("runs in an output swing pass where no clock with counted wake-ups qualifies at its wait", () => {
            const pass = {limit: {through_count: 4, wait: 600, swing_ticks: 1200, placement: "after"}, wait: 600} as unknown as OutputSwingPass;
            const runs = [run(clock("primary", {wake_ups: 2, judged_output_wait: 900})), run(clock("swings-3", {wake_ups: null, judged_output_wait: 300}))];
            expect(wakeLessFallbacksToRun(runs, it => outputSwingRanking(it, pass), waiting)).toEqual(waiting);
            expect(wakeLessFallbacksToRun(runs, it => outputSwingRanking(it, {...pass, wait: 900}), waiting)).toEqual([]);
        });
    });

    it("are not made on the stone brick build, where the strategies before Backward Scheduling select the same clock", async () => {
        const config = await stone();
        withoutBackwardScheduling();
        const made: number[] = [];
        const generate = generation.generateClockForConfig;
        vi.spyOn(generation, "generateClockForConfig").mockImplementation((given, opts) => {
            if (opts?.takt_window_room !== undefined && given.overrides?.terminal_swing_count !== undefined) made.push(given.overrides.terminal_swing_count);
            return generate(given, opts);
        });
        const not_made: NotMadeClock[] = [];
        const generated = generateClockAlternatives(config, {...options, onNotMade: clock => not_made.push(clock)});
        const ids = generated.alternatives.map(it => it.id);
        const pruned = stone_wake_less.map(count => `takt_batches_observed_swings_${count}`);
        expect(made.filter(count => stone_wake_less.includes(count))).toEqual([]);
        expect(made).toContain(24);
        expect(ids.filter(id => pruned.includes(id))).toEqual([]);
        expect(ids).toEqual(expect.arrayContaining(["takt_batches_observed", "takt_batches_observed_swings_24"]));
        expect([...generated.not_made, ...not_made].filter(it => pruned.includes(it.id) || stone_wake_less.some(count => it.id === `swings-${count}`)))
            .toEqual([]);
        expect(generated.skipped_searches.filter(label => / \d+ output swings? each output cycle$/.test(label))).toEqual([]);
        const selected = generated.alternatives[generated.selected_index];
        expect({id: selected.id, verdict: selected.verdict}).toEqual({id: "coordinated_sources", verdict: "stable"});
    }, 600_000);
});

/** A config's cycle at a swing count, as the shortening guard is given it: the config, its entities, the cycle and its lcm */
function shortening(config: Config, count: number) {
    const candidate = withInternalTerminalSwingCount(config, count);
    const registry = createEntityRegistryFromConfig(candidate);
    const target = TargetProductionRate.fromConfig(candidate.setpoint);
    const cycle = OutputCyclePlan.create(target, registry, candidate, fraction(count), candidate.overrides);
    const ignored = ignoredLcmItemsOf(cycle);
    const effective_lcm = planningPeriodOf(candidate)
        ?? EntityTransferCountMap.lcm(cycle.entity_transfer_map, ignored.length > 0 ? ignored : undefined, target.exact_setpoint);
    return [candidate, registry, cycle, effective_lcm] as const;
}

/** Two gear machines of two speeds, each with its own output inserter: the output shares are weighted by machine */
function weightedShares(): Config {
    const config = gearSetpoint({numerator: 1, denominator: 7}, 4);
    const [input, output] = config.inserters;
    return {
        ...config,
        overrides: undefined,
        machines: [1.25, 0.75].map((crafting_speed, index) => ({...config.machines[0], id: index + 1, crafting_speed})),
        inserters: [1, 2].flatMap(id => [
            {...input, id: id * 2 - 1, sink: {type: "machine", id}},
            {...output, id: id * 2, source: {type: "machine", id}},
        ]),
    } as Config;
}
