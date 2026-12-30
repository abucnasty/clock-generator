import { expect, test } from "vitest";
import { ConfigSchema } from "../../config/schema";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { quiet } from "../generate-blueprint-test-helpers";
import { windowMap } from "../installation";
import { disturbanceTrialOf } from "./trial-long-run";
import { leaveOutBackwardScheduling } from "../../../tests/crafting/backward-scheduling-test-helpers";

// these tests are of the strategies that run before it
leaveOutBackwardScheduling();

// One gear machine at 5/s from chest to chest that refuses plates from 8 gears on. Two hands of 16 plates make the 16
// gears of one output hand, so a supply that stops after the first of them leaves 8 gears.
const normal = (name: string) => ({ name, quality: "normal" });
const inserter = { prototype: "stack-inserter", quality: "legendary", stack_size: 16 };
const gears = ConfigSchema.parse({
    setpoint: { item: normal("iron-gear-wheel"), items_per_second: 5, copies: 1 },
    machines: [{ id: 1, recipe: normal("iron-gear-wheel"), productivity: 0, crafting_speed: 2.85, prototype: "assembling-machine-3" }],
    inserters: [
        { ...inserter, id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, filters: [normal("iron-plate")] },
        { ...inserter, id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 }, filters: [normal("iron-gear-wheel")] },
    ],
    belts: [],
    chests: [
        { type: "infinity-chest", id: 1, item_filter: [{ item_name: normal("iron-plate"), request_count: 200 }], remove_unfiltered_items: false },
        { type: "infinity-chest", id: 2, item_filter: [], remove_unfiltered_items: true },
    ],
});
const window = (start: number, end: number) => [{ start, end }];
const plates = (losses: ReturnType<typeof disturbanceTrialOf>["losses"]) => losses.find(it => it.loss.kind === "supply")!;

test("a clock that stays at half its rate after a stop between two hands of plates does not recover", () => {
    const loss = plates(disturbanceTrialOf(gears, { "inserter:1": window(12, 25), "inserter:2": window(1, 8) }, 192, 16, quiet).losses);
    expect(loss.planned_trials).toBe(17);
    expect(loss.trials.map(it => it.recovers)).toEqual([...Array<boolean>(16).fill(true), false]);
    expect(loss.trials[16]).toMatchObject({ cut_at: 21, loss_ticks: 92, ends_in: [16, 0] });
});

test("the selected clock of the same build recovers from every stop, and its gear window has a tick to spare", () => {
    const result = generateClockAlternatives(structuredClone(gears), { logger: quiet });
    const selected = result.alternatives[result.selected_index!];
    expect([selected.id, selected.verdict]).toEqual(["takt_batches_observed", "stable"]);
    expect(windowMap(selected.result.clock_windows).get("inserter:2")).toEqual([{ start_inclusive: 1, end_inclusive: 9 }]);
    const loss = plates(disturbanceTrialOf(gears, selected.result.clock_windows, 192, 16, quiet).losses);
    expect([loss.planned_trials, loss.recovers]).toEqual([17, true]);
});
