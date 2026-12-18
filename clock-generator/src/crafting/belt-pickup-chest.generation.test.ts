import { describe, expect, test } from "vitest";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { ConfigSchema, type ChestConfig } from "../config/schema";
import { generateClockAlternatives } from "./generate-blueprint";

const quiet = { log() {}, info() {}, warn() {}, error() {}, debug() {} };
/** The chest without its item_filter member, as a config that was not parsed may leave it */
const withoutFilterRows = (chest: ChestConfig): ChestConfig => {
    const { item_filter: _rows, ...rest } = chest as ChestConfig & { item_filter?: unknown };
    return rest as ChestConfig;
};

// a belt pickup may drop into any plain chest, judged by its slots: the belt-to-chest circuit sample with its steel chest
// changed to a wooden chest of 16 slots still generates a clock
describe("the belt-to-chest circuit sample through a wooden chest", () => {
    test("generates a clock", async () => {
        const sample = await loadConfigFromFile(config_paths.ELECTRONIC_CIRCUIT_2_BELT_CHEST);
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

// an infinity chest that keeps what it is given is a chest of 48 slots of the one item the belt pickup moves: the same
// sample with its steel chest changed to such an infinity chest generates a clock
describe("the belt-to-chest circuit sample through an infinity chest that keeps its items", () => {
    test("generates a clock", async () => {
        const sample = await loadConfigFromFile(config_paths.ELECTRONIC_CIRCUIT_2_BELT_CHEST);
        const config = ConfigSchema.parse({
            ...sample,
            chests: sample.chests!.map(chest => chest.id === 1
                ? { type: "infinity-chest", id: 1, item_filter: [], remove_unfiltered_items: false, ...(chest.position && { position: chest.position }) }
                : chest),
        });
        expect(config.chests!.find(chest => chest.id === 1)).toMatchObject({ type: "infinity-chest", item_filter: [], remove_unfiltered_items: false });
        const result = generateClockAlternatives(config, { logger: quiet });
        expect(result.alternatives[result.selected_index]).toBeDefined();
    });
});

// a config that was not parsed may leave an infinity chest's filter rows out: the same sample with its steel chest
// replaced, after the parse, by such an infinity chest with no item_filter member, and the member taken off its infinity
// chest that removes the circuits, generates a clock
describe("the belt-to-chest circuit sample through an infinity chest with no filter rows member", () => {
    test("generates a clock", async () => {
        const sample = await loadConfigFromFile(config_paths.ELECTRONIC_CIRCUIT_2_BELT_CHEST);
        const config = { ...sample, chests: sample.chests!.map(chest => chest.id === 1
            ? { type: "infinity-chest", id: 1, remove_unfiltered_items: false, ...(chest.position && { position: chest.position }) } as unknown as ChestConfig
            : chest.type === "infinity-chest" && chest.remove_unfiltered_items === true ? withoutFilterRows(chest) : chest) };
        expect(config.chests.filter(chest => !("item_filter" in chest)).length).toBe(2);
        const result = generateClockAlternatives(config, { logger: quiet });
        expect(result.alternatives[result.selected_index]).toBeDefined();
    });
});
