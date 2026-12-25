import { describe, expect, it } from "vitest";
import { config_paths } from "../../../config/config-paths";
import { loadConfigFromFile } from "../../../config/loader";
import { Config } from "../../../config/schema";
import { fraction } from "../../../data-types/fraction";
import { OutputCyclePlan } from "../../sequence/cycle/output-cycle";
import { createEntityRegistryFromConfig } from "../../sequence/config-registry";
import { TargetProductionRate } from "../../generate/target-production-rate";
import { buildPlanOfConfig } from "./plan-build";
import { planOfSample } from "../../../../tests/crafting/plan/plan-test-helpers";
import { exhaustDecisionOf } from "./exhaust";

const sampleOf = async (key: keyof typeof config_paths) => await loadConfigFromFile(config_paths[key]) as Config;

describe("the result windows' decision of a target that counts an item destroyed", () => {
    it("the ore voider: 5 hands of 16 ore last 12 ticks, and the hands it gives back come out whole: whole hands, the windows not asked", async () => {
        const { plan } = await planOfSample(config_paths.IRON_ORE_VOIDER_400_EXACT_SPEED);
        expect(plan.exhaust).toMatchObject({ kind: "whole-hands", hands: 5,
            terms: { base_hands: 5, cycle_ticks: 12, whole_hands_fit: true, windows_feasible: null } });
    });

    it("a target that counts an item made has no such decision", async () => {
        expect((await planOfSample(config_paths.LOGISTIC_SCIENCE_240)).plan.exhaust).toBeNull();
    });

    it("the cycle plan made with the decision is the one made without it", async () => {
        for (const key of ["IRON_ORE_VOIDER_400_EXACT_SPEED"] as const) {
            const config = await sampleOf(key);
            const registry = createEntityRegistryFromConfig(config);
            const target = TargetProductionRate.fromConfig(config.setpoint);
            const decision = exhaustDecisionOf(target, registry, config, config.overrides ?? {});
            const given = OutputCyclePlan.create(target, registry, config, fraction(1), config.overrides ?? {}, decision);
            const made = OutputCyclePlan.create(target, registry, config, fraction(1), config.overrides ?? {});
            expect(given).toEqual(made);
        }
    });
});

describe("the plan a generation reads", () => {
    it("is made once per config object, for a target that counts an item destroyed, and its decision is the plan's", async () => {
        const config = await sampleOf("IRON_ORE_VOIDER_400_EXACT_SPEED");
        const registry = createEntityRegistryFromConfig(config);
        const plan = buildPlanOfConfig(config, registry);
        expect(buildPlanOfConfig(config, registry)).toBe(plan);
        expect(plan!.exhaust).toEqual((await planOfSample(config_paths.IRON_ORE_VOIDER_400_EXACT_SPEED)).plan.exhaust);
        // nothing reads a made target's plan yet
        const made = await sampleOf("LOGISTIC_SCIENCE_240");
        expect(buildPlanOfConfig(made, createEntityRegistryFromConfig(made))).toBeNull();
    });
});
