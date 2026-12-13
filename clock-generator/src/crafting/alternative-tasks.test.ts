import {describe, expect, it, vi} from "vitest";
import {ChestType} from "../common/entity-types";
import {ConfigPaths} from "../config/config-paths";
import { TestConfigPaths } from "../../tests/configs/paths";
import {loadConfigFromFile, parseConfig} from "../config/loader";
import {withUnstatedLaneEnds} from "../entities/traits/lane-ends";
import {EnableControlMode, type Config} from "../config/schema";
import {Duration} from "../data-types";
import {generateClockAlternatives, planClockAlternatives, runClockAlternativeTask, runClockAlternativeTaskWithParts, runTaktWitnessTask} from "./alternatives";
import * as timeStudy from "./candidates/time-study-windows";
import {combineClockAlternativeRuns} from "./rank";
import {TAKT_WITNESS_MAKER, taktWitnessTaskOf} from "./takt-witness-task";
import {quiet} from "./generate-blueprint-test-helpers";
import * as generation from "./generate-clock";
import type {NotMadeClock} from "./why-not-stable";

const options = {logger: quiet, factorio_states: false, fuel_consumption_view: false};

describe("belt supply alternative tasks", () => {
    // clocks are made for the supply the config names: no task is the same build with the other supply
    const otherSupply = (plan: ReturnType<typeof planClockAlternatives>) =>
        plan.tasks.filter(task => task.id === "planned" || task.id === "planned-moving-belt");

    // the automation sample's lanes as one line each (no underground entrances): the tasks do not depend on them, and lines cost time
    const automation = async () => {
        const sample = await loadConfigFromFile(ConfigPaths.AUTOMATION_SCIENCE_240);
        return {...sample, belts: sample.belts.map(belt => ({...belt, lanes: belt.lanes.map(lane => ({...lane, underground_entrances: undefined}))})) as typeof sample.belts};
    };

    it("offers no clock for another supply to a config whose belts move, with or without belt windows", async () => {
        const config = await automation();
        expect(config.inserters.some(inserter => inserter.source.type === "belt")).toBe(true);
        expect(otherSupply(planClockAlternatives(config, options))).toEqual([]);
        const always_enabled = {...config, inserters: config.inserters.map(inserter => inserter.source.type === "belt"
            ? {...inserter, overrides: {...inserter.overrides, enable_control: {mode: EnableControlMode.ALWAYS}}}
            : inserter)};
        expect(otherSupply(planClockAlternatives(always_enabled, options))).toEqual([]);
    });

    it("offers no clock for another supply where the only belt pickup supplies fuel", async () => {
        const config = await loadConfigFromFile(TestConfigPaths.BIOCHAMBER_FUEL);
        config.chests = [{type: ChestType.INFINITY_CHEST, id: 1,
            item_filter: [{item_name: "yumako-mash", request_count: 32}]}];
        config.inserters[0].source = {type: "chest", id: 1};
        const plan = planClockAlternatives(config, options);
        expect(plan.primary?.alternatives[0].result.unplanned_inserter_clocks?.["inserter:3"]?.kind).toBe("fuel");
        expect(otherSupply(plan)).toEqual([]);
    });

    it("offers no clock for another supply to a config whose belts are backed up, not even as a fallback", async () => {
        const config = await automation();
        const plan = planClockAlternatives({...withUnstatedLaneEnds(config, "dead_end"),
            overrides: {...config.overrides, search_for_fewer_wake_ups: true}}, options);
        expect(otherSupply(plan)).toEqual([]);
        expect(plan.tasks.filter(task => task.only_when_needed && task.fallback === true).map(task => task.id)).not.toContain("planned-moving-belt");
    });

    it("has the same tasks whichever supply a config without a belt pickup names", async () => {
        const config = await loadConfigFromFile(ConfigPaths.PROCESSING_UNIT_15_CHEST_FED);
        const ids = (backed: boolean) => planClockAlternatives(withUnstatedLaneEnds(config, backed ? "dead_end" : "infinite"), options)
            .tasks.map(task => task.id);
        expect(ids(true)).toEqual(ids(false));
    });
});

