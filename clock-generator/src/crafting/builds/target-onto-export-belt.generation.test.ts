import type { BlueprintGenerationResult } from "../plan/unclocked-run-types";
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

const sticks_by_car = { beside: stick, machines: [gearMaker(2, stick)], inserters: [arm(4, "chest 1", "machine 2"), arm(5, "machine 2", "chest 2")] };

/** What an inserter moves of an item a second in the run on the clock's windows alone, as its blueprint runs in game */
function perSecond({ clock_only_run, simulation_duration }: BlueprintGenerationResult, id: string, item: typeof gear): number {
    const moved = clock_only_run!.transfer_history.entities.find(it => it.entity_id === id)?.transfers ?? [];
    return moved.filter(it => sameItem(it.item_name, item)).reduce((sum, it) => sum + it.amount, 0) * 60 / simulation_duration.ticks;
}

it("counts only the gears where one inserter takes gears and sticks out of a car", () => {
    const { alternatives, selected_index } = generateClockAlternatives(gearsOntoExportBelt("car", 2, sticks_by_car), { logger: quiet });
    const { verdict, result, ranking } = alternatives[selected_index];
    expect({ verdict, meets_target_rate: ranking.meets_target_rate, gears: perSecond(result, "inserter:3", gear), sticks: perSecond(result, "inserter:3", stick) })
        .toEqual({ verdict: "stable", meets_target_rate: true, gears: 2, sticks: 2 });
});

it("calls no clock stable that leaves the belt of the sticks short", () => {
    const { alternatives, selected_index } = generateClockAlternatives(gearsOntoExportBelt("car", 2, { ...sticks_by_car, own_belt: true,
        inserters: [...sticks_by_car.inserters, arm(6, "chest 2", "belt 2")] }), { logger: quiet });
    const short = alternatives.filter(({ verdict, result }) => verdict === "stable" && perSecond(result, "inserter:6", stick) < 2)
        .map(({ result }) => ({ ticks: result.simulation_duration.ticks, sticks: perSecond(result, "inserter:6", stick) }));
    expect({ short, selected_is_stable: alternatives[selected_index].verdict === "stable" }).toEqual({ short: [], selected_is_stable: false });
});
