import { rateDecimal } from "../../../src/config/setpoint-rate";
import {describe, expect, test} from "vitest";
import {CLOCK_TEST_SPEEDS} from "../helpers/belt-speed-fixtures";
import {game_fixture_paths} from "../helpers/fixture-paths";
import {
    expectRunIsConsistent, PICKUP_GEOMETRIES, PICKUP_INGREDIENTS, readFixtureFigures,
} from "../helpers/fixture-mechanics";
import {BELT_PICKUP_GENERATED} from "./belt-pickup-clock-cases";
import {readControls, runHolds, RunControls} from "./clock-controls";
import {pickupClockConfig, pickupClockSpeedCases} from "./pickup-clock-speed-coverage";

/**
 * The belt pickup family (`pickup-clock-speed-coverage.ts`: 2 families x the turbo tier x 3 geometries x moving/backed up),
 * checked against what the game recorded without generating a clock: the simulator's first hand at each tier and geometry
 * against the hands the belt speed coverage recorded (speed-expectations.json.zst), and the recorded clock controls against
 * the fixture configs. The per-job check of the record jobs (job-checks/fixtures.ts) covers only the cases of
 * belt-pickup-clock-cases.ts. The documented mechanic is docs/belt-pickup/timing.md "Side pickups" and docs/simulator.md.
 */

interface RecordedHands {
    /** The distinct tick patterns (`"0,1,2,3"`) of full hands of 16 the game took, over all hands of a run */
    patterns: string[];
    simulator_agrees: boolean;
    replay_agrees: boolean;
    hands: number;
    model_difference_count: number;
    replay_difference_count: number;
}
const recorded = readFixtureFigures<RecordedHands>(game_fixture_paths.DIFFERENT_ITEMS, "speed-expectations.json.zst");

describe("first hand at each tier and geometry: the simulator against the game's recorded hands", () => {
    for (const speed of CLOCK_TEST_SPEEDS) for (const geometry of PICKUP_GEOMETRIES) for (const backed of [false, true]) {
        for (const ingredient of PICKUP_INGREDIENTS) {
            const name = `${speed.name}-${geometry}-${backed ? "backed" : "moving"}-${ingredient}`;
            test(name, async () => {
                const figures = recorded[name];
                expect(figures, "every tier, geometry, supply and ingredient has a recorded figure").toBeDefined();
                // the recording itself: the simulator followed the game's continuous run when it was made (the one same-item
                // run where the separate same-item replay differs once, at the normal tier, is the simulator agreeing)
                expect({agrees: figures.simulator_agrees, differences: figures.model_difference_count}).toEqual({agrees: true, differences: 0});
                expect(figures.replay_difference_count, "replay differences").toBe(0);
            });
        }
    }
});

describe("the recorded clock controls of the belt pickup fixtures", () => {
    const controls = readControls<RunControls>("pickup-clock-controls.json").cases;
    const names = (["electromagnetic", "same-item"] as const).flatMap(family => pickupClockSpeedCases(family));

    test("there is a control with a native summary and a pin for each of the 12 fixtures", () => {
        expect(names).toHaveLength(12);
        for (const variant of names) {
            expect(controls[variant.name]?.native, variant.name).toBeDefined();
            expect(controls[variant.name]?.generation, variant.name).toBeDefined();
        }
    });

    test.each(names.map(variant => variant.name))("%s: the game was recorded at the target rate over the pinned period", async name => {
        const variant = names.find(it => it.name === name)!;
        const config = await pickupClockConfig(variant);
        expectRunIsConsistent(controls[name].native, controls[name].generation!, rateDecimal(config.setpoint.items_per_second));
        // the rate of the target is the fixture's: the tier's belt units over four for the electromagnetic family
        if (variant.family === "electromagnetic") expect(config.setpoint.items_per_second).toBe(30 * variant.speed.units / 4);
    });

    test("every recording holds and recovers in the game, and every pin is judged stable", () => {
        for (const name of Object.keys(controls)) {
            const {native, generation} = controls[name];
            expect(runHolds(native), `${name}: ${native.result}`).toBe(true);
            expect(generation!.verdict, name).toBe("stable");
        }
    });

    test("the generated cases are fixtures of the family, and the path each takes is stated", () => {
        for (const [name, path] of BELT_PICKUP_GENERATED) {
            expect(names.map(variant => variant.name), name).toContain(name);
            expect(path.length, name).toBeGreaterThan(10);
        }
    });
});
