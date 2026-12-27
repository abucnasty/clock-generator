import { describe, expect, it } from "vitest";
import { ConfigSchema } from "../../src/config";
import { containerMechanicCases, containerProbeInput, historicalSilo, simulateContainerMechanic, usesHistoricalSilo } from "../game/mechanics/containers/container-cases";
import { askCorePart } from "./core-part";

describe.each([
    ["silo-sink-normal", "Item \"Processing unit\" (normal quality) into a rocket silo's input slots"],
    ["silo-source", "a rocket silo's contents"],
])("%s", (name, refusal) => {
    const variant = containerMechanicCases().find(c => c.name === name)!;
    const config = ConfigSchema.parse(variant.config);
    it("binds the historical observation to the complete probe input", () => {
        const input = containerProbeInput(variant, config);
        expect(historicalSilo(input).held.length).toBe(config.inserters.length);
        for (const changed of [{...input, ticks: input.ticks + 1}, {...input, probe: {...input.probe, fill_ticks: 1}},
            {...input, config: {...config, inserters: []}}, {...input, warmup_ticks: input.warmup_ticks + 1}]) {
            expect(() => historicalSilo(changed)).toThrow();
        }
    });
    it("refuses the original build by name", () => {
        expect(() => askCorePart(config, [])).toThrow(refusal);
    });
});

describe("drill-into-silo", () => {
    const variant = containerMechanicCases().find(c => c.name === "drill-into-silo")!;
    const config = ConfigSchema.parse(variant.config);
    it("runs as the stored observation has it: every hand, the ore in each of the first 30 ticks and the full rocket", () => {
        const input = containerProbeInput(variant, config);
        const stored = historicalSilo(input);
        expect(simulateContainerMechanic(config, input.ticks, input.fill_ticks)).toEqual(stored);
        expect([stored.hands[0].length, stored.fill!.slice(0, 4), stored.rocket, stored.input]).toEqual([50, [0, 199, 383, 500], { "iron-ore": 500 }, {}]);
        expect(usesHistoricalSilo(variant.name)).toBe(false);
    });
});
