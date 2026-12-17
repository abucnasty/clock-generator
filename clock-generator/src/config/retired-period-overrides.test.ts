import fs from "fs";
import os from "os";
import path from "path";
import { describe, expect, it } from "vitest";
import { CONFIG_FORMAT, ConfigFormatError } from "./format";
import { ConfigOverridesSchema } from "./schema";
import { loadConfigFromFile, parseConfig } from "./loader";

/**
 * The two period settings of the overrides that were retired: "LCM Override" (`overrides.lcm`) and "Exclude from LCM"
 * (`overrides.ignored_lcm_ingredients`). A configuration of this format that states either is refused at the door with a
 * message of one plain sentence naming the setting by its name on the site, then what to do; it is never read, and never
 * silently dropped.
 */
describe("the retired period settings of the overrides", () => {
    const base = {
        setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
        machines: [], inserters: [],
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }, { ingredient: null, stack_size: 4 }] }],
    };
    const configWith = (overrides: Record<string, unknown>, format: number | null = 2) =>
        JSON.stringify({ ...(format !== null && { format }), ...base, overrides });
    const retired: [string, unknown, string][] = [
        ["lcm", 3, "LCM Override"],
        ["ignored_lcm_ingredients", [{ name: "coal", quality: "normal" }], "Exclude from LCM"],
        ["ignored_lcm_ingredients", [], "Exclude from LCM"],
    ];

    async function fileError(text: string): Promise<Error | null> {
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), "retired-period-"));
        try {
            const file = path.join(folder, "config.json");
            fs.writeFileSync(file, text);
            return await loadConfigFromFile(file).then(() => null, (thrown: Error) => thrown);
        } finally {
            fs.rmSync(folder, { recursive: true, force: true });
        }
    }

    it("keeps the configuration format at 2: the retirement belongs to the format-2 change", () => {
        expect(CONFIG_FORMAT).toBe(2);
    });

    it.each(retired)("refuses overrides.%s (%j) at the command line's door, with one sentence naming the setting", async (key, value, name) => {
        const text = configWith({ [key]: value });
        const message = `This build uses the ${name} setting, which this version removed. Remove it from the file to load the build.`;
        expect(ConfigOverridesSchema.safeParse({ [key]: value }).success).toBe(false);
        await expect(parseConfig(text)).rejects.toThrow(message);
        expect((await fileError(text))?.message).toBe(message);
    });

    it("names both settings once, in one sentence, when a configuration states both", async () => {
        const error = await fileError(configWith({ lcm: 3, ignored_lcm_ingredients: [] }));
        expect(error?.message).toBe("This build uses the LCM Override and Exclude from LCM settings, which this version removed. Remove them from the file to load the build.");
    });

    it("says the sentence without a path among other errors", async () => {
        const text = JSON.stringify({ format: 2, ...base, setpoint: { ...base.setpoint, items_per_second: "fast" }, overrides: { lcm: 3 } });
        const lines = (await fileError(text))?.message.split("\n") ?? [];
        expect(lines[0]).toBe("Configuration check failed with 2 errors:");
        expect(lines).toContain("  - This build uses the LCM Override setting, which this version removed. Remove it from the file to load the build.");
        expect(lines.some(line => line.startsWith("  - setpoint.items_per_second: "))).toBe(true);
    });

    it("loads a configuration of this format that states neither, as before", async () => {
        const error = await fileError(configWith({ kick_start_items: 0 }));
        expect(error).toBeNull();
    });

    it("still refuses a configuration made before this format as old, with or without the fields", async () => {
        for (const overrides of [{}, { lcm: 3 }, { ignored_lcm_ingredients: [] }]) {
            const error = await fileError(configWith(overrides, null));
            expect(error).toBeInstanceOf(ConfigFormatError);
            expect((error as ConfigFormatError).problem).toBe("old");
        }
    });
});
