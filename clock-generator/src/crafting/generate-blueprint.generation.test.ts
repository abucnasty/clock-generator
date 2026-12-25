import { describe, it, expect, beforeAll } from "vitest";
import { generateClockForConfig } from "./generate/generate-clock";
import { planClockAlternatives } from "./alternatives/alternatives-plan";
import { validateConfig, type ConfigValidation } from "./plan/validate-config";
import { type ClockAlternative } from "./alternatives/alternatives-types";
import { type SerializableClockWindows } from "./clock/clock";
import { loadConfigFromFile } from "../config/loader";
import { config_paths } from "../config/config-paths";
import { clocksOfTasks, entityRouteProblems, entityRouteProblemsOf, quiet, withSearches } from "./generate-blueprint-test-helpers";

// The samples of generate-blueprint.test.ts whose generation takes longest: the clock alternatives of iron bacteria
// and a build whose single generation runs the long checks.
describe("generateClockForConfig", () => {

    // The builds are generated in beforeAll hooks, not in the describe bodies: those all run when the file is collected,
    // so a run of one test by name would generate every build in the file first.

    // Two iron bacteria cultivation biochambers that give each other the bacteria a craft starts from. Each has two
    // inserters to a chest (1 and 3, 4 and 6); 7 and 8 go between the machines; 9 and 10 bring bioflux and nutrients.
    // Recorded in Factorio for 36000 ticks a clock: 576 bacteria in each of 399 window cycles on the subtick clock,
    // exactly 380 a second, and in each of 400 window cycles on the clock rounded to 90 ticks, 384 a second. With belt
    // windows of 8 ticks the subtick clock made 373: a fifth of them closed on a partly filled hand.
    // Recorded again on the scaffold in the samples, for 72,576 ticks: 10,944 in each of the 42 repeats
    // of 1728 ticks the subtick clock counts, which cut into their 19 window cycles are 576 in each of 798. These tests
    // were skipped for a day because the long run counted a window cycle of 90.947 ticks in bins of 90, which hold 570 of
    // the 576; the clock and the belt pickup rules were never at fault.
    // Recorded on that scaffold, 36,000 ticks each: batched swings at 2 output swings a cycle and
    // observed windows move 10,944 in each of 20 repeats too. The simulator had batched swings at 2 swings at 338 a
    // second for as long as it opened every window a tick early.
    describe("iron bacteria from two biochambers, each with two output inserters", async () => {
        const config = await loadConfigFromFile(config_paths.IRON_BACTERIA_380_CULTIVATION);
        let validation: ConfigValidation;
        let alternatives: ClockAlternative[];
        let observed: ClockAlternative;
        let windows: SerializableClockWindows;
        let six: ClockAlternative;

        beforeAll(() => {
            validation = validateConfig(config);
            // the plan at 2 output swings, 3 output swings (fractional), the observed windows and 1 output swing. The record has every clock
            // of the build and which one is selected: the observed windows (record/config-IRON_BACTERIA_380_CULTIVATION.json)
            alternatives = clocksOfTasks(withSearches(config), ["fractional", "derived", "swings-1"]);
            observed = alternatives.find(a => a.maker === "derived-subtick")!;
            windows = observed.result.clock_windows;
            // the plan starts at 3 output swings and holds at 2, so 6 is 4 above the main clock's count and not offered beside
            // it (swingCountsListed): the clock with 6 is made with the count forced
            const forced = planClockAlternatives({ ...config, overrides: { ...config.overrides, terminal_swing_count: 6 } }, { logger: quiet });
            six = forced.primary!.alternatives.find(a => a.label === "Takt Batches: 6 output swings each output cycle, subtick clock")!;
        });

        it("names why every inserter and drill a clock leaves always on is", () => {
            expect(entityRouteProblemsOf(config, { alternatives })).toEqual([]);
        });

        it("validates with the hands a machine gives up a cycle, over both of its output inserters", () => {
            // 190 a second a machine: 3 hands of 16 every 15.158 ticks
            expect(validation.output_swings_per_cycle).toBe(3);
            expect(validation.cycle_ticks).toBeCloseTo(15.158, 3);
        });

        it("holds the target of 380 a second with 3 hands an inserter a cycle", () => {
            // the observed windows give the loop's inserters windows too, so they wake fewest
            expect(observed.label).toBe("Time-Study Windows: 2 output swings each output cycle, subtick clock");
            for (const clock of [observed, six]) {
                expect(clock.verdict).toBe("stable");
                expect(clock.assessment.items_per_second).toBeCloseTo(380, 6);
            }
            // 6 hands a machine in each of the 3 cycles of the window cycle, over all four output inserters
            expect(six.result.stability_check.expected_output_items).toBe(2 * 6 * 16 * 3);
        });

        it("does not call a clock stable whose swings do not come out whole for each output inserter", () => {
            const odd = alternatives.filter(a => /(: | )?[135] output swings? each output cycle/.test(a.label));
            expect(odd).toHaveLength(2);
            expect(odd.every(a => a.verdict !== "stable")).toBe(true);
        });

        // a biochamber takes bacteria under a limit of 28, which holds a hand of 16, so a hand it refuses is taken at the next
        // window: each loop inserter gets a window of a swing and a tick for each of its 2 hands a window cycle, from midway
        // between the openings of its source's first two output windows (inLoopInserterWindows); in the observed windows too
        it("gives the inserters between the machines a window for each hand, in planned and in observed windows", () => {
            for (const id of ["inserter:7", "inserter:8"]) {
                expect(six.result.clock_windows[id]).toEqual([{ start: 15, end: 23 }, { start: 60, end: 68 }]);
                expect(windows[id]).toEqual([{ start: 5, end: 13 }, { start: 50, end: 58 }]);
            }
            expect(six.result.loop_windows?.in_loop_ids?.slice().sort()).toEqual(["inserter:7", "inserter:8"]);
            expect(observed.result.loop_windows?.in_loop_ids?.slice().sort()).toEqual(["inserter:7", "inserter:8"]);
        });

        // the belt a clock is made for follows the config's lanes, whatever its window cycle: these lanes are not dead ends
        it("names every clock a moving belt clock on its clock of 90.947 ticks, the subtick one and the rounded one", () => {
            expect(alternatives.length).toBeGreaterThan(0);
            expect(alternatives.map(a => a.belt)).toEqual(alternatives.map(() => ({ kind: "moving" })));
            expect(alternatives.some(a => a.id.endsWith("_subtick"))).toBe(true);
            expect(alternatives[0].description).toContain("Made for a moving belt.");
        });
    });

    // Recorded in game: the planned windows ran at 48/96 because the furnace/module window
    // landed before the output inserter cleared the machine; the derived windows ran stable.
    //
    // That recording was of one start of the clock. An inserter that waits for a machine at its output block takes
    // its items a tick after the output inserter has cleared it (see the Hand's idle rule), and with that tick
    // the simulator found a start of the clock from which the derived windows with 2 ticks of padding make 92 of 96 a
    // window cycle: they passed from 12 starts and failed the check of them all, and the search of the padding then needed two
    // paddings in a row to pass, so it found nothing. The search confirms a padding without a passing
    // neighbour when there is none with one: the windows with no padding pass from every start and over the long run,
    // where a tick of padding does not. Whether the game has that state is not recorded; there is no scaffold of this
    // build. From the staged start of the simulator (empty machines) that state is gone: every padding passes.
    describe("PRODUCTION_SCIENCE_120_TWO_BELTS derived clock windows", async () => {
        const config = await loadConfigFromFile(config_paths.PRODUCTION_SCIENCE_120_TWO_BELTS);

        it("planned windows fail the clock-only check", () => {
            const result = generateClockForConfig(config, { verify_as_built: true });
            expect(result.stability_check.as_built?.holds).toBe(false);
            expect(entityRouteProblems(config, result, "planned")).toEqual([]);
        });

        // From the staged start the planned output windows fail the padding search. The evenly spaced output
        // windows hold with zero padding, including both neighbours of that setting.
        it("derives windows with zero padding after evenly spacing the output swings", () => {
            const result = generateClockForConfig({
                ...config,
                overrides: { ...config.overrides, derive_clock_windows: true },
            }, { logger: quiet });
            expect(result.derived_clock_windows).toMatchObject({ succeeded: true, kept_planned_windows: false, end_padding_ticks: 0 });
            expect(result.stability_check.holds).toBe(true);
            expect(result.search).toMatchObject({
                kind: "padding", picked: { row: 1, setting: 0 },
                candidates: [-1, 0, 1].map(setting => ({ row: 1, setting, holds: true })),
            });
            expect(entityRouteProblems(config, result, "derived")).toEqual([]);
        });
    });
});
