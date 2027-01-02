import { beforeAll, describe, expect, it } from "vitest";
import { reversed } from "../../../tests/configs/gears-and-sticks";
import { parseConfigFromObject } from "../../config/config-browser";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { quiet } from "../generate-blueprint-test-helpers";
import type { BlueprintGenerationResult } from "../plan/unclocked-run-types";
import { clockFromWindows } from "../plan/unclocked-run";
import { runBuild } from "../plan/unclocked-run-build";
import { LCM_STABILITY_TOLERANCE } from "../plan/unclocked-run-types";
import { buildAsBuiltConfig } from "../trial/trial-core";
import { exportShortfallsOfWindowCycle, exportedProductsOf, type ExportShortfall } from "../trial/export-delivery";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { OpenRange } from "../../data-types";
import type { SerializableClockWindows } from "../clock/clock";

const item = (name: string) => ({ name, quality: "normal" });
const at = (type: string, id: number) => ({ type, id });
const arm = (id: number, source: object, sink: object, ...filters: string[]) =>
    ({ id, source, sink, prototype: "stack-inserter", quality: "legendary", stack_size: 16, ...(filters.length > 0 && { filters: filters.map(item) }) });

/**
 * Machine 1 makes iron sticks, which inserter 2 drops onto lane 1 of belt 1. Inserter 3 takes sticks back off that lane into
 * machine 2, which makes rails; inserter 5 drops them onto lane 2. Both products leave on belt 1: the sticks that consumers get
 * are those that inserter 2 drops, less those that inserter 3 takes.
 */
const sticksAndRails = (sticks: number, rails: number) => ({
    format: 2,
    setpoints: [{ item: item("iron-stick"), items_per_second: sticks }, { item: item("rail"), items_per_second: rails }],
    copies: 1,
    machines: [
        { id: 1, recipe: item("iron-stick"), prototype: "assembling-machine-3", crafting_speed: 1.25, productivity: 0 },
        { id: 2, recipe: item("rail"), prototype: "assembling-machine-3", crafting_speed: 1.25, productivity: 0 },
    ],
    belts: [{ id: 1, type: "turbo-transport-belt", flow_direction: 4, lanes: [{ ingredient: item("iron-stick"), stack_size: 4 }, { ingredient: item("rail"), stack_size: 4 }] }],
    chests: [{ id: 1, type: "infinity-chest", item_filter: ["iron-plate", "stone", "steel-plate"].map(name => ({ item_name: item(name), request_count: 200 })) }],
    inserters: [
        arm(1, at("chest", 1), at("machine", 1), "iron-plate"),
        arm(2, at("machine", 1), at("belt", 1), "iron-stick"),
        arm(3, at("belt", 1), at("machine", 2), "iron-stick"),
        arm(4, at("chest", 1), at("machine", 2), "stone", "steel-plate"),
        arm(5, at("machine", 2), at("belt", 1), "rail"),
    ],
});

/** What leaves of each product a second, from what the inserters moved in the run on the clock's windows alone: drops onto the belt, less what inserter 3 takes back */
function leavingPerSecond({ clock_only_run, serializable_transfer_history, simulation_duration }: BlueprintGenerationResult): Record<string, number> {
    const moved: Record<string, number> = { "iron-stick": 0, rail: 0 };
    const sign: Record<string, number> = { "inserter:2": 1, "inserter:3": -1, "inserter:5": 1 };
    for (const entity of (clock_only_run?.transfer_history ?? serializable_transfer_history).entities) {
        for (const { item_name, amount } of entity.transfers) {
            if (item_name.name in moved) moved[item_name.name] += (sign[entity.entity_id] ?? 0) * amount;
        }
    }
    return Object.fromEntries(Object.entries(moved).map(([name, items]) => [name, items * 60 / simulation_duration.ticks]));
}

function generated(raw: ReturnType<typeof sticksAndRails>) {
    const config = parseConfigFromObject(raw);
    const { alternatives, selected_index } = generateClockAlternatives(config, { logger: quiet });
    const selected = alternatives[selected_index];
    return { config, result: selected.result, verdict: selected.verdict, leaving: leavingPerSecond(selected.result), products: selected.products };
}

// 2 sticks and 2 rails a second: the rails take 1 stick a second, so machine 1 makes 3
const raw = sticksAndRails(2, 2);

