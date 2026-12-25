import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { config_paths } from "../../config/config-paths";
import type { FactorioData } from "../../data/factorio-data-types";
import { itemRef } from "../../data/item-ref";
import { FactorioDataService, parseConfigFromJson, recordSimulationTimeline } from "../../index";

it("updates the recorded inventory limits when the same recipe data is initialized again", async () => {
    const data: FactorioData = JSON.parse(await readFile(path.resolve(__dirname, "../../../resources/data-filtered.json"), "utf8"));
    FactorioDataService.initialize(data);
    const config = parseConfigFromJson(await readFile(config_paths.ELECTRIC_FURNACE_20, "utf8"));
    const limits = () => {
        const recording = recordSimulationTimeline({ config, mode: "clock", window_cycle_ticks: 120, terminal_swing_count: 2,
            windows: {}, settle_ticks: 0 });
        expect(recording.end_tick).toBe(120);
        return recording.entities.find(entity => entity.id === "machine:1")!.signals
            .filter(signal => signal.group === "inventory").map(signal => [signal.item, signal.limit]);
    };
    expect(limits()).toEqual([[itemRef("steel-plate"), 150], [itemRef("advanced-circuit"), 75], [itemRef("stone-brick"), 150], [itemRef("electric-furnace"), 15]]);
    data.recipe["electric-furnace"].energy_required = 4;
    FactorioDataService.initialize(data);
    expect(limits()).toEqual([[itemRef("steel-plate"), 180], [itemRef("advanced-circuit"), 90], [itemRef("stone-brick"), 180], [itemRef("electric-furnace"), 18]]);
});
