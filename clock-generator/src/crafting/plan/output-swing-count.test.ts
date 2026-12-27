import { beforeAll, describe, expect, it } from "vitest";
import { Config } from "../../config";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { validateConfig } from "./validate-config";
import { withEveryLaneEnd } from "../../entities/traits/lane-ends";
import { belt, infinityChest, inserter, lane } from "../../../tests/crafting/feasibility/feasibility-test-helpers";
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

describe("output machines that fill one container", () => {
    const gears = { recipe: { name: "iron-gear-wheel", quality: "normal" }, productivity: 0, crafting_speed: 1 };
    /** Two gear machines, each with a belt of its own; `outputs` takes the gears out */
    const build = (outputs: { chests: unknown[]; inserters: unknown[] }) => ({
        setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
        machines: [{ id: 1, ...gears }, { id: 2, ...gears }],
        belts: [1, 2].map(id => belt(id, [lane("iron-plate", { lane_end: { kind: "infinite" } }), lane("")])),
        chests: outputs.chests,
        inserters: [inserter(1, { type: "belt", id: 1 }, { type: "machine", id: 1 }), inserter(2, { type: "belt", id: 2 }, { type: "machine", id: 2 }), ...outputs.inserters],
    }) as unknown as Config;

    it("have one count together, and say so", () => {
        const one = validateConfig(build({
            chests: [{ id: 3, type: "buffer-chest", storage_size: 48, item_filter: { name: "iron-gear-wheel", quality: "normal" } }, infinityChest(4, ["iron-gear-wheel"])],
            inserters: [inserter(3, { type: "machine", id: 1 }, { type: "chest", id: 3 }), inserter(4, { type: "machine", id: 2 }, { type: "chest", id: 3 }),
                inserter(5, { type: "chest", id: 3 }, { type: "chest", id: 4 })],
        }), { logger: quiet });
        const [{ numerator, denominator }] = one.transfer_plan.entities.find(it => it.entity_id === "inserter:5")!.item_transfers;
        expect(one.shared_output_container).toBe(true);
        expect(one.machine_output_swings).toEqual([numerator / denominator * one.used_lcm]);
    });

    it("are counted one by one where each has a chest of its own", () => {
        const two = validateConfig(build({
            chests: [infinityChest(3, ["iron-gear-wheel"]), infinityChest(4, ["iron-gear-wheel"])],
            inserters: [inserter(3, { type: "machine", id: 1 }, { type: "chest", id: 3 }), inserter(4, { type: "machine", id: 2 }, { type: "chest", id: 4 })],
        }), { logger: quiet });
        expect(two.machine_output_swings).toHaveLength(2);
        expect(two).not.toHaveProperty("shared_output_container");
    });
});
