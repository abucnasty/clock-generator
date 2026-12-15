import { describe, expect, test } from "vitest";
import { itemRef } from "../../../src/data/item-ref";
import { SIMULATOR_LIMITS } from "../../game/mechanics/insertion-limit/cases";
import { type LimitRecording, type LimitScenarioInfo, loadRecording, type Trial } from "../../game/mechanics/insertion-limit/recording";
import { askCorePart, inputLimitOf } from "../core-part";

/**
 * The insertion limit recordings of tests/game/mechanics/insertion-limit (an inserter dropping into an assembling machine or
 * a furnace from a chosen stock of the ingredient) set against the core's rule, read of the machine the core builds from
 * the scenario: the limit a machine's input stops at (the amount a craft takes times the overload multiplier), the pickup
 * gate at it, and the drop that puts in the whole hand. The checks of the recordings alone stay in recordings.test.ts.
 */
const RUNS = ["hand-large", "hand-mid", "hand-small"] as const;
const recordings: Record<string, LimitRecording> = Object.fromEntries(RUNS.map(run => [run, loadRecording(run)]));

/** The recipe a furnace of the scenarios makes from its ingredient */
const FURNACE_RECIPE: Record<string, string> = { "iron-ore": "iron-plate", "stone": "stone-brick", "iron-plate": "steel-plate" };

const MACHINE = "machine:1";
const INSERTER = "inserter:1";

/** The hand of an inserter in a run: the prototype's capacity with the force's bonuses */
function capacityOf(recording: LimitRecording, scenario: LimitScenarioInfo): number {
    return scenario.inserter === "stack-inserter"
        ? 5 + recording.info.force.bulk_inserter_capacity_bonus
        : 1 + recording.info.force.inserter_stack_size_bonus;
}

/** The scenario as a config: a chest of the ingredient, the inserter, the machine with its prototype, speed and recipe */
function configOf(scenario: LimitScenarioInfo, capacity: number) {
    const recipe = scenario.entity.endsWith("furnace") ? FURNACE_RECIPE[scenario.ingredient] : scenario.recipe!;
    // a burner furnace burns coal, an item of the build (the core builds no world whose fuel no entity names)
    const burner = scenario.entity === "stone-furnace" || scenario.entity === "steel-furnace";
    return {
        setpoint: { item: itemRef(recipe), items_per_second: 0.1, copies: 1 },
        machines: [{ id: 1, recipe: { name: recipe, quality: 'normal' as const }, crafting_speed: scenario.crafting_speed, productivity: 0, prototype: scenario.entity, ...(burner && { fuel: itemRef("coal") }) }],
        belts: [],
        chests: [{ type: "infinity-chest", id: 1, item_filter: [{ item_name: itemRef(scenario.ingredient), request_count: 100 }, ...(burner ? [{ item_name: { name: "coal", quality: "normal" }, request_count: 50 }] : [])] }],
        inserters: [{ id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, prototype: scenario.inserter,
            stack_size: capacity, filters: [itemRef(scenario.ingredient)] }],
    };
}

const plain = (trials: Trial[]) => trials.filter(trial => trial.bump === undefined);

for (const run of RUNS) describe(`${run}: ${(() => { const f = recordings[run].info.force; return `basic hand ${1 + f.inserter_stack_size_bonus}, stack hand ${5 + f.bulk_inserter_capacity_bonus}`; })()}`, () => {
    const recording = recordings[run];

    describe.each(recording.info.scenarios.map(scenario => scenario.name))("%s", name => {
        const scenario = recording.info.scenarios.find(it => it.name === name)!;
        const trials = recording.trials[name];
        const capacity = capacityOf(recording, scenario);

        test("the limit the game works to is the core's", () => {
            const limit = inputLimitOf(askCorePart(configOf(scenario, capacity), []).build, MACHINE, itemRef(scenario.ingredient));
            const full = plain(trials).filter(trial => trial.n === 0);
            // the first stock the inserter does not pick up at is the limit, and every stock above it is the same
            const first_refused = Math.min(...full.filter(trial => !trial.dropped).map(trial => trial.s0));
            expect(first_refused).toBe(limit);
            expect(SIMULATOR_LIMITS[name.replace(/-(stack-)?inserter$/, "")]).toBe(limit);
            for (const trial of full) expect(trial.dropped, `stock ${trial.s0}`).toBe(trial.s0 < limit);
        });

        test("the core takes a hand while the stock is under the limit and drops all of it", () => {
            const config = configOf(scenario, capacity);
            const item = itemRef(scenario.ingredient);
            const limit = inputLimitOf(askCorePart(config, []).build, MACHINE, item);
            // the stocks 0, limit - 1, limit and limit + 1, each reached by inserting onto the one before
            const stocks = [0, limit - 1, limit, limit + 1].filter(it => it >= 0);
            const gates = askCorePart(config, stocks.flatMap((stock, k) => [
                { insert: { machine: MACHINE, item, quantity: stock - (k === 0 ? 0 : stocks[k - 1]) } },
                { blocked: { machine: MACHINE, item } },
            ])).answers.filter((_, k) => k % 2 === 1);
            stocks.forEach((stock, k) => expect(gates[k], `stock ${stock}`).toBe(stock >= limit));
            // a whole hand dropped onto a stock one under the limit
            const dropped = askCorePart(config, [
                { insert: { machine: MACHINE, item, quantity: limit - 1 } },
                { hold: { inserter: INSERTER, item, quantity: capacity } },
                { drop: { inserter: INSERTER, tick: 0 } },
                { input: { machine: MACHINE, item } },
            ]).answers;
            expect(dropped[2], "left in the hand").toBe(0);
            expect(dropped[3]).toBe(limit - 1 + capacity);
        });
    });
});
