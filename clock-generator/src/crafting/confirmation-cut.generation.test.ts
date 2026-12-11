import { createHash } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { loadConfigFromFile } from "../config/loader";
import { ConfigPaths } from "../config/config-paths";
import { withoutOutsideSupply } from "../config/outside-supply";
import type { Config } from "../config/schema";
import { planClockAlternatives, runAlternativeOf, runClockAlternativeTask, type AlternativeDefinition, type ClockAlternativeRun,
    type ClockAlternativesPlan } from "./alternatives";
import { timeStudyWindowsClock } from "./candidates/time-study-windows";
import { clockIdentity } from "./clock-identity";
import { madeUnderConfirmationCut, withConfirmationCut, type ConfirmationCutEvent } from "./confirmation-cut";
import { withBuildFeeders } from "./copies-verdict";
import { generateClockAlternatives } from "./generate-blueprint";
import { quiet } from "./generate-blueprint-test-helpers";
import { stableClockOnOffer } from "./rank";
import type { NotMadeClock } from "./why-not-stable";

const options = { logger: quiet };

/**
 * A build's search tasks as the site's coordinator sends them: the plan, the tasks that run on every build, then each search
 * with the stable clock on offer when the searches start and the assessed signatures of the runs before it
 */
async function searchStage(key: keyof typeof ConfigPaths) {
    const config: Config = await loadConfigFromFile(ConfigPaths[key]);
    let primary = "";
    const plan: ClockAlternativesPlan = planClockAlternatives(config, options, (_context, _tasks, signature) => { primary = signature ?? ""; });
    const runs: (ClockAlternativeRun | null)[] = [plan.primary];
    for (const task of plan.tasks.filter(it => !it.only_when_needed && it.coordinated_sources !== true && it.explored !== true)) {
        runs.push(runClockAlternativeTask(config, plan.context, task.id, options, [primary]));
    }
    const incumbent = stableClockOnOffer(runs, it => it.ranking);
    const assessed = [...new Set([primary, ...runs.flatMap(run => run?.alternatives.length ? [run.signature] : [])])];
    const stable = runs.flatMap(run => run !== null && run.alternatives.length > 0
        && [run, ...(run.also ?? [])].every(it => it.alternatives.every(alternative => alternative.verdict === "stable")) ? [run.signature] : []);
    /** One search task, with the incumbent or with none: its run, its clocks not made and its cuts */
    const search = (task_id: string, cut: boolean) => {
        const not_made: NotMadeClock[] = [];
        const cuts: ConfirmationCutEvent[] = [];
        const run = runClockAlternativeTask(config, plan.context, task_id, { ...options, on_not_made: clock => { not_made.push(clock); },
            on_confirmation_cut: event => { cuts.push(event); } }, assessed, cut && incumbent !== undefined ? { incumbent, stable_signatures: stable } : undefined);
        return { run, not_made, cuts };
    };
    return { incumbent, search };
}

const listedCuts = (run: ClockAlternativeRun | null) => [run, ...(run?.also ?? [])]
    .flatMap(it => it?.alternatives ?? []).filter(it => it.result.stability_check.as_built?.confirmation_cut !== undefined);

it("fully confirms Time-Study Windows when its shortened check needs sampled counter recovery (rocket fuel 60)", async () => {
    const config = await loadConfigFromFile(ConfigPaths.ROCKET_FUEL_60);
    const cuts: ConfirmationCutEvent[] = [];
    const generated = generateClockAlternatives(config, { ...options, on_confirmation_cut: event => { cuts.push(event); } });
    const alternative = generated.alternatives.find(it => it.id === "time_study_windows")!;
    const { result } = alternative;
    expect({
        clock: createHash("sha256").update(JSON.stringify(clockIdentity(result.subtick ?? result))).digest("hex"),
        checked_starts: result.stability_check.as_built?.start_phases_checked,
        verdict: alternative.verdict,
        recovery: alternative.assessment.disturbance_trial?.recovered_after_window_cycles,
    }).toEqual({
        clock: "47f6531883fb8e97fa73cb5e6633830d4e943cba5cd8611baad10c28f5b58539",
        checked_starts: 112,
        verdict: "stable",
        recovery: 9,
    });
    expect(result.stability_check.as_built?.confirmation_cut).toBeUndefined();
    expect(cuts).toContainEqual(expect.objectContaining({ maker: "derived", redone: true }));
    const full = generateClockAlternatives(config, { ...options, confirmation_cut: false });
    expect(alternative).toEqual(full.alternatives.find(it => it.id === "time_study_windows"));
}, 600_000);

