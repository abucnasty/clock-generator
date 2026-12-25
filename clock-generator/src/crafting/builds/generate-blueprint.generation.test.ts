import { describe, it, expect, beforeAll } from "vitest";
import { generateClockForConfig } from "../generate/generate-clock";
import { planClockAlternatives } from "../alternatives/alternatives-plan";
import { validateConfig } from "../plan/validate-config";
import { type ClockAlternative } from "../alternatives/alternatives-types";
import { loadConfigFromFile } from "../../config/loader";
import { config_paths } from "../../config/config-paths";
import { entityRouteProblems, quiet } from "../generate-blueprint-test-helpers";

// The samples of generate-blueprint.test.ts whose generation takes longest: iron bacteria at a swing count of its own
// and a build whose single generation runs the long checks.
describe("generateClockForConfig", () => {

    // The builds are generated in beforeAll hooks, not in the describe bodies: those all run when the file is collected,
    // so a run of one test by name would generate every build in the file first.

    // Two iron bacteria cultivation biochambers that give each other the bacteria a craft starts from. Each has two
    // inserters to a chest (1 and 3, 4 and 6); 7 and 8 go between the machines; 9 and 10 bring bioflux and nutrients.
    // The clocks the generation lists are a job of the record, with their checks (tests/game/builds/job-checks/samples.ts,
    // config-IRON_BACTERIA_380_CULTIVATION). Here is the clock it does not list.
    describe("iron bacteria from two biochambers, each with two output inserters", async () => {
        const config = await loadConfigFromFile(config_paths.IRON_BACTERIA_380_CULTIVATION);
        let six: ClockAlternative;

        beforeAll(() => {
            // the plan starts at 3 output swings and holds at 2, so 6 is 4 above the main clock's count and not offered beside
            // it (swingCountsListed): the clock with 6 is made with the count forced
            const forced = planClockAlternatives({ ...config, overrides: { ...config.overrides, terminal_swing_count: 6 } }, { logger: quiet });
            six = forced.primary!.alternatives.find(a => a.label === "Takt Batches: 6 output swings each output cycle, subtick clock")!;
        });

        it("validates with the hands a machine gives up a cycle, over both of its output inserters", () => {
            const validation = validateConfig(config);
            // 190 a second a machine: 3 hands of 16 every 15.158 ticks
            expect(validation.output_swings_per_cycle).toBe(3);
            expect(validation.cycle_ticks).toBeCloseTo(15.158, 3);
        });

        it("holds the target of 380 a second with 3 hands an inserter a cycle", () => {
            expect(six.verdict).toBe("stable");
            expect(six.assessment.items_per_second).toBeCloseTo(380, 6);
            // 6 hands a machine in each of the 3 cycles of the window cycle, over all four output inserters
            expect(six.result.stability_check.expected_output_items).toBe(2 * 6 * 16 * 3);
        });

        // a biochamber takes bacteria under a limit of 28, which holds a hand of 16, so a hand it refuses is taken at the next
        // window: each loop inserter gets a window of a swing and a tick for each of its 2 hands a window cycle, from midway
        // between the openings of its source's first two output windows (inLoopInserterWindows)
        it("gives the inserters between the machines a window for each hand", () => {
            for (const id of ["inserter:7", "inserter:8"]) {
                expect(six.result.clock_windows[id]).toEqual([{ start: 15, end: 23 }, { start: 60, end: 68 }]);
            }
            expect(six.result.loop_windows?.in_loop_ids?.slice().sort()).toEqual(["inserter:7", "inserter:8"]);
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
