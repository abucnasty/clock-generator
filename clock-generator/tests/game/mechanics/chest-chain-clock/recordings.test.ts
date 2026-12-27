import path from "node:path";
import {expect, test} from "vitest";
import {readCommittedJson} from "../../../committed-data.cjs";
import {type ClockControl, readControls} from "../../builds/clock-controls";
import {HAND, LONG_RUNS, PERIOD, cyclesOf, enableDelay, missesOf, setupProblems, type WindowTicks} from "../../builds/productivity-module-80-chest-chain-long-run";
import {type LongRunColumns, longRunOf} from "./columns";

const {alternative, clock_sha256, cycles: length} = LONG_RUNS.checked_steps;

interface KeptLongRun {
    clock: {alternative: string; clock_sha256: string; windows: Record<string, {start_inclusive: number; end_inclusive: number}[]>};
    run: LongRunColumns;
}

interface Losses {
    verdict: object;
    controls_entry: ClockControl;
}

const recorded = <T>(name: string) => readCommittedJson(path.join(__dirname, "recordings", `${name}.json.zst`)) as T;

test("the clock puts out a hand in every one of 400 window cycles", () => {
    const {clock, run: columns} = recorded<KeptLongRun>("long-run");
    expect(clock).toMatchObject({alternative, clock_sha256});
    const windows: WindowTicks = new Map(Object.entries(clock.windows).map(([id, ranges]) => [Number(id.split(":")[1]),
        new Set(ranges.flatMap(({start_inclusive, end_inclusive}) => Array.from({length: end_inclusive - start_inclusive + 1}, (_, i) => start_inclusive + i)))]));
    const run = longRunOf(columns);
    expect(setupProblems(run, length * PERIOD)).toEqual([]);
    expect(enableDelay(run, windows)).toBe(3);
    const cycles = cyclesOf(run);
    expect(cycles).toHaveLength(length);
    expect(missesOf(cycles)).toEqual({misses: [], short: 0});
    expect(cycles.slice(10).filter(({output}) => output !== HAND)).toEqual([]);
});

test("the clock holds before the three losses and after them", () => {
    const {verdict, controls_entry} = recorded<Losses>("losses");
    expect(verdict).toMatchObject({clock: clock_sha256, result: "holds", holds: true, per_copy: [{
        window_cycles_judged: 50, window_cycles_short: [], window_cycles_after_the_losses: 50, window_cycles_short_after_the_losses: [],
    }]});
    const kept = readControls("missing-recordings-clock-controls.json").cases["productivity-module-80-chest-chain"];
    expect(kept.native).toEqual(controls_entry.native);
    expect(kept.generation).toEqual(controls_entry.generation);
});
