import { expect, it } from "vitest";
import { sameItem } from "../../data/item-ref";
import { arm, gear, gearMaker, gearsOntoExportBelt, stick } from "../../../tests/configs/gears-onto-export-belt";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { quiet } from "../generate-blueprint-test-helpers";

it.each(["car", "buffer-chest"] as const)("selects a stable clock at the setpoint where the target goes through a %s onto an export belt", via => {
    const { alternatives, selected_index } = generateClockAlternatives(gearsOntoExportBelt(via, 2), { logger: quiet });
    const { verdict, result, ranking } = alternatives[selected_index];
    expect({ verdict, ticks: result.simulation_duration.ticks, meets_target_rate: ranking.meets_target_rate })
        .toEqual({ verdict: "stable", ticks: 480, meets_target_rate: true });
});

it("counts only the gears where one inserter takes gears and sticks out of a car", () => {
    const config = gearsOntoExportBelt("car", 2, { beside: stick, machines: [gearMaker(2, stick)],
        inserters: [arm(4, "chest 1", "machine 2"), arm(5, "machine 2", "chest 2")] });
    const { alternatives, selected_index } = generateClockAlternatives(config, { logger: quiet });
    const { verdict, result, ranking } = alternatives[selected_index];
    // the run on the clock's windows alone, as its blueprint runs in game
    const { entities } = result.clock_only_run!.transfer_history;
    const moved = entities.find(it => it.entity_id === "inserter:3")!.transfers;
    const perSecond = (item: typeof gear) => moved.filter(it => sameItem(it.item_name, item))
        .reduce((sum, it) => sum + it.amount, 0) * 60 / result.simulation_duration.ticks;
    expect({ verdict, meets_target_rate: ranking.meets_target_rate, gears: perSecond(gear), sticks: perSecond(stick) })
        .toEqual({ verdict: "stable", meets_target_rate: true, gears: 2, sticks: 2 });
});
