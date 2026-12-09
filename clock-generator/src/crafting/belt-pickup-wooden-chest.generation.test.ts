import { describe, expect, test } from "vitest";
import { ConfigPaths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { ConfigSchema } from "../config/schema";
import { generateClockAlternatives } from "./generate-blueprint";

const quiet = { log() {}, info() {}, warn() {}, error() {}, debug() {} };

// a belt pickup may drop into any plain chest, judged by its slots: the belt-to-chest circuit sample with its steel chest
// changed to a wooden chest of 16 slots still generates a clock
describe("the belt-to-chest circuit sample through a wooden chest", () => {
    test("generates a clock", async () => {
        const sample = await loadConfigFromFile(ConfigPaths.ELECTRONIC_CIRCUIT_2_BELT_CHEST);
        const config = ConfigSchema.parse({
            ...sample,
            chests: sample.chests!.map(chest => chest.id === 1 && chest.type === "buffer-chest"
                ? { ...chest, prototype: "wooden-chest", storage_size: 16 }
                : chest),
        });
        expect(config.chests!.find(chest => chest.id === 1)).toMatchObject({ type: "buffer-chest", prototype: "wooden-chest", storage_size: 16 });
        const result = generateClockAlternatives(config, { logger: quiet });
        expect(result.alternatives.length).toBeGreaterThan(0);
        expect(result.alternatives[result.selected_index]).toBeDefined();
    });
});
