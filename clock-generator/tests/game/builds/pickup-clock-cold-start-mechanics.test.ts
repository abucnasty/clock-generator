import {describe, expect, test} from "vitest";
import {readControls} from "./clock-controls";
import {cold_start as controls} from "./pickup-clock-cold-start-runs";

/**
 * The clocked cold starts (`pickup-clock-start-controls.json`, `cold_start`: the turbo runs, each recorded from placement until
 * the plant has made its target over a minute and a minute more), checked as records. The simulator's run of each and the clock its
 * windows build are in tests/core/replays/pickup-clock-cold-start-mechanics.test.ts. That the generator's selection still makes that clock is checked on the runs
 * started at the window cycle's beginning against the record (clock-controls.test.ts).
 */

const names = Object.keys(controls.runs);
const recorded_cases = [
    ...names.map(name => ({name, run: controls.runs[name]})),
    ...Object.entries(controls.historical_runs ?? {}).map(([name, run]) => ({name: `historical ${name}`, run})),
];

describe("the cold-start controls state themselves", () => {
    const pins = readControls("pickup-clock-controls.json").cases;
    const side_runs = names.filter(name => !controls.runs[name].case.startsWith("over-hood-"));

    test("the matrix is 12 runs of the turbo side pickup fixtures, and 3 more decide the rule that a clock's first two ticks are dark", () => {
        expect(names).toHaveLength(15);
        expect(side_runs.filter(name => name === controls.runs[name].case)).toHaveLength(12);
        expect(names.filter(name => controls.runs[name].rotate !== 0 || controls.runs[name].decider_order !== "built"
            || controls.runs[name].case.startsWith("over-hood-") || name !== controls.runs[name].case)).toHaveLength(3);
    });

    test.each(names)("%s: names a clock of the controls, with a lane phase only where the supply moves", name => {
        const run = controls.runs[name];
        expect(controls.clocks[run.clock], "the clock the run was recorded on").toBeDefined();
        // from placement to steady state and a minute more, never over the cap
        expect(run.ticks).toBe(run.steady + 3600);
        expect(run.output).toHaveLength(Math.ceil((run.ticks - controls.frame_offset) / controls.clocks[run.clock].period));
        expect(run.pickups).toHaveLength(run.output.length);
        const moving = run.case.includes("-moving-");
        expect({native: run.native_phases !== null, model: run.model_phases !== null}).toEqual({native: moving, model: moving});
    });

    test("every clock of the controls is the clock of some run, and was recorded as it is pinned", () => {
        const used = new Set(recorded_cases.map(({run}) => run.clock));
        for (const [id, clock] of Object.entries(controls.clocks)) {
            expect(used.has(id), `${id} is the clock of no run`).toBe(true);
            expect(clock.recorded_clock_sha256, id).toBe(clock.clock_sha256);
        }
    });

    // A run started at the window cycle's beginning (rotate 0) on a clock built in the game's order is on the selection of its
    // config, which pickup-clock-controls.json pins for the near lane 1 fixture and the generation test checks.
    const on_the_selection = side_runs.filter(name => controls.runs[name].rotate === 0 && controls.runs[name].decider_order === "built");
    test.each(on_the_selection)("%s: the clock is the pinned selection of its fixture", name => {
        const run = controls.runs[name];
        const fixture = `electromagnetic-${run.case.replace(/-l[12]$/, "")}`;
        const pin = pins[fixture]?.generation;
        expect(controls.clocks[run.clock].clock_sha256).toBe(pin!.clock_sha256);
    });
});
