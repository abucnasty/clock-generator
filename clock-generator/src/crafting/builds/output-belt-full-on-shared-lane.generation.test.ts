import { beforeAll, describe, expect, it } from "vitest";
import { type Config, ConfigSchema } from "../../config/schema";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { quiet } from "../generate-blueprint-test-helpers";
import { judgeSharedLanes } from "../shared-lanes/shared-lane-verdict";

const gear = { name: "iron-gear-wheel", quality: "normal" }, plate = { name: "iron-plate", quality: "normal" };
const IDS = [1, 2, 3, 4];

/**
 * Two copies of four assemblers that make iron gear wheels. The output inserters 6, 7 and 8 of each copy drop on one lane of the
 * output belt and 5 on the other: at 168 a second the first lane needs 126 a second and carries 120. Assembler 1 takes
 * its plates from a belt the copies share (`input` changes that belt), or, with `input` null, from the chest as the others do.
 */
function gears(items_per_second: number, input: { flow_direction?: number; stack_size?: number } | null): Config {
    const arm = { prototype: "stack-inserter", quality: "legendary", stack_size: 16 };
    const gear_lane = { ingredient: gear, stack_size: 4 };
    return ConfigSchema.parse({
        format: 2,
        setpoint: { item: gear, items_per_second, copies: 2, copy_offset: { x: 12, y: 0 } },
        machines: IDS.map(id => ({ id, recipe: gear, prototype: "assembling-machine-3", crafting_speed: 12, productivity: 0 })),
        belts: [
            ...(input === null ? [] : [{ id: 1, type: "turbo-transport-belt", flow_direction: input.flow_direction, lanes: [
                { ingredient: plate, stack_size: input.stack_size ?? 4, lane_end: { kind: "dead_end" }, supply_tiles: 9 }, { ingredient: null, stack_size: 4 }] }]),
            { id: 2, type: "turbo-transport-belt", lanes: [gear_lane, gear_lane] },
        ],
        chests: [{ id: 1, type: "infinity-chest", item_filter: [{ item_name: plate, request_count: 100 }] }],
        inserters: [
            ...IDS.map(id => ({ id, source: input !== null && id === 1 ? { type: "belt", id: 1 } : { type: "chest", id: 1 }, sink: { type: "machine", id }, ...arm,
                ...(id === 1 && { position: { x: 0.5, y: 0.5 } }) })),
            ...IDS.map(id => ({ id: id + 4, source: { type: "machine", id }, sink: { type: "belt", id: 2 }, ...arm, position: { x: 3 * id - 2.5, y: 4.5 } })),
        ],
        output_belt: { side_belt: { lane: "right", tiles: 2, left_curves: 1 }, stretches: [{ points: [
            ...[1, 2, 3, 4, 5, 6, 7, 8].map(drop => ({ ...(drop > 1 && { tiles: 3 }), side_load: [drop], lane: drop % 4 === 1 ? "left" : "right", layout: "side-straight" })),
            { tiles: 9, lane_end: { kind: "infinite" } },
        ] }] },
    });
}

const generate = (config: Config) => generateClockAlternatives(config, { logger: quiet });
const COPY_2_MISSES = "The output belt has no room where the output inserters of copy 2 drop. "
    + "They wait for room in 128 of their 713 swings in 64 periods. They miss 55 of the 768 swings their target needs.";

describe("an output belt too full for the output inserters of copies that share an input lane", () => {
    let full: ReturnType<typeof generate>;
    beforeAll(() => { full = generate(gears(168, { flow_direction: 4 })); });
    const textsOf = (clock: typeof full.alternatives[number]) => (clock.assessment.shared_lane_losses ?? []).map(loss => loss.text);

    it("leaves no clock stable at 168 a second, with the sentence of the output belt", () => {
        const [first, second] = full.alternatives;
        expect([first, second].map(clock => [clock.verdict, textsOf(clock)])).toEqual([["unstable", [COPY_2_MISSES]], ["unstable", [COPY_2_MISSES]]]);
        expect(full.alternatives.filter(clock => clock.verdict === "stable").map(clock => clock.id)).toEqual([]);
        expect(first.description).toContain(`It is not stable on its output belt. ${COPY_2_MISSES}`);
        expect(first.checked_lanes!.line.sentence).toBe("Checked with all 2 copies on the lanes they share. Every copy gets its items, and copy 2 misses swings at the output belt.");
        expect(first.checked_lanes!.copies_made!.items_per_second).toBeCloseTo(162, 1);
    });

    it("judges the first clock as it does where every assembler takes from the chest", () => {
        const [clock] = generate(gears(168, null)).alternatives;
        expect([clock.verdict, textsOf(clock)]).toEqual(["unstable", [COPY_2_MISSES]]);
    });

    it("keeps the clocks at 120 a second stable", () => {
        const clocks = generate(gears(120, { flow_direction: 4 })).alternatives;
        const run = clocks.filter(clock => clock.assessment.holds);
        expect(run.length).toBeGreaterThan(0);
        expect(run.map(clock => [clock.verdict, textsOf(clock)])).toEqual(run.map(() => ["stable", []]));
    });

    it("checks the shared input lane with all copies where the simulator cannot run the output belt, and says that the belt was not checked", () => {
        const build = gears(120, { flow_direction: 4 });
        const express = { ...build, belts: build.belts.map(belt => belt.id === 2 ? { ...belt, type: "express-transport-belt" } : belt) } as Config;
        const clock = generate(express).alternatives.find(it => it.assessment.holds)!;
        const { line, rows } = clock.checked_lanes!;
        expect([clock.verdict, textsOf(clock), line.output_belt]).toEqual(["stable", [], null]);
        expect(line.sentence).toBe("Checked with all 2 copies on the lanes they share. Every copy gets its items.");
        expect(rows.map(row => [row.belt_id, row.lane, row.provenance.run_kind, row.state])).toEqual([
            [1, 1, "copies_lanes", { kind: "holds", not_the_cause: false, steady_run_only: false }],
            ...[1, 2].map(lane => [2, lane, "none", { kind: "not_checked", reason: { code: "output_belt_not_modelled" } }]),
        ]);
    });

    // The planner refuses a lane this slow, so the clock is judged on it directly. With no flow direction stated the copies run
    // with the items moving each way, and the output belt is as full in both runs.
    it.each([true, false])("gives the losses at a lane too slow for the copies first, then the output belt's once (by rate: %s)", by_rate => {
        const { result } = full.alternatives[0];
        const config = { ...gears(168, { stack_size: 2 }), overrides: { terminal_swing_count: result.used_terminal_swing_count } };
        const { losses } = judgeSharedLanes(config, result.clock_windows, result.simulation_duration.exact_ticks ?? result.simulation_duration.ticks, quiet, { by_rate });
        expect(losses.map(loss => [loss.copy, loss.belt_id, loss.flow.x, loss.on_output_belt === true])).toEqual([[1, 1, 1, false], [1, 1, -1, false], [2, 2, 0, true]]);
        // the order is not that of the items short
        expect(losses[2].alone_items - losses[2].items).toBeGreaterThan(losses[0].alone_items - losses[0].items);
    });
});
