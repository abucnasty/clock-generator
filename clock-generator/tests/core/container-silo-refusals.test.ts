import { describe, expect, it } from "vitest";
import { ConfigSchema } from "../../src/config";
import { containerMechanicCases, containerProbeInput, historicalSilo } from "../game/mechanics/containers/container-cases";
import { askCorePart } from "./core-part";

describe.each([
    ["silo-sink-normal", "Item \"Processing unit\" (normal quality) into a rocket silo's input slots"],
    ["silo-source", "a rocket silo's contents"],
    ["drill-into-silo", "a machine or a drill placing into a rocket silo"],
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
