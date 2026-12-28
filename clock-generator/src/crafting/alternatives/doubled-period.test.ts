import { describe, expect, it } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { planningPeriodOf } from "../../config/planning-period";
import { doubledPeriodOf } from "./doubled-period";

describe("the period doubled where inserters bring different items into one container", () => {
    it("is twice the 12 output cycles in which the steel wagon's inserters swing whole hands", async () => {
        const doubled = doubledPeriodOf(await loadConfigFromFile(config_paths.STEEL_PLATE_26_WAGON_CHEST));
        expect(doubled?.cycles).toBe(24);
        expect(planningPeriodOf(doubled!.config)).toBe(24);
        expect(doubled!.config.overrides?.terminal_swing_count).toBe(1);
    });

    it("is not made where one item goes into the container", async () => {
        expect(doubledPeriodOf(await loadConfigFromFile(config_paths.IRON_PLATE_80_CAR_CHEST))).toBeUndefined();
    });
});
