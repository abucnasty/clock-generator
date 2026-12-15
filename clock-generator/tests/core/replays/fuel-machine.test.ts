import { describe, expect, test } from "vitest";
import { CraftingStatus } from "../../state/phase-codes";
import { FUEL_RUNS, type FuelCase } from "../../game/mechanics/fuel/cases";
import { statusSpans, swaps } from "../../game/mechanics/fuel/checks";
import { type FuelRecording, loadRecording, rowsOf, scenarioOf } from "../../game/mechanics/fuel/recording";
import { askCorePart, type PartMachine, type PartStep } from "../core-part";
import { fuelMachineConfig, simulateMachine, simulateDrill, type SimRow } from "../../game/mechanics/fuel/simulation";

/**
 * The burner machines of tests/game/mechanics/fuel/simulation.test.ts asked of the core: the machine's own tick
 * (`machine_tick`, world/machine.rs `Machine::run_tick`: held products into the output, the status rule, a working machine's
 * work) with the probe's writes between ticks (`set`, `add`, `energy`), and the buffer, the burning item, the fuel slot,
 * the bar, the status and the output read before the probe acts (`machine`, `input`). The burner mining drill: its own
 * tick (`drill_tick`) with its buffer read (`drill`) and the probe's chest writes. The fuel slot's limit is in
 * fuel-slot.test.ts.
 */
const MACHINE = "machine:1";
const TOLERANCE = 0.01;
/** Where the core's rows differ from the game's, as text: the ticks and the columns (simulation.test.ts) */
function differences(recording: FuelRecording, name: string, sim: SimRow[], columns: ("heat" | "remaining" | "fuel_count" | "progress" | "output")[]): string[] {
    const found: string[] = [];
    rowsOf(recording, name).forEach((game, k) => {
        const row = sim[k];
        for (const column of columns) {
            if (column === "progress" && game.progress === 1) {
                if (Math.min(Math.abs(row.progress - 1), Math.abs(row.progress)) > 1e-6) found.push(`t=${k} progress: game 1, core ${row.progress}`);
                continue;
            }
            if (Math.abs(game[column] - row[column]) > (column === "progress" ? 1e-6 : TOLERANCE)) found.push(`t=${k} ${column}: game ${game[column]}, core ${row[column]}`);
        }
    });
    return found.slice(0, 3);
}

const steady = loadRecording("steady");
const stops = loadRecording("stops");
const run = (name: string) => FUEL_RUNS.find(it => it.name === name)!;
const caseOf = (name: string, scenario: string): FuelCase => run(name).scenarios.find(it => it.name === scenario)!;

describe("the buffer and the top-up, every tick of a machine at work, on the core", () => {
    test.each(steady.info.scenarios.filter(it => it.entity !== "burner-mining-drill").map(it => it.name))("steady %s", name => {
        const sim = simulateMachine(scenarioOf(steady, name), caseOf("steady", name), run("steady").ticks);
        expect(differences(steady, name, sim, ["heat", "remaining", "fuel_count", "progress"])).toEqual([]);
        if (!name.startsWith("biochamber")) {
            expect(Math.abs(rowsOf(steady, name)[run("steady").ticks].finished - sim[run("steady").ticks].finished)).toBeLessThanOrEqual(1);
        }
    });
});

