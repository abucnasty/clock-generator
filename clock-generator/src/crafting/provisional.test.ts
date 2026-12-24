import { afterEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../config";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { openNativeSession } from "../node";
import { generateClockAlternatives } from "./alternatives";
import { runAlternativeOf } from "./alternatives-run-one";
import type { ClockAlternative } from "./alternatives-types";
import { verifiedPrimitiveRoundRobinPollingClock } from "./candidates/round-robin-polling-primitive-verified";
import { quiet } from "./generate-blueprint-test-helpers";
import { windowMap } from "./installation";
import { currentRunBackend } from "./plan/run-backend";
import { withRunMemo } from "./plan/run-memo";
import { LOSSES_NOT_TRIED, withLossMode } from "./provisional";
import * as copies from "./copies-verdict";
import * as trial from "./trial";
import { runAsBuiltCheck } from "./trial-as-built";
import { AS_BUILT_START_PHASES } from "./trial-core";

afterEach(() => { vi.restoreAllMocks(); });

const startsOf = (clock: ClockAlternative) => clock.result.stability_check.as_built!.start_phases_checked;

describe("a generation that takes its clocks to hold while it searches", () => {
    it.each(["LOGISTIC_SCIENCE_240", "IRON_GEAR_WHEEL_BULK", "PROCESSING_UNIT_15_CHEST_FED", "STONE_BRICK_120_DRILL_DIRECT_INSERT"] as const)(
        "really tries the one it selects, and says of every other stable one that it was not tried: %s", async name => {
            const config = await loadConfigFromFile(config_paths[name]);
            const generated = generateClockAlternatives(config, { logger: quiet });
            const selected = generated.alternatives[generated.selected_index];
            expect(selected.verdict).toBe("stable");
            expect(selected.assessment.disturbance_trial).toMatchObject({ survives: true });
            expect(startsOf(selected)).toBeGreaterThanOrEqual(AS_BUILT_START_PHASES);
            for (const { assessment } of generated.alternatives) expect(assessment.disturbance_trial?.assumed).toBeUndefined();
            // tried by itself, with nothing taken to pass, the selected clock is stable too
            const { assumed, ...again } = trial.disturbanceTrialVerdictOf(config, selected.result, quiet, undefined, "throw").disturbance_trial!;
            expect(assumed).toBeUndefined();
            expect(again.survives).toBe(true);
            for (const clock of generated.alternatives) {
                if (clock === selected || clock.assessment.disturbance_trial !== null || !clock.assessment.holds) continue;
                expect(clock.assessment.disturbance_trial_not_tried).toBe(LOSSES_NOT_TRIED);
                expect(startsOf(clock)).toBe(1);
            }
        }, 120_000);

    it("tries a Round-Robin Polling clock of a shorter window cycle itself, whose maker only took it to get back", async () => {
        const sample = await loadConfigFromFile(config_paths.ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED);
        const config = { ...sample, overrides: undefined, inserters: sample.inserters.map(inserter => ({ ...inserter, overrides: undefined })) } as Config;
        withRunMemo(() => {
            const { clock } = withLossMode("assume", () => verifiedPrimitiveRoundRobinPollingClock(config, { verify_as_built: true, logger: quiet }, 602));
            const copiesTried = vi.spyOn(copies, "verdictWithCopies");
            const run = withLossMode("run", () => runAlternativeOf({ id: "primitive-grouped", label: "", description: "",
                strategy: "round_robin_polling", run: () => clock! }, config, quiet))!;
            expect(copiesTried).toHaveBeenCalled();
            const { disturbance_trial, holds } = run.alternatives[0].assessment;
            expect(holds).toBe(true);
            expect(disturbance_trial).toMatchObject({ survives: true, on_copies: { survives: true } });
            expect(disturbance_trial).not.toHaveProperty("assumed");
        });
    }, 120_000);
});

describe("the warm-up of the start phases of a check", () => {
    /** The runs a check of the selected clock asks for, and how many of them may end their warm-up at the output */
    async function runsOf(through: Parameters<typeof runAsBuiltCheck>[11], start_phases = AS_BUILT_START_PHASES) {
        const config = await loadConfigFromFile(config_paths.LOGISTIC_SCIENCE_240);
        const generated = generateClockAlternatives(config, { logger: quiet });
        const { result } = generated.alternatives[generated.selected_index];
        const close = openNativeSession();
        const backend = currentRunBackend()!, original = backend.core;
        let all = 0, short = 0;
        backend.core = { run: request => {
            const { kind, options } = JSON.parse(request);
            if (kind === "held_series") return original.run(request);
            all++;
            if (JSON.parse(options).warm_up_to_output !== undefined) short++;
            return original.run(request);
        } };
        try {
            const run = runAsBuiltCheck({ ...config, overrides: { ...config.overrides, derive_clock_windows: false } }, windowMap(result.clock_windows),
                result.simulation_duration.ticks, quiet, AS_BUILT_START_PHASES, undefined, undefined, undefined, false, "loop-windows", {}, through as "starts");
            expect(run.check).toMatchObject({ holds: true, start_phases_checked: start_phases });
        } finally {
            backend.core = original;
            close();
        }
        expect(all).toBeGreaterThan(start_phases);
        return short;
    }

    it("is whole for the dozen a clock is confirmed from, also where the check can stop at the wake-ups", async () => {
        expect(await runsOf("starts")).toBe(0);
        expect(await runsOf((() => false) as never)).toBe(0);
        // a screen takes the aligned start and two shifted ones, which alone may end their warm-up early
        expect(await runsOf(Object.assign(() => false, { screens: true }) as never, 3)).toBe(2);
    }, 120_000);
});