describe("Round-Robin Polling with metered takers", () => {
    it("is a fallback task: it waits until no clock made before it is stable", async () => {
        const plan = planClockAlternatives(await loadConfigFromFile(ConfigPaths.STONE_BRICK_120_DRILL_DIRECT_INSERT), options);
        expect(plan.tasks.find(task => task.id === "metered-takers"))
            .toEqual({id: "metered-takers", label: "Round-Robin Polling, metered takers", only_when_needed: true, fallback: true});
    });
});

describe("output swing counts above the planned one", () => {
    const swingTasks = (plan: ReturnType<typeof planClockAlternatives>) => plan.tasks.map(task => task.id).filter(id => /^swings-\d+$/.test(id));

    // a cycle takes its output swings from a machine that holds the planned count when they start: the count three
    // above it held on no sample or fixture but as a multiple of the planned count (6 at 3)
    it("are tried up to two above it, and three above only where that is a multiple of it", async () => {
        // PROCESSING_UNIT_15_CHEST_FED was the case of a planned 2 until its infinity chest gave the game's item first (#617): 1
        const units = planClockAlternatives(await loadConfigFromFile(ConfigPaths.CHEMICAL_SCIENCE_240_SHARED_FOUNDRY), options);
        expect(units.context.planned_swings).toBe(2);
        expect(swingTasks(units)).toEqual(["swings-3", "swings-4", "swings-1"]);
        const utility = planClockAlternatives(await loadConfigFromFile(ConfigPaths.UTILITY_SCIENCE_120_PROCESSING_UNIT_AND_LDS_ON_ONE_BELT), options);
        expect(utility.context.planned_swings).toBe(3);
        expect(swingTasks(utility)).toEqual(["swings-4", "swings-5", "swings-6", "swings-2", "swings-1"]);
        // a planned count of 1 is not counted as having multiples: 4 at 1 held nowhere
        const grenade = planClockAlternatives(await loadConfigFromFile(ConfigPaths.GRENADE_240_FILLS_BELT_EXACTLY), options);
        expect(grenade.context.planned_swings).toBe(1);
        expect(swingTasks(grenade)).toEqual(["swings-2", "swings-3"]);
        // planning the three builds generates their clocks, which the shaping of the enable windows against ghost wakeups slowed (#695)
    }, 120_000);
});

