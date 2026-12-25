import { createHash } from "node:crypto";
import zlib from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FactorioBlueprint } from "../../blueprints/blueprint";
import { encodeBlueprintFile } from "../../blueprints/serde";
import { decodeBlueprintFileBrowser, encodeBlueprintFileBrowser } from "../../blueprints/serde-browser";
import { clockHash } from "./clock-identity";
import type { ClockSchedule } from "../installation";

const condition = (constant: number) => ({ first_signal: { type: "virtual", name: "signal-clock" }, constant, comparator: "<" });
const blueprint = {
    item: "blueprint", label: "A clock", description: "What the player reads", icons: [], version: 562949958402048,
    entities: Array.from({ length: 12 }, (_, index) => ({
        entity_number: index + 1, name: "decider-combinator", position: { x: index, y: 0 }, player_description: `window ${index}`,
        tags: { clock_generator_inserters: [index] },
        control_behavior: { decider_conditions: { conditions: [condition(index * 7)], outputs: [] } },
    })),
    wires: [[1, 1, 2, 1]],
} as unknown as FactorioBlueprint;
const schedule = { counted_ticks: 96, inserter_combinators: [] } as unknown as ClockSchedule;

afterEach(() => { vi.restoreAllMocks(); });

describe("the hash that names a clock", () => {
    it("is the same whatever bytes the compression library makes", () => {
        const deflate = zlib.deflateSync;
        const made = [1, 9].map(level => {
            vi.spyOn(zlib, "deflateSync").mockImplementation(data => deflate(data, { level }));
            return { text: encodeBlueprintFile({ blueprint }), hash: clockHash({ blueprint, schedule }) };
        });
        expect(made[0].text).not.toBe(made[1].text);
        expect(made[0].hash).toBe(made[1].hash);
        // and a clock read back from either string, or from the page's own encoder, is the same clock
        for (const text of [...made.map(it => it.text), encodeBlueprintFileBrowser({ blueprint })]) {
            expect(clockHash({ blueprint: decodeBlueprintFileBrowser(text).blueprint!, schedule })).toBe(made[0].hash);
        }
    });

    it("leaves out the text and the tags, and moves with a condition, a wire or the schedule", () => {
        const hash = clockHash({ blueprint, schedule });
        const withEntities = (edit: object) => ({ ...blueprint, entities: blueprint.entities.map((entity, index) => index ? entity : { ...entity, ...edit }) }) as FactorioBlueprint;
        expect(clockHash({ blueprint: { ...withEntities({ player_description: "other", tags: {} }), label: "B", description: "C" }, schedule })).toBe(hash);
        expect(clockHash({ blueprint: withEntities({ control_behavior: { decider_conditions: { conditions: [condition(1)], outputs: [] } } }), schedule })).not.toBe(hash);
        expect(clockHash({ blueprint: { ...blueprint, wires: [] }, schedule })).not.toBe(hash);
        expect(clockHash({ blueprint, schedule: { ...schedule, counted_ticks: 97 } })).not.toBe(hash);
    });

    it("is the sha256 of the stripped blueprint and the schedule as JSON", () => {
        const entity = { entity_number: 1, name: "constant-combinator", position: { x: 0, y: 0 } };
        const clock = {
            blueprint: { item: "blueprint", label: "A", entities: [{ ...entity, player_description: "text" }], version: 1 } as unknown as FactorioBlueprint,
            schedule: { counted_ticks: 8 } as unknown as ClockSchedule,
        };
        const text = '{"blueprint":{"blueprint":{"item":"blueprint","entities":[{"entity_number":1,"name":"constant-combinator","position":{"x":0,"y":0}}],'
            + '"version":1}},"schedule":{"counted_ticks":8}}';
        expect(clockHash(clock)).toBe(createHash("sha256").update(text).digest("hex"));
    });
});
