import { describe, expect, it } from "vitest";
import type { Config } from "../../config";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { planningPeriodOf } from "../../config/planning-period";
import { gearsThroughRing } from "../../../tests/configs/gears-through-ring";
import { doubledPeriodOf } from "./doubled-period";

const withSwings = (config: Config, terminal_swing_count: number): Config => ({ ...config, overrides: { ...config.overrides, terminal_swing_count } });

describe("the period doubled where inserters bring different items into one container", () => {
    it("is twice the 12 output cycles in which the steel wagon's inserters swing whole hands", async () => {
        const doubled = doubledPeriodOf(await loadConfigFromFile(config_paths.STEEL_PLATE_26_WAGON_CHEST));
        expect(doubled?.cycles).toBe(24);
        expect(planningPeriodOf(doubled!.config)).toBe(24);
        expect(doubled!.config.overrides?.terminal_swing_count).toBe(1);
    });

    it("keeps the count of output swings that the user asks for", async () => {
        const config = await loadConfigFromFile(config_paths.STEEL_PLATE_26_WAGON_CHEST);
        expect(doubledPeriodOf(withSwings(config, 1))?.cycles).toBe(24);
        // the plan's own period holds 6 output cycles at two swings and 4 at three
        expect(doubledPeriodOf(withSwings(config, 2))).toMatchObject({ cycles: 12, swings: 2 });
        expect(doubledPeriodOf(withSwings(config, 3))).toMatchObject({ cycles: 8, swings: 3 });
    });

    it("is not made where the second inserter into the chest brings nothing", () => {
        const gears = gearsThroughRing([[1, "chest:1", "chest:2"], [2, "chest:11", "chest:2"], [3, "chest:2", "machine:1"]], undefined, true);
        expect(doubledPeriodOf(gears)).toBeUndefined();
    });
});
