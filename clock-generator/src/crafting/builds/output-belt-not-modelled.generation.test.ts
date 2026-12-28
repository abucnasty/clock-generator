import { describe, expect, it } from "vitest";
import { type Config, ConfigSchema } from "../../config/schema";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { quiet } from "../generate-blueprint-test-helpers";

const gear = { name: "iron-gear-wheel", quality: "normal" }, plate = { name: "iron-plate", quality: "normal" };

/** Two copies of one assembler that makes iron gear wheels from a chest, each with a side belt onto the output belt the config states */
function gears(type: string): Config {
    const arm = { prototype: "stack-inserter", quality: "legendary", stack_size: 16 };
    return ConfigSchema.parse({
        format: 2,
        setpoint: { item: gear, items_per_second: 4, copies: 2, copy_offset: { x: 4, y: 0 } },
        machines: [{ id: 1, recipe: gear, prototype: "assembling-machine-3", crafting_speed: 1.25, productivity: 0, position: { x: 0.5, y: 0.5 } }],
        belts: [{ id: 1, type, lanes: [{ ingredient: gear, stack_size: 4, lane_end: { kind: "infinite" } }, { ingredient: null, stack_size: 4 }] }],
        chests: [{ id: 1, type: "infinity-chest", item_filter: [{ item_name: plate, request_count: 100 }] }],
        inserters: [
            { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, ...arm },
            { id: 2, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 1 }, ...arm },
        ],
        output_belt: { side_belt: { lane: "right", tiles: 2 }, stretches: [{ points: [
            { side_load: [1, 2], lane: "right", layout: "side-straight" }, { tiles: 2, lane_end: { kind: "infinite" } }] }] },
    });
}

describe("a stated output belt that the simulator cannot run", () => {
    it("is left out of the check of all copies, and every clock says so", () => {
        const [express, turbo] = ["express-transport-belt", "turbo-transport-belt"].map(type => generateClockAlternatives(gears(type), { logger: quiet }).alternatives);
        const verdicts = express.map(clock => [clock.id, clock.verdict]);
        expect(verdicts).toEqual(turbo.map(clock => [clock.id, clock.verdict]));
        expect(verdicts).toEqual(expect.arrayContaining([["takt_batches_observed", "stable"], ["time_study_windows", "stable"]]));
        const notesOf = (clock: typeof express[number]) => clock.insights.filter(insight => insight.id === "output-belt-not-checked").map(insight => [insight.scope, insight.title]);
        for (const clock of express) {
            expect(clock.assessment.shared_lane_losses, clock.id).toBeUndefined();
            expect(notesOf(clock), clock.id).toEqual([["build", "The output belt was not checked"]]);
            expect(clock.checked_lanes!.line, clock.id).toMatchObject({ run_with_copies: false, output_belt: null });
            expect(clock.checked_lanes!.rows.map(row => row.state), clock.id).toEqual([clock.assessment.holds
                ? { kind: "not_checked", reason: { code: "output_belt_not_modelled" } } : { kind: "not_run", reason: { code: "one_copy_does_not_hold" } }]);
        }
        expect(turbo.flatMap(notesOf)).toEqual([]);
    });
});
