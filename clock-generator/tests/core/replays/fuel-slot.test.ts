import { describe, expect, test } from "vitest";
import { FUEL_RUNS, type FuelCase } from "../../game/mechanics/fuel/cases";
import { loadRecording, rowsOf, scenarioOf, type ScenarioInfo } from "../../game/mechanics/fuel/recording";
import { askCorePart, type PartStep } from "../core-part";

/**
 * The fuel slot of tests/game/mechanics/fuel/simulation.test.ts asked of the core: the fuel slot's limit of each burner
 * machine of the feed runs, the gate at it, and the drop that puts a whole hand in below it. The rest of that file
 * (the buffer, the bar and the fuel each tick under the probe's writes) stays on TypeScript.
 */
const hand1 = loadRecording("feed-hand-1");
const hand4 = loadRecording("feed-hand-4");
const run = (name: string) => FUEL_RUNS.find(it => it.name === name)!;

const MACHINE = "machine:1";

/** The recipe each machine of the runs is set to, and the ingredients it takes (simulation.ts RECIPE_OF, SUPPLY) */
const RECIPE_OF: Record<string, string> = { "stone-furnace": "iron-plate", "steel-furnace": "iron-plate", "captive-biter-spawner": "biter-egg", "biochamber": "bioflux" };

/** The scenario's machine as a config: its prototype, speed, recipe and fuel, a chest of the fuel and an inserter feeding it */
function configOf(info: ScenarioInfo, spec: FuelCase) {
    const recipe = RECIPE_OF[spec.entity];
    return {
        setpoint: { item: recipe, items_per_second: 0.1, copies: 1 },
        machines: [{ id: 1, recipe, crafting_speed: info.crafting_speed!, productivity: 0, prototype: spec.entity, fuel: spec.fuel }],
        belts: [],
        chests: [{ type: "infinity-chest", id: 1, item_filter: [{ item_name: spec.fuel, request_count: 50 }] }],
        inserters: [{ id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, prototype: spec.inserter ?? "inserter", filters: [spec.fuel] }],
    };
}

const specOf = (name: string) => run("feed-hand-1").scenarios.find(it => it.name === name)!;

describe("an inserter filling the fuel slot", () => {
    const machines = hand1.info.scenarios.filter(it => it.entity !== "burner-mining-drill").map(it => it.name);

    test.each(machines)("%s: the limit is 5, an inserter drops its whole hand below it and nothing at it", name => {
        const spec = specOf(name);
        const config = configOf(scenarioOf(hand1, name), spec);
        const fuel = spec.fuel;
        // the stocks 0 to 7 of the fuel slot, each one more than the one before
        const steps: PartStep[] = [];
        for (let count = 0; count < 8; count++) {
            if (count > 0) steps.push({ insert: { machine: MACHINE, item: fuel, quantity: 1 } });
            steps.push({ blocked: { machine: MACHINE, item: fuel } });
        }
        const { build, answers } = askCorePart(config, steps);
        expect(build.machines[0].fuel_limit).toBe(5);
        const gates = answers.filter(answer => answer !== null);
        gates.forEach((blocked, count) => expect(blocked, `${name} with ${count}`).toBe(count >= 5));
        // every drop the game made, in both runs, began below the limit and added at most the hand
        for (const recording of [hand1, hand4]) {
            const rows = rowsOf(recording, name);
            const hand = Math.max(...rows.map(row => row.hand));
            for (let k = 1; k < rows.length; k++) {
                const gained = rows[k].fuel_count - rows[k - 1].fuel_count;
                if (gained > 0) {
                    expect(rows[k - 1].fuel_count, `${name} at t=${k}`).toBeLessThan(5);
                    expect(gained).toBeLessThanOrEqual(hand);
                }
            }
        }
    });

    test("the core's machine takes the hand whole: an idle stone furnace ends at 8 with a hand of 4, at 5 with a hand of 1", () => {
        const config = configOf(scenarioOf(hand1, "stone-coal-idle"), specOf("stone-coal-idle"));
        // each tick: a hand put in where the slot is not at its limit, then the slot read (a request a tick, the steps so far again)
        const fill = (hand: number, ticks: number) => {
            const steps: PartStep[] = [];
            const counts: number[] = [];
            for (let t = 0; t < ticks; t++) {
                const blocked = askCorePart(config, [...steps, { blocked: { machine: MACHINE, item: { name: "coal", quality: "normal" } } }]).answers.at(-1);
                if (blocked === false) steps.push({ insert: { machine: MACHINE, item: { name: "coal", quality: "normal" }, quantity: hand } });
                counts.push(askCorePart(config, [...steps, { input: { machine: MACHINE, item: { name: "coal", quality: "normal" } } }]).answers.at(-1) as number);
            }
            return counts;
        };
        expect(fill(4, 5).filter((count, k, all) => k === 0 || count !== all[k - 1])).toEqual([4, 8]);
        expect(Math.max(...fill(1, 20))).toBe(5);
        // the recording, with the inserter's swing between drops
        expect(rowsOf(hand4, "stone-coal-idle").map(row => row.fuel_count).filter((count, k, all) => k === 0 || count !== all[k - 1])).toEqual([0, 4, 8]);
    });
});
