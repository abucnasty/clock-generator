import { describe, expect, it, vi } from "vitest";
import { generateClockAlternatives } from "./generate-blueprint";
import { loadConfigFromFile } from "../config/loader";
import { config_paths } from "../config/config-paths";
import { FeasibilityError } from "../config/errors";
import * as coverage from "../config/inserter-coverage-validator";
import { quiet } from "./generate-blueprint-test-helpers";
import { capturePreflightRefusal } from "../../tests/crafting/plan/preflight-test-helpers";
import { checkShortPeriodPreflight, runBuild, withSharedRunPreflight } from "./plan/unclocked-run";

describe("why a build is refused", () => {
    // a hand of 2 every 8 ticks takes at most 15 packs a second out of a copy (the simulator's inserter, free-running, moves
    // exactly that), under the 21.82 a copy of the target: the feasibility pass refuses it before any clock is tried
    it("is not reached where the inserters' hands are too small for the target: the build is refused before any clock", async () => {
        const sample = await loadConfigFromFile(config_paths.LOGISTIC_SCIENCE_240);
        const config = { ...sample, inserters: sample.inserters.map(inserter => ({ ...inserter, stack_size: 2 })) };
        expect(() => generateClockAlternatives(config, { logger: quiet })).toThrow(FeasibilityError);
        expect(() => generateClockAlternatives(config, { logger: quiet })).toThrow("Inserter 2 can take at most 15 a second of logistic science "
            + "pack out of the build (1 hand of 2 every 8 ticks), and the target is 21.82 a second.");
    });

    it("reports the same refusal before simulation", async () => {
        const sample = await loadConfigFromFile(config_paths.LOGISTIC_SCIENCE_240);
        const config = { ...sample, inserters: sample.inserters.map(inserter => ({ ...inserter, stack_size: 2 })) };
        const ordinary_refusal = (() => { try { generateClockAlternatives(config, { logger: quiet }); } catch (error) { return error; } })();
        const { error, asked } = capturePreflightRefusal(() => generateClockAlternatives(config, { logger: quiet }));
        expect(error).toBeInstanceOf(FeasibilityError);
        expect(error).toEqual(ordinary_refusal);
        expect(asked).toEqual([]);
    });

    it("reuses the ordinary warm preflight for the same short plan build", async () => {
        const config = await loadConfigFromFile(config_paths.LOGISTIC_SCIENCE_240);
        const checked = vi.spyOn(coverage, "assertInserterCoverage");
        try {
            withSharedRunPreflight(() => {
                runBuild({ ...config, overrides: { ...config.overrides, derive_clock_windows: false } }, { logger: quiet });
                checkShortPeriodPreflight(config, quiet);
            });
            expect(checked).toHaveBeenCalledTimes(1);

            const smaller_hands = { ...config, inserters: config.inserters.map(arm => ({ ...arm, stack_size: 2 })) };
            withSharedRunPreflight(() => {
                runBuild(config, { logger: quiet });
                const { error, asked } = capturePreflightRefusal(() => checkShortPeriodPreflight(smaller_hands, quiet));
                expect(error).toBeInstanceOf(FeasibilityError);
                expect(asked).toEqual([]);
            });
        } finally {
            checked.mockRestore();
        }
    });
});
