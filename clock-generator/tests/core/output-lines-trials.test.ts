import { expect, test } from "vitest";
import { ConfigSchema } from "../../src/config/schema";
import { parseConfig } from "../../src/config/loader";
import { planClockAlternatives } from "../../src/crafting/generate-blueprint";
import { quiet } from "../../src/crafting/generate-blueprint-test-helpers";
import { outputLinesOfRun } from "../../src/crafting/plan/core-result";
import { currentRunBackend } from "../../src/crafting/plan/run-backend";
import { itemRef, recipeRef } from "../../src/data/item-ref";
import { coreMissing } from "./core-backend";

type Request = { members?: Record<string, boolean> };

function gearBuild() {
    const plate = itemRef("iron-plate"), gear = itemRef("iron-gear-wheel");
    const arm = { prototype: "bulk-inserter", quality: "legendary", stack_size: 12 };
    const lane = (ingredient: typeof gear | null) => ({ ingredient, stack_size: 4, lane_end: { kind: "infinite" } });
    const sides = ["left", "right"] as const;
    return ConfigSchema.parse({
        setpoint: { item: gear, items_per_second: 2, copies: 1 },
        machines: [{ id: 1, recipe: recipeRef(gear.name), prototype: "assembling-machine-3", crafting_speed: 3, productivity: 0 }],
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: [lane(gear), lane(gear)] }],
        chests: [{ id: 1, type: "infinity-chest", item_filter: [{ item_name: plate, request_count: 100 }] }],
        inserters: [
            { ...arm, id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, filters: [plate] },
            ...sides.map((_, index) => ({
                ...arm, id: index + 2, source: { type: "machine", id: 1 },
                sink: { type: "belt", id: 1 }, filters: [gear],
            })),
        ],
        output_lines: {
            copies: 1, side_loads: [], splitters: [], fallbacks: [],
            lines: sides.flatMap(side => [
                { id: side, length: 256, feeds: `drain/${side}` },
                { id: `drain/${side}`, length: 128, end: "loader" },
            ]),
            drops: sides.map((line, index) => ({ inserter: index + 2, copy: 1, entity: null, line, spot: 128 })),
            terminal_lanes: sides.map((side, index) => ({ line: `drain/${side}`, belt: 1, lane: index + 1, physical: index + 1 })),
        },
    });
}

test.skipIf(coreMissing() !== undefined)("verdict trials skip output hands and the primary clock still reports them", async () => {
    const config = await parseConfig(JSON.stringify(gearBuild()));
    const core = currentRunBackend()!.core;
    const run = core.run, batch = core.batch;
    const omitted = new Map<string, string>();
    const check = (request: string, response: string) => {
        const parsed = JSON.parse(request) as Request;
        if (parsed.members?.output_lines === false) omitted.set(request, response);
    };
    core.run = request => {
        const response = run(request);
        check(request, response);
        return response;
    };
    if (batch !== undefined) {
        core.batch = requests => {
            const response = batch(requests);
            requests.forEach((request, index) => check(request, response.answers[index]));
            return response;
        };
    }
    try {
        const { primary } = planClockAlternatives(config, { logger: quiet });
        const clock_run = primary?.alternatives[0]?.result.clock_only_run;
        expect(clock_run && outputLinesOfRun(clock_run)?.statuses).toEqual([
            expect.objectContaining({ inserter: 2, status: "graph" }),
            expect.objectContaining({ inserter: 3, status: "graph" }),
        ]);
        let measured_traces = 0;
        let recorded_hands = 0;
        for (const [request, response] of omitted) {
            const parsed = JSON.parse(request) as Request;
            const { output_lines, loop_ledger: _measured_work, ...measured } = JSON.parse(run(JSON.stringify({
                ...parsed, members: { ...parsed.members, output_lines: true },
            })));
            if (output_lines !== undefined) {
                measured_traces++;
                recorded_hands += output_lines.hands.length;
            }
            const { loop_ledger: _original_work, ...original } = JSON.parse(response);
            expect(original).toStrictEqual(measured);
        }
        expect(measured_traces).toBeGreaterThan(1);
        expect(recorded_hands).toBeGreaterThan(0);
    } finally {
        core.run = run;
        core.batch = batch;
    }
});
