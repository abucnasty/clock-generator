import {describe, expect, test} from "vitest";
import {Machine, RecipeMetadata} from "../../../../src/entities";
import {SIMULATOR_LIMITS} from "./cases";
import {LimitRecording, LimitScenarioInfo, loadRecording, Trial} from "./recording";

/**
 * The retained recordings of the insertion limit runs (limit.game.test.ts, probe.lua), read offline: an inserter dropping
 * into an assembling machine or a furnace from a chosen stock of the ingredient, and how that compares with the simulator's
 * rule (the limit is the amount a craft takes times the overload multiplier; the pickup waits while the stock is at it; the
 * drop puts in the whole hand). See README.md.
 */
const RUNS = ["hand-large", "hand-mid", "hand-small"] as const;
const recordings: Record<string, LimitRecording> = Object.fromEntries(RUNS.map(run => [run, loadRecording(run)]));

/** The recipe a furnace of the scenarios makes from its ingredient */
const FURNACE_RECIPE: Record<string, string> = {"iron-ore": "iron-plate", "stone": "stone-brick", "iron-plate": "steel-plate"};

/** The hand of an inserter in a run: the prototype's capacity with the force's bonuses */
function capacityOf(recording: LimitRecording, scenario: LimitScenarioInfo): number {
    return scenario.inserter === "stack-inserter"
        ? 5 + recording.info.force.bulk_inserter_capacity_bonus
        : 1 + recording.info.force.inserter_stack_size_bonus;
}

/**
 * The machine as the simulator makes it from what the game says of it: its crafting speed, its recipe, its prototype
 * (whose class makes a furnace a furnace)
 */
function simulatorMachine(scenario: LimitScenarioInfo): Machine {
    const furnace = scenario.entity.endsWith("furnace");
    return Machine.createMachine(-1, {
        crafting_speed: scenario.crafting_speed,
        productivity: 0,
        recipe: RecipeMetadata.fromRecipeName(furnace ? FURNACE_RECIPE[scenario.ingredient] : scenario.recipe!),
        prototype: scenario.entity,
    });
}

const simulatorLimit = (scenario: LimitScenarioInfo) => simulatorMachine(scenario).inputs.getOrThrow({ name: scenario.ingredient, quality: 'normal' }).automated_insertion_limit.quantity;

const firstRefused = (trials: Trial[]) =>
    Math.min(...trials.filter(trial => trial.bump === undefined && trial.n === 0 && !trial.dropped).map(trial => trial.s0));

for (const run of RUNS) describe(`${run}: ${(() => { const f = recordings[run].info.force; return `basic hand ${1 + f.inserter_stack_size_bonus}, stack hand ${5 + f.bulk_inserter_capacity_bonus}`; })()}`, () => {
    const recording = recordings[run];

    test("the probe finished every trial and recorded every scenario", () => {
        expect(recording.finished).toBe(true);
        expect(recording.info.scenarios.length).toBe(Object.keys(SIMULATOR_LIMITS).length * 2);
    });

    test.each(recording.info.scenarios)("$name: pickup threshold and whole-hand drops, including stock changes", scenario => {
        const { name } = scenario;
        const capacity = capacityOf(recording, scenario);
        const limit = simulatorLimit(scenario);
        const trials = recording.trials[name];
        expect.soft(scenario.inserter_pickup).toBe("steel-chest");
        expect.soft(scenario.inserter_drop).toBe(scenario.entity);
        expect.soft(firstRefused(trials)).toBe(limit);
        expect.soft(SIMULATOR_LIMITS[name.replace(/-(stack-)?inserter$/, "")]).toBe(limit);

        let max_full = -Infinity;
        let max_bumped = -Infinity;
        for (const trial of trials) {
            const label = `stock ${trial.s0}, chest ${trial.n}, bumped to ${trial.bump ?? "unchanged"}`;
            if (trial.bump !== undefined) {
                // A hand picked up before the stock changed still goes in whole.
                max_bumped = Math.max(max_bumped, trial.bump);
                expect.soft(trial.dropped, label).toBe(true);
            } else if (trial.n === 0) {
                expect.soft(trial.dropped, label).toBe(trial.s0 < limit);
                if (trial.dropped) max_full = Math.max(max_full, trial.after);
            }
            const hand = trial.n === 0 ? capacity : Math.min(trial.n, capacity);
            const held = trial.dropped ? hand : 0;
            expect.soft(trial.held, label).toBe(held);
            expect.soft(trial.after, label).toBe((trial.bump ?? trial.s0) + held);
        }
        expect.soft(max_full).toBe(limit - 1 + capacity);
        expect.soft(max_bumped).toBeGreaterThanOrEqual(limit);
    });
});

