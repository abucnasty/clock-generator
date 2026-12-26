import { expect, it } from "vitest";
import { parseConfig } from "../../config/loader";
import { itemRef } from "../../data/item-ref";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { quiet } from "../generate-blueprint-test-helpers";
import { windowMap } from "../installation";
import { buildAsBuiltConfig, runClockOnBuild } from "../trial/trial-core";
import { stockSeriesOf } from "../wake-ups/machine-stock";

/** Jelly from one biochamber: a hand of 10 seeds takes 500 ticks to make, and the stack of 10 leaves room for 50 ticks' over it */
const jellyConfig = (items_per_second: unknown, crafting_speed = 40) => {
    const arm = (id: number, item: string, takes: boolean) => ({ id, prototype: "stack-inserter", quality: "legendary", stack_size: 16, filters: [itemRef(item)],
        source: { type: takes ? "machine" : "chest", id: 1 }, sink: takes ? { type: "chest", id: 2 } : { type: "machine", id: 1 } });
    return parseConfig(JSON.stringify({
        format: 2, setpoint: { item: itemRef("jelly"), items_per_second, copies: 1 }, belts: [],
        machines: [{ id: 1, recipe: itemRef("jellynut-processing"), prototype: "biochamber", crafting_speed, productivity: 50 }],
        chests: [
            { id: 1, type: "infinity-chest", item_filter: [{ item_name: itemRef("jellynut"), request_count: 200 }, { item_name: itemRef("nutrients"), request_count: 100 }] },
            { id: 2, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
        ],
        inserters: [arm(1, "jellynut", false), arm(2, "nutrients", false), arm(3, "jelly", true), arm(4, "jellynut-seed", true)],
    }));
};
const generated = async (items_per_second: unknown) => {
    const config = await jellyConfig(items_per_second);
    const { alternatives, selected_index } = generateClockAlternatives(config, { logger: quiet });
    return { config, alternatives, selected: alternatives[selected_index] };
};

it.each([
    ["not whole", 7, 5760 / 7, 17, 11],
    ["whole and prime", { numerator: 5760, denominator: 1009 }, 1009, 21, 9],
    ["whole and twice a prime", { numerator: 2880, denominator: 541 }, 1082, 22, 9],
])("takes the seeds away in several windows of a window cycle that is %s", async (_, rate, window_cycle_ticks, count, combinators) => {
    const { config, alternatives, selected } = await generated(rate);
    expect(selected.verdict).toBe("stable");
    const { result } = alternatives.find(it => it.id.startsWith("takt_batches_observed") && Math.abs(it.result.simulation_duration.ticks - window_cycle_ticks) < 1e-9)!;
    const clock = result.unplanned_inserter_clocks!["inserter:4"];
    expect(clock).toMatchObject({ kind: "by-product", own_clock: false, modulus: result.simulation_duration.ticks });
    expect(clock.windows).toHaveLength(count);
    expect(result.clock_windows["inserter:4"]).toEqual(clock.windows);

    // the decider has every window, on the clock's own count (in parts of a tick on a subtick clock), and nothing else is built for it
    const blueprint = (result.subtick ?? result).blueprint!, scale = result.subtick?.clock.scale ?? 1;
    const decider = blueprint.entities.find(entity => entity.player_description?.startsWith("By-product: "))!;
    const constants = decider.control_behavior!.decider_conditions!.conditions!.map(condition => condition.constant!);
    expect(constants.filter((_, index) => index % 2 === 1).map((end, index) => end - constants[2 * index])).toEqual(clock.windows!.map(({ start, end }) => (end - start) * scale));
    expect(constants.filter((_, index) => index % 2 === 0).map(start => start - constants[0])).toEqual(clock.windows!.map(({ start }) => (start - clock.window.start) * scale));
    expect(blueprint.entities).toHaveLength(combinators);
    expect(decider.player_description).toContain(` ${clock.windows!.map(({ start, end }) => `${start + 1}–${end + 1}`).join(", ")} of every ${clock.modulus} ticks; outside the main plan`);
    // 1082 ticks hold the same 11 windows twice, for which the shorter blueprint gets no modulo of 541 ticks
    expect(result.modulo_blueprint).toBeUndefined();

    // the machine never holds a second hand of seeds
    for (const made of [result, selected.result]) {
        const run = runClockOnBuild(config, windowMap(made.clock_windows), made.simulation_duration.exact_ticks ?? made.simulation_duration.ticks, quiet, { simulate_window_cycles: 7, machine_stock: true });
        const seeds = stockSeriesOf(run.machine_stock!.machines[0].outputs, itemRef("jellynut-seed"))!;
        expect(seeds.length).toBeGreaterThan(5_000);
        expect(Math.max(...seeds)).toBeGreaterThan(0);
        expect(Math.max(...seeds)).toBeLessThan(10);
    }
});

it.each([[8, 48, "6-10"], [13, 5760 / 13, "6-10"]])("keeps the seeds' clock of one window at %d a second", async (rate, modulus, window) => {
    const { alternatives, selected } = await generated(rate);
    const clock = alternatives.find(it => it.id.startsWith("takt_batches_observed"))!.result.unplanned_inserter_clocks!["inserter:4"];
    expect(clock).toMatchObject({ kind: "by-product", own_clock: false });
    expect(clock.modulus).toBeCloseTo(modulus, 9);
    expect(`${clock.window.start}-${clock.window.end}`).toBe(window);
    expect(clock.windows).toBeUndefined();
    expect(selected.verdict).toBe("stable");
});

it("runs a clock rounded down to whole ticks with the windows that it lists", async () => {
    const { config, alternatives } = await generated(7.001);
    const { result, rounded } = alternatives.find(it => it.rounded?.tried_on_its_window_cycle && it.verdict === "stable")!;
    // the 5759 whole ticks have the divisor 13, which the window cycle of 5759.18 ticks has not
    expect(rounded!.window_cycle_ticks).toBe(5759);
    const listed = result.unplanned_inserter_clocks!["inserter:4"].windows!;
    const control = buildAsBuiltConfig(config, windowMap(result.clock_windows), 5759).inserters[3].overrides!.enable_control!;
    expect("ranges" in control && control.ranges.map(({ start, end }) => end - start)).toEqual(listed.map(({ start, end }) => end - start));
});

it("still refuses an inserter that a hand is made faster than it swings", async () => {
    const config = await jellyConfig(7, 2_400);
    expect(() => generateClockAlternatives(config, { logger: quiet }))
        .toThrow("Inserter inserter:4 cannot keep up: a hand the machine makes lasts 8 ticks and a swing takes 9");
});
