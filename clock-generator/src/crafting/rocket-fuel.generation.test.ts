import { describe, it, expect, beforeAll } from "vitest";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { entityRouteProblemsOf, rocketFuelSample, type RocketFuelSample } from "./generate-blueprint-test-helpers";

// The two builds of this suite (the sample, and the same with the jelly inserters at a hand of 15) are in files of their own
// (rocket-fuel-jelly-stack-15.generation.test.ts is the other), so that a shard of the generation tests does not wait on both.
describe("generateClockForConfig", () => {

    // The builds are generated in beforeAll hooks, not in the describe bodies: those all run when the file is collected,
    // so a run of one test by name would generate every build in the file first.

    describe("rocket fuel biochambers at 60 per second", () => {
        let sample: RocketFuelSample;
        let alternative: RocketFuelSample["alternative"];

        beforeAll(async () => {
            sample = await rocketFuelSample(config_paths.ROCKET_FUEL_60, ["fractional", "derived", "shifted-swings", "swings-2"]);
            ({ alternative } = sample);
        });

        // every clock the record lists for the build (ROCKET_FUEL_60), which holds the choice between them
        it("makes each of its clocks", () => {
            expect(sample.alternatives.map(it => it.maker)).toEqual(["planned-belt-slack", "fractional", "derived", "shifted-swings", "swings-2"]);
        });

        it("names why every inserter and drill a clock leaves always on is", () => {
            expect(entityRouteProblemsOf(sample.config, sample)).toEqual([]);
        });

        it.each(["planned-belt-slack", "fractional", "derived", "shifted-swings"])("%s is stable as built", (id) => {
            expect(alternative(id).verdict).toBe("stable");
            expect(alternative(id).result.stability_check.as_built?.holds).toBe(true);
            expect(alternative(id).assessment.items_per_second).toBe(60);
        });

        // the sample states no positions of its three bioflux inserters, which take from one lane: the distance between them is
        // not known, so the lane is not run with them together, and its row says so
        it("gives the bioflux lane the code of an unknown distance between its inserters", () => {
            expect(alternative("derived").checked_lanes?.rows.find(row => row.belt_id === 1 && row.lane === 1)?.state)
                .toEqual({ kind: "not_checked", reason: { code: "taker_spacing_unknown" } });
        });

        it("clocks the fuel and seed inserters outside the plan", () => {
            const clocks = Object.values(alternative("planned-belt-slack").result.unplanned_inserter_clocks ?? {});
            expect(clocks.filter(clock => clock.kind === "fuel").length).toBe(3);
            expect(clocks.filter(clock => clock.kind === "by-product").length).toBe(1);
        });

        // A rocket fuel biochamber's slot is filled up to 11 nutrients and the jellynut one's to 9. In a run of the
        // exported clock they lasted at least 208 and 246 ticks, as in game. Less the 14 ticks a hand takes to arrive,
        // the fuel clocks are 192 and 224, divisors of 21 window cycles, so one clock of 2688 ticks holds them; on the 128
        // tick clock both were 64. The sample's belts move: with the belt pickup slack the view measures 208 and
        // 248, and 216 and 248 with them backed up, where it has none: the machines idle briefly on the jellynut wait and burn slower, while the sizing keeps the sure bound.
        it("looks at each fuel slot nearly as seldom as its fuel is sure to last, on fuel clocks of their own", () => {
            const clocks = alternative("planned-belt-slack").result.unplanned_inserter_clocks!;
            const fuel_moduli = sample.config.inserters
                .filter(it => it.source.type === "belt" && it.source.id === 3)
                .map(it => [it.sink.id, clocks[`inserter:${it.id}`]] as const);
            expect(fuel_moduli).toHaveLength(3);
            for (const [machine_id, clock] of fuel_moduli) {
                expect(clock.own_clock).toBe(true);
                expect(clock.modulus).toBe(machine_id === 2 ? 224 : 192);
                expect(clock.window).toEqual({ start: 0, end: 7 });
            }
            expect(alternative("planned-belt-slack").result.fuel_plan?.merged_clock_ticks).toBe(2688);
            const lasted = alternative("planned-belt-slack").result.fuel_consumption_view!.fuel_levels.map(levels => levels.limit_lasts_ticks);
            // PROVISIONAL: decision pending a re-check under the staged start
            // (246 before the staged start, 247 from it)
            expect(lasted[0]).toBe(208);
            expect(lasted[1]).toBeGreaterThanOrEqual(245);
            expect(lasted[2]).toBe(208);
        });

        // the observed windows are run as they are for the view, not observed again
        it("has the fuel every burner machine held in the fuel consumption view of every clock alternative", () => {
            for (const alternative of sample.alternatives) {
                const view = alternative.result.fuel_consumption_view!;
                expect(view.fuel_levels.map(levels => levels.machine_id), alternative.id).toEqual(["machine:1", "machine:2", "machine:3"]);
                view.fuel_levels.forEach(levels => expect(Number.isFinite(levels.min_level), alternative.id).toBe(true));
            }
        });
    });

    // a window takes one hand of seeds: were more to come between two windows, they would fill the output and stop the machine
    it.each([1, 4])("rocket fuel is stable with a seed inserter that takes a hand of %i", async (hand) => {
        const config = await loadConfigFromFile(config_paths.ROCKET_FUEL_60);
        config.inserters.find(it => it.id === 11)!.stack_size = hand;
        const { alternative } = await rocketFuelSample(config, []);
        expect(alternative("planned-belt-slack").verdict).toBe("stable");
        expect(alternative("planned-belt-slack").assessment.items_per_second).toBe(60);
    });
});
