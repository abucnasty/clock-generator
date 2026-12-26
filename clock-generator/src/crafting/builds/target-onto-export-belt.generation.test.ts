import { expect, it } from "vitest";
import { gearsOntoExportBelt } from "../../../tests/configs/gears-onto-export-belt";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { quiet } from "../generate-blueprint-test-helpers";

it.each(["car", "buffer-chest"] as const)("selects a stable clock at the setpoint where the target goes through a %s onto an export belt", via => {
    const { alternatives, selected_index } = generateClockAlternatives(gearsOntoExportBelt(via, 2), { logger: quiet });
    const { verdict, result, ranking } = alternatives[selected_index];
    expect({ verdict, ticks: result.simulation_duration.ticks, meets_target_rate: ranking.meets_target_rate })
        .toEqual({ verdict: "stable", ticks: 480, meets_target_rate: true });
});