describe("a search task sent the stable clock on offer when the searches start (rocket fuel 60)", () => {
    let stage: Awaited<ReturnType<typeof searchStage>>;
    beforeAll(async () => { stage = await searchStage("ROCKET_FUEL_60"); }, 600_000);

    it("cuts its confirmations against it and lists the clock with the cut, where every clock it lists is stable", () => {
        expect(stage.incumbent).toMatchObject({ id: "takt_batches_observed" });
        const cut = stage.search("shifted-swings", true);
        expect(cut.cuts.length).toBeGreaterThan(0);
        expect(cut.cuts.every(it => it.maker === "shifted-swings" && it.incumbent_id === "takt_batches_observed" && it.redone === undefined)).toBe(true);
        expect(listedCuts(cut.run).length).toBeGreaterThan(0);
        // with none sent, nothing is cut
        const uncut = stage.search("shifted-swings", false);
        expect(uncut.cuts).toEqual([]);
        expect(listedCuts(uncut.run)).toEqual([]);
    }, 600_000);

    it("runs Time-Study Windows again when a shortened confirmation needs sampled recovery", () => {
        const cut = stage.search("derived", true);
        expect(cut.cuts.length).toBeGreaterThan(0);
        expect(cut.cuts.every(it => it.redone === true)).toBe(true);
        const uncut = stage.search("derived", false);
        expect(cut.run).toEqual(uncut.run);
        expect(cut.not_made).toEqual(uncut.not_made);
        expect(listedCuts(cut.run)).toEqual([]);
    }, 600_000);

    it("redoes shortened confirmation when recovery was cached or the clock is already assessed", async () => {
        const given = await loadConfigFromFile(ConfigPaths.ROCKET_FUEL_60);
        const config = withoutOutsideSupply(given);
        const definition: AlternativeDefinition = {
            id: "derived", label: "Time-Study Windows", description: "", strategy: "time_study_windows",
            run: () => timeStudyWindowsClock({ ...config, overrides: { ...config.overrides, derive_clock_windows: false } }, options, "always"),
        };
        const context = { maker: definition.id, incumbent: stage.incumbent! };
        withBuildFeeders(given, () => {
            const cache = new Map();
            const shortened = withConfirmationCut(context, () =>
                runAlternativeOf(definition, config, quiet, undefined, undefined, cache))!;
            expect(listedCuts(shortened)).toHaveLength(1);
            expect(shortened.alternatives[0]?.verdict).toBe("stable");
            expect(cache.has(shortened.signature)).toBe(true);

            for (const assessed of [undefined, new Set([shortened.signature])]) {
                const cuts: ConfirmationCutEvent[] = [];
                const runs: (ClockAlternativeRun | null)[] = [];
                const result = madeUnderConfirmationCut({ ...context, on_cut: event => { cuts.push(event); } }, () => {
                    const run = runAlternativeOf(definition, config, quiet, undefined, assessed, assessed === undefined ? cache : undefined);
                    runs.push(run);
                    return { run, keep: () => {} };
                }, assessed);
                expect(runs[0]?.signature).toBe(shortened.signature);
                if (assessed !== undefined) expect(runs[0]?.merged_away).toEqual({ holds: true });
                expect(cuts).toContainEqual(expect.objectContaining({ redone: true }));
                expect(result?.alternatives[0]?.result.stability_check.as_built?.start_phases_checked).toBe(112);
            }
        });
    }, 600_000);
});

describe("Node's generation of a build whose searches start with no stable clock on offer (metallurgic science 45)", () => {
    it("cuts no search against a clock another search of the same stage made", async () => {
        const config = await loadConfigFromFile(ConfigPaths.METALLURGIC_SCIENCE_45);
        const cuts: ConfirmationCutEvent[] = [];
        const generated = generateClockAlternatives(config, { ...options, on_confirmation_cut: event => { cuts.push(event); } });
        expect(cuts).toEqual([]);
        expect(generated.alternatives.filter(it => it.result.stability_check.as_built?.confirmation_cut !== undefined)).toEqual([]);
    }, 600_000);
});