describe("a machine with nothing to work on, stopped, or out of fuel, on the core", () => {
    test.each(["stone-idle", "spawner-full-output", "stone-runout", "steel-runout", "spawner-runout", "biochamber-runout"])("stops %s", name => {
        const sim = simulateMachine(scenarioOf(stops, name), caseOf("stops", name), run("stops").ticks);
        expect(differences(stops, name, sim, ["heat", "remaining", "fuel_count", "progress"])).toEqual([]);
    });

    test.each(["stone-no-ingredients", "steel-no-ingredients", "stone-full-output", "steel-full-output", "biochamber-no-ingredients"])("stops %s, the fuel burned as in the game", name => {
        const info = scenarioOf(stops, name);
        const sim = simulateMachine(info, caseOf("stops", name), run("stops").ticks);
        const game = rowsOf(stops, name);
        const left = (row: { heat: number; remaining: number; fuel_count: number }) => row.heat + row.remaining + row.fuel_count * info.fuel_value;
        const burned_out = game.findIndex(row => row.t > 0 && left(row) < TOLERANCE);
        const until = burned_out < 0 ? game.length : burned_out - 1;
        const [span] = statusSpans(stops, game, name.endsWith("full-output") ? "full_output" : name.startsWith("biochamber") ? "full_output" : "no_ingredients").filter(([from]) => from > 300);
        expect(span[0]).toBeLessThan(until);
        expect(sim.slice(0, until).map((row, k) => left(row) - left(game[k])).findIndex(it => Math.abs(it) > TOLERANCE)).toBe(-1);
        const same = sim.slice(0, until).map((row, k) => [Math.abs(row.heat - game[k].heat) < TOLERANCE, row.fuel_count === game[k].fuel_count].every(Boolean) ? "" : `t=${k}`).filter(Boolean);
        expect(same.length).toBeLessThanOrEqual(swaps(game).length);
    });

    test.each(["stone-runout", "steel-runout", "spawner-runout", "biochamber-runout"])("%s reports no fuel from the tick the buffer is spent until it is refuelled, give or take a tick", name => {
        const spec = caseOf("stops", name);
        const sim = simulateMachine(scenarioOf(stops, name), spec, run("stops").ticks);
        const [game] = statusSpans(stops, rowsOf(stops, name), "no_fuel");
        const first = sim.find(row => row.status === CraftingStatus.NO_FUEL)!.t;
        const last = [...sim].reverse().find(row => row.t < Number(Object.keys(spec.refuel!)[0]) + 1 && row.status === CraftingStatus.NO_FUEL)!.t;
        expect(Math.abs(first - game[0])).toBeLessThanOrEqual(1);
        expect(Math.abs(last - game[1])).toBeLessThanOrEqual(1);
    });

    test("the spawner goes on when its output is full: it keeps working through 100 eggs, and loses the extra", () => {
        const sim = simulateMachine(scenarioOf(stops, "spawner-full-output"), caseOf("stops", "spawner-full-output"), run("stops").ticks);
        expect(new Set(sim.slice(1).map(row => row.status))).toEqual(new Set([CraftingStatus.WORKING]));
        expect(sim[sim.length - 1].finished).toBe(rowsOf(stops, "spawner-full-output")[3000].finished);
    });

    test("a furnace that takes an ore every 240 ticks starts and stops each time and burns 100 J a plate more than the work", () => {
        const spec = caseOf("stops", "furnace-fed-by-drill");
        const steps: PartStep[] = [{ set: { machine: MACHINE, item: { name: "coal", quality: "normal" }, quantity: 3 } }];
        for (let t = 0; t < 1500; t++) {
            if (t % 240 === 10) steps.push({ add: { machine: MACHINE, item: { name: "iron-ore", quality: "normal" }, quantity: 1 } });
            steps.push({ machine: { machine: MACHINE } }, { machine_tick: { machine: MACHINE } });
        }
        const remaining = (askCorePart(fuelMachineConfig(scenarioOf(stops, "furnace-fed-by-drill"), spec), steps).answers
            .filter(answer => answer !== null) as PartMachine[]).map(machine => machine.remaining! * 1e6);
        const burned = remaining[10 + 240 * 4 + 200] - remaining[10 + 240 * 3 + 200];
        expect(burned).toBeCloseTo(-(192 * 1500 + 100), 1);
    });
});

describe("a burner mining drill, on the core", () => {
    test.each(["drill-coal", "drill-wood"])("steady %s: the first tick fills the buffer, then it mines and burns a tick of energy in each tick", name => {
        const sim = simulateDrill(caseOf("steady", name), run("steady").ticks);
        expect(differences(steady, name, sim, ["heat", "progress", "output"])).toEqual([]);
    });

    test("held back by a full chest it waits with a full buffer and burns nothing, and works a whole tick when there is room", () => {
        const sim = simulateDrill(caseOf("stops", "drill-full-chest"), run("stops").ticks);
        expect(differences(stops, "drill-full-chest", sim, ["heat", "progress", "output"])).toEqual([]);
    });

    test("switched off it keeps a full buffer and its bar, and loses no 1/15 of a tick when it is switched on", () => {
        const sim = simulateDrill(caseOf("stops", "drill-disabled"), run("stops").ticks);
        expect(differences(stops, "drill-disabled", sim, ["heat", "progress", "output"])).toEqual([]);
    });
});
