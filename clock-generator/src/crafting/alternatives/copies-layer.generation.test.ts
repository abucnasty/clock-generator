/**
 * The copies step on builds that are equal copies written out one by one: what it lists beside the clocks of the whole build.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { twoFoundries } from "../../../tests/configs/foundry-takers";
import { writtenOutCopies } from "../../../tests/configs/written-out-copies";
import { config_paths } from "../../config/config-paths";
import { withConfigFormat } from "../../config/format";
import { parseConfig } from "../../config/loader";
import { outputLinesAtSetpoint } from "../../config/output-lines-at-setpoint";
import type { Config } from "../../config/schema";
import type { FactorioData } from "../../data/factorio-data-types";
import { importBlueprint } from "../../import";
import { quiet } from "../generate-blueprint-test-helpers";
import { buildRegionsOf } from "../graph/build-regions";
import { generateClockAlternatives, runCopiesLayerTask } from "./alternatives";
import type { ClockAlternativesResult } from "./alternatives-types";

afterEach(() => { vi.restoreAllMocks(); });

/** The whole build of a sample's own blueprint, every copy with rows of its own */
async function importedBuild(sample: string): Promise<Config> {
    const file = (end: string) => fs.readFileSync(sample.replace(/\.json$/, end), "utf8").trim();
    const answers = JSON.parse(file("-build.answers"));
    const data = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../resources/data-filtered.json"), "utf8")) as FactorioData;
    const build = importBlueprint(file("-build.blueprint"), answers, data);
    if (build.kind !== "build") throw new Error(build.problem);
    const { machines, inserters, belts, chests, drills, research, output_lines, output_lines_item, copy_offset } = build;
    return parseConfig(JSON.stringify(withConfigFormat({ setpoint: { ...answers.setpoint, ...(copy_offset && { copy_offset }) }, machines, inserters, belts, chests, research,
        drills: { configs: drills }, ...(output_lines && { output_lines: outputLinesAtSetpoint(output_lines, output_lines_item, answers.setpoint) }) })));
}
const step = (config: Config) => {
    const run = runCopiesLayerTask(config, { regions: buildRegionsOf(config), recommended: { id: "before", wake_ups: null, window_cycle_ticks: 1, windows: {} } }, { logger: quiet });
    return run === null ? [] : [run, ...(run.also ?? [])].flatMap(it => it.alternatives);
};

describe("the clock of one of equal copies", () => {
    it("is selected in a generation of the build where it has fewer wakeups than the clocks of the whole build", async () => {
        const { alternatives, selected_index } = generateClockAlternatives(await importedBuild(config_paths.UTILITY_SCIENCE_120), { logger: quiet });
        // before its windows are shortened, and 182.1 after it
        const made_whole = alternatives.filter(it => it.maker !== "copies-layer" && it.assessment.holds).map(it => it.assessment.wake_ups_per_minute!);
        expect(Math.min(...made_whole)).toBeGreaterThan(182);
        expect(alternatives[selected_index]).toMatchObject({ maker: "copies-layer", assessment: { holds: true, wake_ups_per_minute: 37.5 } });
    }, 120_000);

    it("is listed beside the whole build's only where it holds there: one short of the rate on the belt that all share is not", async () => {
        const config = await importedBuild(config_paths.LOGISTIC_SCIENCE_240);
        const run_one = createRequire(__filename)(path.resolve(__dirname, "../../../dist/crafting/alternatives/alternatives-run-one.js"));
        const judged = vi.spyOn(run_one, "runAlternativeOfWithModel");
        const listed = step(config);
        const on_whole = judged.mock.calls.flatMap(([, definition], at) => (definition as { id: string }).id !== "copies-layer" ? []
            : (judged.mock.results[at].value as { alternatives: ClockAlternativesResult["alternatives"] }).alternatives);
        const refused = on_whole.filter(it => it.verdict === "unstable");
        expect(refused.map(it => it.assessment.items_per_second)).toContainEqual(expect.closeTo(218.18, 2));
        expect(listed.map(it => [it.id, it.maker, it.verdict, it.assessment.wake_ups_per_minute])).toEqual([
            ["takt_batches_observed_copies", "copies-layer", "stable", 225], ["pitch_pickups_copies", "copies-layer", "stable", 675]]);
        // the kept copy's windows on every copy
        const { clock_windows, region_layer } = listed[0].result;
        expect(region_layer?.lifted).toHaveLength(config.inserters.length * 10 / 11);
        expect(new Set(Object.values(clock_windows).map(own => JSON.stringify(own))).size).toBeLessThanOrEqual(2);
    }, 120_000);

    it("can come from the repeated groups inside the copy, although a stable clock of the copy is on offer", async () => {
        const listed = step(writtenOutCopies(await twoFoundries(), 2));
        const wakeUpsOf = (id: string) => listed.find(it => it.id === id && it.verdict === "stable")?.assessment.wake_ups_per_minute;
        expect(wakeUpsOf("coordinated_sources_copies")).toBe(2580);
        expect(wakeUpsOf("coordinated_sources_region_copies")).toBe(1200);
    }, 300_000);
});
