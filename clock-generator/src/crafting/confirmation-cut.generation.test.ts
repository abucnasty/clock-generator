import { beforeAll, describe, expect, it } from "vitest";
import { loadConfigFromFile } from "../config/loader";
import { ConfigPaths } from "../config/config-paths";
import type { Config } from "../config/schema";
import { planClockAlternatives, runClockAlternativeTask, type ClockAlternativeRun, type ClockAlternativesPlan } from "./alternatives";
import type { ConfirmationCutEvent } from "./confirmation-cut";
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

    it("runs again without the cut where its cut run lists a clock that is not stable: the run and clocks not made are the uncut task's", () => {
        const cut = stage.search("derived", true);
        expect(cut.cuts.length).toBeGreaterThan(0);
        expect(cut.cuts.every(it => it.redone === true)).toBe(true);
        const uncut = stage.search("derived", false);
        expect(cut.run).toEqual(uncut.run);
        expect(cut.not_made).toEqual(uncut.not_made);
        expect(listedCuts(cut.run)).toEqual([]);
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
