import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { loadConfigFromFile } from "../../config/loader";
import { config_paths } from "../../config/config-paths";
import { withPlanningPeriod } from "../../config/planning-period";
import { withoutOutsideSupply } from "../../config/outside-supply";
import type { Config } from "../../config/schema";
import { generateClockAlternatives } from "../alternatives/alternatives";
import * as verdict from "../assessment/verdict";
import { planClockAlternatives, runClockAlternativeTask } from "../alternatives/alternatives-plan";
import { runAlternativeOf } from "../alternatives/alternatives-run-one";
import { type AlternativeDefinition, type ClockAlternativeRun, type ClockAlternativesPlan } from "../alternatives/alternatives-types";
import { timeStudyWindowsClock } from "../candidates/time-study-windows";
import { madeUnderConfirmationCut, withConfirmationCut, type ConfirmationCutEvent } from "./confirmation-cut";
import { withBuildFeeders } from "../shared-lanes/copies-verdict";
import { quiet } from "../generate-blueprint-test-helpers";
import { stableClockOnOffer } from "../search";
import type { NotMadeClock } from "../explain/why-not-stable";
import { leaveOutBackwardScheduling, withoutBackwardScheduling } from "../../../tests/crafting/backward-scheduling-test-helpers";

// these tests are of the strategies that run before it
leaveOutBackwardScheduling();

const options = { logger: quiet };

/**
 * A build's search tasks as the site's coordinator sends them: the plan, the tasks that run on every build, then each search
 * with the stable clock on offer when the searches start and the assessed signatures of the runs before it
 */
function searchStage(config: Config) {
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
        const run = runClockAlternativeTask(config, plan.context, task_id, { ...options, onNotMade: clock => { not_made.push(clock); },
            onConfirmationCut: event => { cuts.push(event); } }, assessed, cut && incumbent !== undefined ? { incumbent, stable_signatures: stable } : undefined);
        return { run, not_made, cuts };
    };
    return { incumbent, search };
}

/** A sample with other hands: `outputs` for the inserters that take from a machine, `inputs` for the others */
async function withHands(key: keyof typeof config_paths, outputs: number, inputs: number): Promise<Config> {
    const config = structuredClone(await loadConfigFromFile(config_paths[key]));
    for (const inserter of config.inserters) inserter.stack_size = inserter.source.type === "machine" ? outputs : inputs;
    return config;
}

const listedCuts = (run: ClockAlternativeRun | null) => [run, ...(run?.also ?? [])]
    .flatMap(it => it?.alternatives ?? []).filter(it => it.result.stability_check.as_built?.confirmation_cut !== undefined);

