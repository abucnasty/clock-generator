import { game_fixture_paths } from "../../../tests/game/helpers/fixture-paths";
import { beforeAll, describe, expect, it } from "vitest";
import { loadConfigFromFile } from "../../config/loader";
import { withEveryLaneEnd } from "../../entities/traits/lane-ends";
import { Config } from "../../config";
import { simulateRecording } from "../../verification/simulated-recording";
import { outputPerWindowCycle, recipesMaking } from "../../harness/recording-output";
import { Entity } from "../../entities";
import { createEntityRegistryFromConfig } from "./config-registry";
import { PartScenario } from "../../../tests/core/part-scenario";
import { isDeadEnd } from "../../entities/traits/lane-facts";

const SAMPLE = game_fixture_paths.DIFFERENT_ITEMS_CONFIG;
// The old default: measured at 480–528 instead of 528 per window cycle on both moving underground endpoints.
const OLD_WINDOWS = {
    "inserter:1": Array.from({ length: 11 }, (_, k) => ({ start: 1 + 96 * k, end: 37 + 96 * k })),
    "inserter:2": [[13, 51], [109, 147], [217, 244], [301, 339], [346, 362], [409, 425], [434, 461],
        [521, 548], [609, 636], [697, 724], [793, 820], [889, 916], [985, 1012]].map(([start, end]) => ({ start, end })),
};
let config: Config;
beforeAll(async () => { config = await loadConfigFromFile(SAMPLE); });

function outputCounts(config: Config): Set<number> {
    const recording = simulateRecording(config, OLD_WINDOWS, 1056, 36_960);
    return new Set(outputPerWindowCycle(recording, recipesMaking(config, config.setpoint.item)).slice(-20).map(p => p.items));
}

describe("moving pickup affects the verdict of the old default clock", () => {
    it("keeps pickup holes when the runner replaces inserter controls", () => {
        const input = createEntityRegistryFromConfig(config).getAll().filter(Entity.isInserter)
            .find(ins => ins.source.entity_id.type === "belt")!;
        const inserter = input.entity_id.id;
        const part = new PartScenario(config);
        const take = (tick: number) => part.read<number>({take_moving_stock: {inserter, lane: 0, tick, capacity: 4}});
        take(0);
        take(1);
        const before = part.read({pickup_stock: {inserter, lane: 0, tick: 1}});
        part.write({swap_to_always: {}});
        const after = part.read({pickup_stock: {inserter, lane: 0, tick: 1}});
        const left = take(2);
        part.run();
        expect(after()).toEqual(before());
        expect(left()).toBe(0);
    });

    it("finds missed output hands when reachable input stacks replace the infinite pickup supply", () => {
        const counts = outputCounts(config);
        expect(Math.min(...counts)).toBeLessThan(528);
        expect(counts.has(528)).toBe(true);
    });

    it("retains the recorded backed-up behavior when the config says its input belts are backed up", () => {
        expect(outputCounts(withEveryLaneEnd(config, "dead_end"))).toEqual(new Set([528]));
    });

    it("uses straight-belt timing for omitted geometry, including direct unparsed engine inputs", () => {
        const omitted = { ...config, inserters: config.inserters.map(inserter => {
            if (inserter.source.type !== "belt") return inserter;
            const { pickup_length: _length, pickup_layout: _layout, ...source } = inserter.source;
            void _length;
            return { ...inserter, source };
        }) };
        const straight: Config = { ...omitted, inserters: omitted.inserters.map(inserter => inserter.source.type === "belt"
            ? { ...inserter, source: { ...inserter.source, pickup_length: 1, pickup_layout: "side-straight" } } : inserter) };
        expect(outputCounts(omitted)).toEqual(outputCounts(straight));
        const input = createEntityRegistryFromConfig(omitted).getAll().filter(Entity.isInserter)
            .find(ins => ins.source.entity_id.type === "belt")!;
        expect(input.pickup_length).toBe(1);
        expect(input.belt_lane_facts!.every(isDeadEnd)).toBe(false);
    });
});