describe.each([["sticks first", raw], ["rails first", reversed(raw)]])("sticks that the build takes back off their belt for the rails it makes, with the %s", (_order, build) => {
    let made: ReturnType<typeof generated>;
    beforeAll(() => {
        made = generated(build);
    });

    it("get a stable clock that leaves each product at its rate", () => {
        expect({ verdict: made.verdict, leaving: made.leaving }).toEqual({ verdict: "stable", leaving: { "iron-stick": 2, rail: 2 } });
        const listed = made.products?.map(({ item: { name }, items_per_second, made_per_second, status }) => ({ name, items_per_second, made_per_second, status }));
        expect(listed?.sort((a, b) => a.name.localeCompare(b.name))).toEqual([
            { name: "iron-stick", items_per_second: 2, made_per_second: 2, status: "holds" },
            { name: "rail", items_per_second: 2, made_per_second: 2, status: "holds" },
        ]);
    });

    it("are not stable where the rail machine takes back more sticks than it should", () => {
        // inserter 2 keeps its windows and drops 3 sticks a second. With inserters 3 to 5 always on, the rail machine runs
        // at its full 5 rails a second and takes 2.5 of the sticks back: the belt gets 0.5 of the 2.
        const ticks = made.result.simulation_duration.ticks;
        const open = [{ start: 0, end: ticks - 1 }];
        const judged = clockFromWindows(made.config, { ...made.result.clock_windows, "inserter:3": open, "inserter:4": open, "inserter:5": open }, ticks, quiet);
        expect(judged.stability_check.as_built?.holds).toBe(false);
    });

    it("are judged alike by the engine and the simulator, with the histories recorded and without", () => {
        const ticks = made.result.simulation_duration.ticks;
        const open = [{ start: 0, end: ticks - 1 }];
        const asWindows = (raw: SerializableClockWindows) => new Map(Object.entries(raw).map(([id, list]) => [id, list.map(range => OpenRange.from(range.start, range.end))]));
        const sticks: string[] = [];
        for (const windows of [made.result.clock_windows, { ...made.result.clock_windows, "inserter:3": open, "inserter:4": open, "inserter:5": open }]) {
            const built = buildAsBuiltConfig(made.config, asWindows(windows), ticks);
            const base = { logger: quiet, cold_start: true, window_cycle_ticks: ticks, warmup_window_cycles: 5, factorio_states: false };
            const on = runBuild(built, { ...base, record_histories: true });
            const off = runBuild(built, { ...base, record_histories: false });
            expect(off.stability_check).toEqual(on.stability_check);
            // the engine's own sum over the period from what each inserter moved: the sticks inserter 2 drops, less those inserter 3 takes
            const moved = (id: string, item: { name: string }) => [...on.final_history.entries()].filter(([entity]) => entity.id === id)
                .flatMap(([, transfers]) => transfers).filter(it => it.item_name.name === item.name).reduce((sum, it) => sum + it.amount, 0);
            const products = exportedProductsOf(built, createEntityRegistryFromConfig(built));
            const by_engine = exportShortfallsOfWindowCycle(products, moved, ticks, LCM_STABILITY_TOLERANCE);
            const fields = (list: readonly ExportShortfall[] | undefined, near: (value: number) => unknown = value => value) => (list ?? [])
                .map(({ item, expected_per_second, delivered_per_second, belt_id, inserter_ids, taker_ids }) =>
                    ({ item: item.name, expected_per_second, delivered_per_second: near(delivered_per_second), belt_id, inserter_ids, taker_ids }));
            expect(fields(on.stability_check.export_shortfalls)).toEqual(fields(by_engine, value => expect.closeTo(value, 9)));
            sticks.push(...by_engine.map(it => it.item.name));
        }
        // the sticks are the product after the rails in both orders, as the rail machine takes them back; the clock's windows
        // give them their rate, and with the rail side always on the rail machine takes too many back
        expect(made.config.setpoint.item.name).toBe("rail");
        expect(sticks).toEqual(["iron-stick"]);
    });
});

describe("a list of products that the build all takes back", () => {

    it("is refused", () => {
        // machine 2 makes rails and takes sticks back, and machine 3 takes rails back off the belt: no product can set the clock
        const both = { ...raw, machines: [...raw.machines, { id: 3, recipe: item("production-science-pack"), prototype: "assembling-machine-3", crafting_speed: 1.25, productivity: 0 }] };
        const loop = { ...both, inserters: [...both.inserters, arm(6, at("belt", 1), at("machine", 3), "rail")] };
        expect(() => parseConfigFromObject(loop)).toThrow(/takes back every product/);
    });
});
