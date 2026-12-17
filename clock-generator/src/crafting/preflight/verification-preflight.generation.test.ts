// The Node entry of the verification preflight (CEB-1): a generation carries the preflight of the config as submitted in
// its top-level `preflight`, once, and changes nothing else; a plan (`planClockAlternatives`, the worker's entry) carries none.
import { describe, expect, it } from "vitest";
import { loadConfigFromFile } from "../../config/loader";
import { ConfigPaths } from "../../config/config-paths";
import type { Config } from "../../config/schema";
import { generateClockAlternatives, planClockAlternatives } from "../alternatives";
import { preflightOf } from "./verification-preflight";

const quiet = { log() { }, info() { }, warn() { }, error() { }, debug() { } };

describe("the Node entry", () => {
    it.each(["IRON_GEAR_WHEEL_BULK", "ELECTRONIC_CIRCUIT_LONG_HANDED"] as const)("%s: the generation's preflight is the preflight of the submitted config", async name => {
        const config = await loadConfigFromFile(ConfigPaths[name]) as Config;
        const generated = generateClockAlternatives(config, { logger: quiet });
        expect(generated.preflight).toEqual(preflightOf(config));
        expect(generated.alternatives.length).toBeGreaterThan(0);
        expect(generated.alternatives.every(clock => !("preflight" in clock))).toBe(true);
        expect("preflight" in planClockAlternatives(config, { logger: quiet })).toBe(false);
    });

    // CEB-3: the generation's solid-input conservation rows are byte for byte those of the submitted config
    it.each(["AUTOMATION_SCIENCE_240", "ELECTROMAGNETIC_SCIENCE_480"] as const)("%s (outside supply): the generation's solid-input conservation rows", async name => {
        const config = await loadConfigFromFile(ConfigPaths[name]) as Config;
        const generated = generateClockAlternatives(config, { logger: quiet });
        expect(generated.preflight?.solid_input_conservation.status).toBe("computed");
        expect(JSON.stringify(generated.preflight?.solid_input_conservation)).toBe(JSON.stringify(preflightOf(config).solid_input_conservation));
    });

    // CEB-5: the generation's in-flight inventory bound rows are byte for byte those of the submitted config
    it.each(["AUTOMATION_SCIENCE_240", "ELECTROMAGNETIC_SCIENCE_480"] as const)("%s (outside supply): the generation's in-flight inventory bound rows", async name => {
        const config = await loadConfigFromFile(ConfigPaths[name]) as Config;
        const generated = generateClockAlternatives(config, { logger: quiet });
        expect(generated.preflight?.in_flight_inventory_bound.status).toBe("computed");
        expect(JSON.stringify(generated.preflight?.in_flight_inventory_bound)).toBe(JSON.stringify(preflightOf(config).in_flight_inventory_bound));
    });
});