describe("what sets the limit", () => {
    const scenarioOf = (name: string) => recordings["hand-large"].info.scenarios.find(it => it.name === name)!;
    const lowest = (name: string) => firstRefused(recordings["hand-large"].trials[name]);

    // the limit is ceil(amount x multiplier), the multiplier ceil(1.166 / (craft time / speed)) + 1 and at least 2
    test.each([
        // name, ingredient amount a craft, craft time (s), crafting speed, multiplier, limit
        ["am1-gear-inserter", 2, 0.5, 0.5, 3, 6],
        ["am3-gear-inserter", 2, 0.5, 1.25, 4, 8],
        ["am3-engine-pipe-inserter", 2, 10, 1.25, 2, 4],
        ["am2-circuit-inserter", 1, 0.5, 0.75, 3, 3],
        ["am1-landfill-inserter", 50, 0.5, 0.5, 3, 150],
        ["am3-gear-speed-inserter", 2, 0.5, 3.75, 10, 20],
        ["am3-gear-legendary-speed-inserter", 2, 0.5, 7.5, 19, 38],
        ["am3-pipe-legendary-speed-inserter", 1, 0.5, 7.5, 19, 19],
    ])("%s: %i an item, %f s at speed %f is a multiplier of %i and a limit of %i", (name, amount, seconds, speed, multiplier, limit) => {
        const scenario = scenarioOf(name as string);
        expect(scenario.crafting_speed).toBe(speed);
        if (scenario.energy_required !== undefined) expect(scenario.energy_required).toBe(seconds);
        expect(Math.max(2, Math.ceil(1.166 / ((seconds as number) / (speed as number))) + 1)).toBe(multiplier);
        expect((amount as number) * (multiplier as number)).toBe(limit);
        expect(lowest(name as string)).toBe(limit);
    });

    // furnaces: the recipe is the one the item smelts to
    test.each([
        ["stone-furnace-ore-inserter", 1, 3.2, 1, 2, 2],
        ["electric-furnace-ore-inserter", 1, 3.2, 2, 2, 2],
        ["steel-furnace-stone-inserter", 2, 3.2, 2, 2, 4],
        ["stone-furnace-steel-inserter", 5, 16, 1, 2, 10],
    ])("%s: %i an item, %f s at speed %f is a multiplier of %i and a limit of %i", (name, amount, seconds, speed, multiplier, limit) => {
        expect(scenarioOf(name as string).crafting_speed).toBe(speed);
        expect(Math.max(2, Math.ceil(1.166 / ((seconds as number) / (speed as number))) + 1)).toBe(multiplier);
        expect((amount as number) * (multiplier as number)).toBe(limit);
        expect(lowest(name as string)).toBe(limit);
    });

    test("a machine disabled by script takes items to the same limit as one that is not", () => {
        for (const run of RUNS) {
            expect(firstRefused(recordings[run].trials["am2-circuit-inactive-inserter"]), `${run}: am2-circuit`)
                .toBe(firstRefused(recordings[run].trials["am2-circuit-inserter"]));
            expect(firstRefused(recordings[run].trials["stone-furnace-ore-inserter"]), `${run}: stone-furnace-ore`)
                .toBe(firstRefused(recordings[run].trials["stone-furnace-ore-active-inserter"]));
        }
    });
});
