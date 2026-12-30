import { describe, expect, it } from "vitest";
import { ConfigSchema } from "./schema";
import type { Config } from "./index";
import { beltPickupSinkRefusal, insertersScopeProblem } from "./inserter-scope";
import { pasteRefusals } from "./paste-refusals";

const SUPPORTED = { status: "supported", model: "belt", model_version: 1, entity_type: "transport-belt" };
const captured = (reason: string) => ({ pickup_capture: { status: "unsupported", entity_type: "transport-belt", reason } });
const blacklist = { filters: [{ name: "iron-plate", quality: "normal" }], filter_mode: "blacklist" };

/** A gear machine fed from belt 1 of iron plates, and its output into an infinity chest; `inserters` replaces the inserters */
const build = (inserters: object[], belts?: object[]): Config => ConfigSchema.parse({
    setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
    machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, crafting_speed: 1, productivity: 0 }],
    inserters,
    belts: belts ?? [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4, lane_end: { kind: "infinite" } }, { ingredient: null, stack_size: 4 }] }],
    chests: [{ id: 1, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true }],
});
const fromBelt = (id: number, source: object = {}, more: object = {}) => ({ id, source: { type: "belt", id: 1, pickup_length: 1, near_lane: 1, ...source }, sink: { type: "machine", id: 1 }, stack_size: 16, ...more });
const intoChest = (id: number, more: object = {}) => ({ id, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 1 }, stack_size: 16, ...more });

describe("the refusals of the inserters of a build that a paste would make", () => {
    it("names a bend capture, a side-loaded capture and a blacklist each once, and a supported capture not at all", () => {
        const config = build([
            fromBelt(1, captured("bend")),
            fromBelt(2, captured("side-loaded")),
            intoChest(3, blacklist),
            fromBelt(4, { pickup_capture: SUPPORTED }),
        ]);
        const causes = pasteRefusals(config);
        expect(causes.map((c) => c.inserter_ids)).toEqual([[1], [2], [3]]);
        // the captures, each with the problem of its capture; the side-loaded one, refused twice by the engine, has its capture cause only
        expect(causes[0].text).toMatch(/^Pickup captured as unsupported \(transport-belt: bend\)/);
        expect(causes[1].text).toMatch(/^Pickup captured as unsupported \(transport-belt: side-loaded\)/);
        expect(causes[2].text).toMatch(/^Inserter 3: `filter_mode` "blacklist" is refused/);
    });

    it("gives the text of insertersScopeProblem where no inserter has a capture cause", () => {
        const config = build([fromBelt(1), intoChest(2, blacklist)]);
        const scope = insertersScopeProblem(config);
        expect(scope).not.toBeNull();
        expect(pasteRefusals(config)).toEqual([{ inserter_ids: [2], text: scope, kind: "scope" }]);
    });

    it("refuses a belt pickup by a normal fast inserter for its kind, with no capture cause, as insertersScopeProblem does", () => {
        // a recorded belt whose two lanes carry the machine's ingredient with different belt stack sizes, and no pickup layout
        const config = build([fromBelt(1, { pickup_capture: SUPPORTED }, { prototype: "fast-inserter", quality: "normal" }), intoChest(2)],
            [{ id: 1, type: "turbo-transport-belt", lanes: [
                { ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 1, lane_end: { kind: "infinite" } },
                { ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4, lane_end: { kind: "infinite" } },
            ] }]);
        const scope = insertersScopeProblem(config);
        expect(scope).not.toBeNull();
        expect(scope).toContain("picking up from a belt with a normal fast-inserter");
        const causes = pasteRefusals(config);
        expect(causes).toHaveLength(1);
        expect(causes[0]).toEqual({ inserter_ids: [1], text: scope, kind: "scope" });
    });

    it("gives the whole build's refusal of a belt pickup onto a belt as one cause, with its inserters and its message", () => {
        const config = build([
            fromBelt(1),
            { id: 2, source: { type: "belt", id: 1, pickup_length: 1, near_lane: 1 }, sink: { type: "belt", id: 2 }, stack_size: 16 },
            intoChest(3),
        ], [
            { id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4, lane_end: { kind: "infinite" } }, { ingredient: null, stack_size: 4 }] },
            { id: 2, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }, { ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }] },
        ]);
        const refusal = beltPickupSinkRefusal(config);
        expect(refusal).not.toBeNull();
        expect(pasteRefusals(config)).toEqual([{ inserter_ids: refusal!.inserter_ids, text: refusal!.message, kind: "scope" }]);
    });

    describe("for a pickup in front of the last tile of a straight belt", () => {
        const plates = (lane_end: string) => ({ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4, lane_end: { kind: lane_end } });
        const front = (source: object = {}, more: object = {}) => fromBelt(1, { pickup_layout: "front-straight-end", front_end_supply: "kept_fed", ...source }, more);
        const refusalsOf = (inserter: object, ends = ["dead_end", "dead_end"]) => pasteRefusals(build([inserter, intoChest(2)], [{ id: 1, type: "turbo-transport-belt", lanes: ends.map(plates) }]));

        it("gives no cause within the engine's limits", () => {
            expect(refusalsOf(front())).toEqual([]);
        });

        it.each<[string, object, string[] | undefined, string]>([
            ["a lane that goes on", front(), ["dead_end", "infinite"], "Both lanes must have a dead end."],
            ["a hand that was not recorded", front({}, { stack_size: 8 }), undefined, "This front pickup requires a hand of 16."],
            ["no supply", front({ front_end_supply: undefined }), undefined, "Choose kept-fed supply for this front pickup."],
            ["no supply, before the hand", front({ front_end_supply: undefined }, { stack_size: 8 }), undefined, "Choose kept-fed supply for this front pickup."],
            ["the hand, before the filter mode", front({}, { stack_size: 8, ...blacklist }), undefined, "This front pickup requires a hand of 16."],
        ])("names %s in the engine's words", (_, inserter, ends, words) => {
            expect(refusalsOf(inserter, ends)).toEqual([{ inserter_ids: [1], text: `Inserter 1, Belt 1. ${words}`, kind: "scope" }]);
        });
    });

    it("gives no cause for a build that is in scope", () => {
        expect(pasteRefusals(build([fromBelt(1, { pickup_capture: SUPPORTED }), intoChest(2)]))).toEqual([]);
    });

    it("gives the idle belt pickup into a removing infinity chest as one cause", () => {
        const ironBelt = (id: number) => ({ id, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }, { ingredient: null, stack_size: 4 }] });
        const config = build([fromBelt(1), intoChest(2), fromBelt(6, { id: 2 }, { sink: { type: "chest", id: 1 }, filters: [{ name: "copper-plate", quality: "normal" }] })],
            [ironBelt(1), ironBelt(2)]);
        expect(pasteRefusals(config)).toEqual([{ kind: "scope", inserter_ids: [6],
            text: "Inserter 6 picks up nothing: its filters leave out every item on Belt 2. "
                + "Chest 1 removes unfiltered items, so this build cannot be clocked. Remove Inserter 6." }]);
    });
});
