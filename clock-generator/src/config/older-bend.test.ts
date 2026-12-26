import { describe, expect, it } from "vitest";
import { Entity } from "../entities";
import { createEntityRegistryFromConfig } from "../crafting/sequence/config-registry";
import { validateConfig } from "../crafting/plan/validate-config";
import { OLDER_BEND_CAPTURE, OLDER_BENDS, olderBendBuild } from "../../tests/config/older-bends";
import { beltPickupNotTestedNote, uncalibratedBeltPickups } from "./pickup-calibration";
import { currentPickupSource, normalizePickupCaptureConfig } from "./pickup-capture";
import { ConfigSchema } from "./schema";

const converted = { pickup_layout: "bend-right-upstream", pickup_length: 1, pickup_lane_lines: [1, 2], near_lane: 1 };
const plain = OLDER_BENDS[0];
const withSource = (fields: object) => {
    const build = olderBendBuild(plain);
    return { ...build, inserters: build.inserters.map(row => row.id === 1 ? { ...row, source: { ...row.source, ...fields } } : row) };
};

describe("a saved build with a right bend's upstream pickup that does not name its physical lines", () => {
    it.each(OLDER_BENDS)("loads with the lines and builds with $name", bend => {
        for (const captured of [true, false]) {
            const saved = olderBendBuild(bend, captured);
            const before = structuredClone(saved);
            const config = ConfigSchema.parse(saved);
            expect(saved).toEqual(before);
            expect(config.inserters[0].source).toMatchObject(converted);
            expect((config.inserters[0].source as { pickup_capture?: object }).pickup_capture).toEqual(captured ? { ...OLDER_BEND_CAPTURE, model_version: 4 } : undefined);
            expect(() => validateConfig(config)).not.toThrow();
            expect(createEntityRegistryFromConfig(config).getAll().find(Entity.isInserter)).toMatchObject({ pickup_lane_lines: [1, 2], near_lane: 1 });
            expect(ConfigSchema.parse(JSON.parse(JSON.stringify(config)))).toEqual(config);
        }
    });

    it.each(OLDER_BENDS)("keeps its \"not tested\" note, or none, with $name", bend => {
        const note = beltPickupNotTestedNote(uncalibratedBeltPickups(ConfigSchema.parse(olderBendBuild(bend))));
        if (bend.not_tested === undefined) expect(note).toBeNull();
        else expect(note).toMatch(bend.not_tested);
    });

    it("names one line for a belt of one lane", () => {
        const source = { type: "belt", id: 1, near_lane: 1, pickup_layout: "bend-right-upstream" };
        expect(currentPickupSource(source, [{ id: 1, lanes: [{}] }])).toEqual({ ...source, pickup_length: 1, pickup_lane_lines: [1] });
        expect(currentPickupSource(source, undefined)).toEqual({ ...source, pickup_length: 1, pickup_lane_lines: [1, 2] });
    });

    it.each([
        ["lane 2 first", { near_lane: 2 }],
        ["no first lane", { near_lane: undefined }],
        ["a capture of version 2", { pickup_capture: { ...OLDER_BEND_CAPTURE, model_version: 2 } }],
        ["a capture of version 4", { pickup_capture: { ...OLDER_BEND_CAPTURE, model_version: 4 } }],
        ["a capture of an underground belt", { pickup_capture: { ...OLDER_BEND_CAPTURE, entity_type: "underground-belt" } }],
        ["the capture at a straight belt", { pickup_layout: "side-straight" }],
        ["the capture at another bend", { pickup_layout: "bend-left-upstream" }],
        ["lines and the older capture version", { pickup_lane_lines: [1, 2] }],
    ])("stays as it is and is refused with %s", (_name, fields) => {
        const saved = withSource(fields);
        expect(normalizePickupCaptureConfig(saved)).toEqual(saved);
        expect(ConfigSchema.safeParse(saved).success).toBe(false);
    });

    it("keeps an unsupported capture and its refusal", () => {
        const saved = withSource({ pickup_capture: { status: "unsupported", reason: "bend", entity_type: "transport-belt" } });
        expect(normalizePickupCaptureConfig(saved)).toEqual(saved);
    });
});
