import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { ConfigSchema } from "../../config/schema";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { runBackendCounts } from "../plan/run-backend";
import { prepareOnlyCounts } from "../plan/core-check";

const sample = () => JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../resources/config-samples/intermediates/electronic-circuit/electronic-circuit-2-front-straight-end.json"), "utf8"));
const quiet = { log() {}, warn() {}, error() {}, debug() {} };

test.each([
    ["moving", "A front pickup from an under-fed belt lane is unsupported."],
    ["drained", "A front pickup from a drained belt lane is unsupported."],
])("Generate refuses %s supply at a physical dead end before clock planning", (supply, message) => {
    const input = sample();
    input.inserters[0].source.front_end_supply = supply;
    const checks = prepareOnlyCounts();
    const runs = runBackendCounts();
    expect(() => generateClockAlternatives(input, { logger: quiet })).toThrow(`Inserter 1, Belt 1. ${message}`);
    expect(prepareOnlyCounts()).toEqual(checks);
    expect(runBackendCounts()).toEqual(runs);
});

test.each([
    ["stack-inserter", "legendary"], ["bulk-inserter", "legendary"], ["bulk-inserter", "normal"],
])("the kept-fed straight end earns a selected stable clock that enables its front inserter, a %s of %s quality", (prototype, quality) => {
    const input = sample();
    Object.assign(input.inserters[0], { prototype, quality });
    delete input.inserters[0].stack_size;
    const generated = generateClockAlternatives(ConfigSchema.parse(input), { logger: quiet });
    const selected = generated.alternatives[generated.selected_index];
    expect(selected.result.stability_check.holds).toBe(true);
    expect((selected.result.subtick ?? selected.result).schedule.inserter_combinators.flatMap(it => it.inserter_ids)).toContain(1);
});
