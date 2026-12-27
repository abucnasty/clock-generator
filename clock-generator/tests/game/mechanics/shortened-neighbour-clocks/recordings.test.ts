import path from "node:path";
import {describe, expect, test} from "vitest";
import {readCommittedJson} from "../../../committed-data.cjs";
import {type ClockControl, type NativeRunSummary, readControls, runHolds} from "../../builds/clock-controls";
import {assertHolds, type OreVoiderRun} from "../../builds/iron-ore-voider-400-clock-fixtures";
import {scaffold_clock_pins} from "../../builds/scaffold-recordings-clock-pins";
import {CLOCKS} from "./runs";
import {scaffoldProblems, type ScaffoldOutput, type SteadyReport} from "./scaffold-limits";

const recorded = <T>(name: string) => readCommittedJson(path.join(__dirname, "recordings", `${name}.json.zst`)) as T;
const controlOf = (file: string, name: string) => readControls(file).cases[name];

interface MissingRecording {
    verdict: object;
    controls_entry: ClockControl;
}

/** `cycles`: the window cycles judged before the first loss, and as many after the last one */
describe.each([
    {name: "military-science", entry: "military-science-240", clock: CLOCKS["config-MILITARY_SCIENCE_240"], copies: 5, cycles: 45},
    {name: "logistic-science", entry: "logistic-science-240-direct-insert", clock: CLOCKS["config-LOGISTIC_SCIENCE_240_DIRECT_INSERT"], copies: 1, cycles: 6},
    {name: "rocket-fuel", entry: "rocket-fuel-60-jelly-hands-15-backed-up", clock: CLOCKS["variants-ROCKET_FUEL_60_JELLY_HANDS_15_BACKED_UP"], copies: 1, cycles: 56},
    {name: "rocket-fuel-nutrients", entry: "rocket-fuel-60-jelly-hands-15-backed-up-nutrients", clock: CLOCKS["variants-ROCKET_FUEL_60_JELLY_HANDS_15_BACKED_UP"], copies: 1, cycles: 56},
])("$name", ({name, entry, clock, copies, cycles}) => {
    const {verdict, controls_entry} = recorded<MissingRecording>(name);
    test("every copy makes its items in each window cycle before the losses and after them", () => {
        expect(verdict).toMatchObject({clock, result: "holds", holds: true, per_copy: Array.from({length: copies}, () => ({
            window_cycles_judged: cycles, window_cycles_short: [], window_cycles_after_the_losses: cycles, window_cycles_short_after_the_losses: [],
        }))});
    });
    test("the controls hold this run", () => {
        const kept = controlOf("missing-recordings-clock-controls.json", entry);
        expect(kept.native).toEqual(controls_entry.native);
        expect(kept.generation).toEqual(controls_entry.generation);
    });
});

test.each([
    {name: "processing-unit", file: "processing-unit-80-circuit-export-clock-controls.json", entries: ["generated-as-is", "generated-backed-up"], clock: CLOCKS["config-PROCESSING_UNIT_80_CIRCUIT_EXPORT"]},
    {name: "lithium-plate", file: "lithium-plate-80-silo-chest-clock-controls.json", entries: ["lithium-silo-selected-staged"], clock: CLOCKS["config-LITHIUM_PLATE_80_SILO_CHEST"]},
])("$name: the clock holds and recovers from each loss, and the controls hold this run", ({name, file, entries, clock}) => {
    const run = recorded<{summary: NativeRunSummary; "generated-clock": Record<"clockSha256", string>}>(name);
    expect(run["generated-clock"].clockSha256).toBe(clock);
    expect(runHolds(run.summary)).toBe(true);
    for (const entry of entries) expect(controlOf(file, entry)).toMatchObject({native: run.summary, recorded: {clock_sha256: clock}});
});

test("ore-voider: the clock holds, the car is never full, and the controls hold this run", () => {
    const run = recorded<{summary: OreVoiderRun; clock: {sha256: string}}>("ore-voider"), clock = CLOCKS["config-IRON_ORE_VOIDER_400_OVERBEACONED"];
    expect(run.clock.sha256).toBe(clock);
    assertHolds(run.summary);
    expect(controlOf("iron-ore-voider-400-clock-controls.json", "ore-voider-overbeaconed")).toMatchObject({native: run.summary, recorded: {clock_sha256: clock}});
});

test("military-science-scaffold: each copy, each row and the build make their items in each window cycle", () => {
    const {report, output} = recorded<{report: SteadyReport; output: ScaffoldOutput}>("military-science-scaffold"), clock = CLOCKS["config-MILITARY_SCIENCE_240"];
    expect(output).toMatchObject({clock_sha256: clock, period: 80, target: {copy: 64, build: 320, copies: 5}});
    expect(output.cycles).toHaveLength(45);
    expect(scaffoldProblems(report, output)).toEqual([]);
    expect(scaffold_clock_pins["military science with grenades (five mirrored pairs)"].clock_sha256).toBe(clock);
});
