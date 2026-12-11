import { resolve } from "node:path";
import { expect, it } from "vitest";
import { loadConfigFromFile } from "../config/loader";
import { generateClockAlternatives } from "./generate-blueprint";
import { quiet } from "./generate-blueprint-test-helpers";

it("clocks both inserters at half a stone brick per second from the drill-fed belt", async () => {
    const config = await loadConfigFromFile(resolve("resources/config-samples/smelting/stone-brick/stone-brick-half-drill-belt.json"));
    const generated = generateClockAlternatives(config, { logger: quiet });
    const selected = generated.alternatives[generated.selected_index];
    expect(selected.verdict).toBe("stable");
    expect(Object.keys(selected.result.clock_windows).sort()).toEqual(["inserter:1", "inserter:2"]);
    expect(selected.result.stability_check.as_built?.holds).toBe(true);
});