/** Time-Study Windows' cut confirmation is made again in full where its recovery was cached, and where the clock was assessed before */
function expectRedoneWhereKnown(given: Config, incumbent: NonNullable<ReturnType<typeof stableClockOnOffer>>) {
    const config = withoutOutsideSupply(given);
    const definition: AlternativeDefinition = {
        id: "derived", label: "Time-Study Windows", description: "", strategy: "time_study_windows",
        run: () => timeStudyWindowsClock({ ...config, overrides: { ...config.overrides, derive_clock_windows: false } }, options, "always"),
    };
    const context = { maker: definition.id, incumbent: incumbent };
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
            const result = madeUnderConfirmationCut({ ...context, onCut: event => { cuts.push(event); } }, () => {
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
}

// an electronic circuit assembler with hands of 12 and 6: Time-Study Windows and Phase-Shifted Batch are stable, with more wake-ups than Euclidean Swings
describe("a search task sent the stable clock on offer when the searches start", () => {
    let given: Config;
    let stage: ReturnType<typeof searchStage>;
    beforeAll(async () => {
        given = await withHands("ELECTRONIC_CIRCUIT_LONG_HANDED", 6, 12);
        stage = searchStage(given);
    }, 600_000);
    afterEach(() => { vi.restoreAllMocks(); });
    /**
     * Every clock that gets back from its losses counts as one that did so on sampled counter bins. Rocket fuel 60 with
     * input hands of 12 has the clock that really does (below).
     */
    const sampleEveryRecovery = () => vi.spyOn(verdict, "needsSampledCounterRecovery").mockImplementation(it => it != null);

    it("cuts its confirmations against it and lists the clock with the cut, where every clock it lists is stable", () => {
        expect(stage.incumbent).toMatchObject({ id: "euclidean_swings" });
        const cut = stage.search("shifted-swings", true);
        expect(cut.cuts.length).toBeGreaterThan(0);
        expect(cut.cuts.every(it => it.maker === "shifted-swings" && it.incumbent_id === "euclidean_swings" && it.redone === undefined)).toBe(true);
        expect(listedCuts(cut.run).length).toBeGreaterThan(0);
        // with none sent, nothing is cut
        const uncut = stage.search("shifted-swings", false);
        expect(uncut.cuts).toEqual([]);
        expect(listedCuts(uncut.run)).toEqual([]);
    }, 600_000);

    it("runs Time-Study Windows again when a shortened confirmation needs sampled recovery", () => {
        // without that need the cut is kept
        const kept = stage.search("derived", true);
        expect(kept.cuts.some(it => it.redone === true)).toBe(false);
        expect(listedCuts(kept.run)).toHaveLength(1);
        sampleEveryRecovery();
        const cut = stage.search("derived", true);
        expect(cut.cuts.length).toBeGreaterThan(0);
        expect(cut.cuts.every(it => it.redone === true)).toBe(true);
        const uncut = stage.search("derived", false);
        expect(cut.run).toEqual(uncut.run);
        expect(cut.not_made).toEqual(uncut.not_made);
        expect(listedCuts(cut.run)).toEqual([]);
    }, 600_000);

    it("redoes shortened confirmation when recovery was cached or the clock is already assessed", () => {
        sampleEveryRecovery();
        expectRedoneWhereKnown(given, stage.incumbent!);
    }, 600_000);
});

// with the sample's own hands of 16, its output is back at the same count every window cycle, and nothing is sampled
it("redoes them on rocket fuel 60 with input hands of 12, whose clock really needs sampled recovery", async () => {
    const given = await withHands("ROCKET_FUEL_60", 16, 12);
    const { primary } = planClockAlternatives(given, options);
    const incumbent = stableClockOnOffer([primary], it => it.ranking);
    expect(incumbent).toMatchObject({ id: "takt_batches_observed" });
    expectRedoneWhereKnown(given, incumbent!);
}, 600_000);

describe("Node's generation of a build whose searches start with no stable clock on offer", () => {
    it("cuts no search against a clock another search of the same stage made", async () => {
        // the bulk gear wheel sample with hands of 7 plates and 4 gears: no clock is stable before the searches. Time-Study Windows, the
        // first, makes a stable clock with 19.3 wake-ups a minute, and the moved output swing one with 21.4: it would be cut against it
        const cuts: ConfirmationCutEvent[] = [];
        const { alternatives } = generateClockAlternatives(await withHands("IRON_GEAR_WHEEL_BULK", 4, 7), { ...options, onConfirmationCut: event => { cuts.push(event); } });
        const stable = new Map(alternatives.filter(it => it.verdict === "stable").map(it => [it.maker, it.assessment.wake_ups_per_minute!]));
        expect([...stable.keys()].sort()).toEqual(["derived", "uneven-output"]);
        expect(stable.get("uneven-output")).toBeGreaterThan(stable.get("derived")!);
        expect(cuts).toEqual([]);
        expect(alternatives.filter(it => it.result.stability_check.as_built?.confirmation_cut !== undefined)).toEqual([]);
    });
});

describe("Node's generation of a build whose searches start with no stable clock on offer (metallurgic science 45)", () => {
    const cuts: ConfirmationCutEvent[] = [];
    let generated: ReturnType<typeof generateClockAlternatives>;
    beforeAll(async () => {
        withoutBackwardScheduling();
        // the planner's period of five cycles, which the sample pinned before the pin was retired: no clock its searches start with holds
        const config = withPlanningPeriod(await loadConfigFromFile(config_paths.METALLURGIC_SCIENCE_45), 5);
        generated = generateClockAlternatives(config, { ...options, onConfirmationCut: event => { cuts.push(event); } });
    }, 600_000);

    it("cuts no search against a clock another search of the same stage made", () => {
        expect(cuts).toEqual([]);
        expect(generated.alternatives.filter(it => it.result.stability_check.as_built?.confirmation_cut !== undefined)).toEqual([]);
    });

    it("selects observed windows that repeat a state in the long run", () => {
        // the game makes 480 and every eighth window cycle 496, 100% of the target over 38 window cycles. The long run repeats a
        // state once the keys hold the craft underway and the productivity bars to a billionth of a craft: the bars' rounding
        // drift, which a payout never resets, kept the full doubles of one window cycle from equalling those of a later one
        expect(generated.alternatives[generated.selected_index].result.stability_check.as_built?.long_run_proven).toBe(true);
    });

    it("lists 1-swing and 2-swing subtick clocks that do not hold the expected output", () => {
        for (const swings of ["1 output swing", "2 output swings"]) {
            const clock = generated.alternatives.find(it => it.label === `Takt Batches: ${swings} in a row, subtick clock`);
            expect(clock?.ranking.holds_expected_output).toBe(false);
        }
    });
});
