import { beforeAll, describe, expect, it } from "vitest";
import { Config } from "../../config";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { validateConfig } from "./validate-config";
import { withEveryLaneEnd } from "../../entities/traits/lane-ends";
import { pickupClockCase, pickupClockConfig } from "../../../tests/game/builds/pickup-clock-speed-coverage";

const quiet = { log() { }, info() { }, warn() { }, error() { }, debug() { } };

// On the express moving half-tile pickups a cold plant gets one hand of each ingredient before its output blocks where
// backed-up belts give it two: 44 packs made against 88, 2.75 hands against 5.5. Planned on 2.75, the whole swings were
// 2, a window cycle of part ticks that no moving clock can be made for, and the backoff never reached 3, where one holds.
describe("output swings each output cycle of a build on moving belts", () => {
    let moving: Config;
    beforeAll(async () => {
        const variant = pickupClockCase("electromagnetic", "express", "underground-entrance", false);
        moving = await pickupClockConfig(variant);
    });

    it("counts whole swings as on backed-up belts", () => {
        const backed_up: Config = withEveryLaneEnd(moving, "dead_end");
        expect(validateConfig(backed_up, { logger: quiet }).output_swings_per_cycle).toBe(5);
        expect(validateConfig(moving, { logger: quiet }).output_swings_per_cycle).toBe(5);
        expect(validateConfig(moving, { logger: quiet }).counts).toBe("made");
    });

    it("counts them so where the lanes state an infinite end", () => {
        const stating_infinite: Config = withEveryLaneEnd(moving, "infinite");
        expect(validateConfig(stating_infinite, { logger: quiet }).output_swings_per_cycle).toBe(5);
    });

    it("keeps the build's own count for fractional swings, which are that count rather than capped by it", () => {
        const plan = validateConfig(moving, { logger: quiet, fractional_swings: true });
        expect(plan.output_swings_per_cycle).toBe(2.75);
        // the whole window cycle counts the fraction, not a rounded 3 a cycle
        expect(plan.used_lcm % 4).toBe(0);
        expect(plan.machine_output_swings?.length).toBeGreaterThan(0);
        for (const swings of plan.machine_output_swings!) expect(swings).toBe(2.75 * plan.used_lcm);
    });
});

// A target that counts an item destroyed is planned on the hands brought into the machine that destroys it, however
// many chests the inserters take them from: as Sidecar exports an ore voider, each feeding inserter has a chest of its own
describe("hands brought in each output cycle of a build whose target counts an item destroyed", () => {
    it("are the hands brought into the recycler over all its inserters, from one chest or from one each", async () => {
        const voider = await loadConfigFromFile(config_paths.IRON_ORE_VOIDER_400_EXACT_SPEED);
        expect(validateConfig(voider, { logger: quiet }).output_swings_per_cycle).toBe(5);
        expect(validateConfig(voider, { logger: quiet }).counts).toBe("destroyed");
        const own_chests: Config = { ...voider,
            inserters: voider.inserters.map(it => it.source.id === 2 ? { ...it, source: { ...it.source, id: it.id! - 1 } } : it),
            chests: [voider.chests![0], ...[2, 3, 4, 5].map(id => ({ ...voider.chests![1], id }))] } as Config;
        expect(validateConfig(own_chests, { logger: quiet }).output_swings_per_cycle).toBe(5);
    });
});