describe("the fractional swings task", () => {
    const ids = (plan: ReturnType<typeof planClockAlternatives>) => plan.tasks.map(task => task.id);

    // every inserter's hands a cycle come out whole at the primary's own count, which it held on its first plan
    // on logistic science it is left out as well, where the primary keeps the belt pickup slack inside its windows (#595)
    // and the run of fractional swings, which adds the slack, makes the same windows with it: a clock the primary beats
    it("is left out where it would make the primary clock again, which made anyway it does", async () => {
        // from the cold start, where the fractional task's run makes the primary clock again (from the backpressure start the
        // task lists a clock of its own)
        const sample = await loadConfigFromFile(TestConfigPaths.MILITARY_SCIENCE_120_COAL_LANE_PER_COPY);
        const config = { ...sample, overrides: { ...sample.overrides, judged_start: "cold" as const } };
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
        const plan = planClockAlternatives(await loadConfigFromFile(ConfigPaths.ELECTRIC_FURNACE_20), options);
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
        const generate = vi.spyOn(generation, "generateClockWithSwingBackoff").mockImplementationOnce((...args) => {
            const clock = original(...args);
            return { ...clock, get simulation_duration() { return planning ? duration : clock.simulation_duration; } };
        });
        const notMade: NotMadeClock[] = [];
        try {
            const plan = planClockAlternatives(config, { ...options, on_not_made: entry => notMade.push(entry) },
                () => { planning = false; });
            expect(plan.context.window_cycle_ticks).toBe(ticks);
            return { tasks: plan.tasks, notMade: notMade.filter(observed) };
        } finally {
            generate.mockRestore();
        }
    }

    it.each([
        [2_399, false],
        [2_400, false],
        [2_400, true],
    ])("offers both searches at %i ticks with forced search %s", async (ticks, forceSearch) => {
        const sample = await loadConfigFromFile(ConfigPaths.ELECTRIC_FURNACE_20);
        const config = { ...sample, overrides: { ...sample.overrides, search_for_fewer_wake_ups: forceSearch } };
        const { tasks, notMade } = planAtPeriod(config, ticks);
        expect(tasks.filter(observed)).toEqual(makers.map(maker => ({ ...maker, only_when_needed: !forceSearch })));
        expect(notMade).toEqual([]);
    });

    it.each([false, true])("reports both absent tasks over the limit with forced search %s", async forceSearch => {
        const sample = await loadConfigFromFile(ConfigPaths.ELECTRIC_FURNACE_20);
        const config = { ...sample, overrides: { ...sample.overrides, search_for_fewer_wake_ups: forceSearch } };
        const { tasks, notMade } = planAtPeriod(config, 2_401);
        expect(tasks.filter(observed)).toEqual([]);
        expect(notMade).toEqual(makers.map(maker => ({
            ...maker, reason: expect.stringMatching(/primary.+2,401.+cycle.+2,400.+limit/i),
        })));
    });

    it("keeps a fluid setpoint on the fluid-only path", async () => {
        const config = await parseConfig(JSON.stringify({
            setpoint: { item: "water", items_per_second: 10, copies: 1 },
            machines: [{ id: 1, recipe: "ice-melting", prototype: "chemical-plant", crafting_speed: 1, productivity: 0 }],
            inserters: [{ id: 1, prototype: "bulk-inserter", quality: "normal", stack_size: 1,
                source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, filters: ["ice"] }],
            chests: [{ id: 1, type: "infinity-chest", item_filter: [{ item_name: "ice", request_count: 50 }] }],
            belts: [],
        }));
        const { tasks, notMade } = planAtPeriod(config, 2_401);
        expect(tasks).toEqual([]);
        expect(notMade).toEqual([]);
    });

    it("does not report observed-window refusals for a destroyed-item setpoint", async () => {
        const config = await loadConfigFromFile(ConfigPaths.IRON_ORE_VOIDER_400_EXACT_SPEED);
        expect(config.setpoint.counts).toBe("destroyed");
        const { tasks, notMade } = planAtPeriod(config, 2_401);
        expect(tasks.filter(observed)).toEqual([]);
        expect(notMade).toEqual([]);
    });
});


describe("merging observed clocks after the hand room comparison", () => {
    const task = "derived";
    const search_options = { ...options, confirmation_cut: false as const };

    async function observedPair(cost_change: number) {
        const sample = await loadConfigFromFile(ConfigPaths.ELECTRIC_FURNACE_20);
        const config = { ...sample, overrides: { ...sample.overrides, search_for_fewer_wake_ups: true } };
        const { context } = planClockAlternatives(config, search_options);
        const wide_result = runClockAlternativeTask(config, context, task,
            { ...search_options, time_study_hand_room_outside: true })!.alternatives[0].result;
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
        const { run, wide, spy } = await observedPair(1);
        try {
            const baseline = wide();
            expect(run().signature).toBe(baseline.signature);
            expect(run([baseline.signature])).toEqual({
                signature: baseline.signature, alternatives: [], merged_away: { holds: baseline.alternatives[0].assessment.holds },
            });
        } finally {
            spy.mockRestore();
        }
    });

    it("uses the wider clock's parts when it was assessed already and the tighter clock improves on it", async () => {
        const { run, wide, spy } = await observedPair(-1);
        try {
            const baseline = wide();
            const unmerged = run();
            expect(unmerged.signature).not.toBe(baseline.signature);
            const worker = run([baseline.signature]);
            expect(worker.signature).toBe(unmerged.signature);
            expect(worker.wider_composition).toEqual({
                signature: baseline.signature, parts: baseline.parts,
                alternatives: baseline.alternatives.map(({ id, strategy, ranking }) => ({ id, strategy, ranking })),
            });
        } finally {
            spy.mockRestore();
        }
    });

    it("lists a better wider clock even when the tighter clock was assessed already", async () => {
        const { config, run, wide, spy } = await observedPair(1);
        try {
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
        } finally {
            spy.mockRestore();
        }
    });
});

describe("the final timed-output task", () => {
    it("is absent from the plan and considers every shipped listing, including a later listing from the same run", async () => {
        const config = await loadConfigFromFile(ConfigPaths.IRON_GEAR_WHEEL_BULK);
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
