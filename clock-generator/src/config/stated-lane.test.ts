import { describe, expect, it } from "vitest";
import { itemRef } from "../data/item-ref";
import { buildLanesOf } from "../crafting/shared-lanes/checked-lanes-types";
import { withUnstatedLaneEnds } from "../entities/traits/lane-ends";
import { laneFactsOf } from "../entities/traits/lane-facts";
import type { LaneRole } from "../entities/traits/lane-role";
import { pickupLaneEnds } from "./pickup-capture";
import { BeltConfigSchema, type Config } from "./schema";
import { endGiverOf, statedEndOf } from "./stated-lane";

type Row = { ingredient?: unknown; lane_end?: unknown; consumption_per_second?: number };
const plates = { ingredient: itemRef("iron-plate") };
const empty = { ingredient: null };
const end = (kind: string) => ({ lane_end: { kind } });
const setpoint = { consumption_per_second: 5 };

const beltOf = (lanes: readonly Row[]) => ({ id: 1, type: "turbo-transport-belt", lanes: lanes.map(lane => ({ stack_size: 4, ...lane })) }) as unknown as Config["belts"][number];
const buildOf = (lanes: readonly Row[]) => ({ setpoint: { item: itemRef("iron-gear-wheel"), items_per_second: 1, copies: 1 },
    machines: [], inserters: [], chests: [], belts: [beltOf(lanes)] }) as unknown as Config;

/** The end of lane 1 as each reader has it: for a pickup, by the roles given, and with every end not stated made infinite */
const readers = {
    pickup: (lanes: readonly Row[]) => pickupLaneEnds(lanes as never)[0],
    facts: (lanes: readonly Row[], roles: readonly (LaneRole | null)[] = [null, null]) =>
        laneFactsOf(buildOf(lanes), { of: (_belt, lane) => roles[lane - 1] }).lanesOf(1)[0].lane_end.kind,
    made_infinite: (lanes: readonly Row[]) => withUnstatedLaneEnds(buildOf(lanes), "infinite").belts[0].lanes[0].lane_end?.kind,
    given_by: (lanes: readonly Row[]) => buildLanesOf(buildOf(lanes))[0].end_given_by,
};

describe("the end of a lane", () => {
    it.each<[string, Row, string, string, string, string | undefined, string]>([
        // the lane, what it states, then its end at a pickup, by a role of none, with the ends not stated made infinite, and its giver
        ["nothing", plates, "not_stated", "dead_end", "infinite", "infinite", "role"],
        ["a dead end", { ...plates, ...end("dead_end") }, "dead_end", "dead_end", "dead_end", "dead_end", "lane"],
        ["an infinite end", { ...plates, ...end("infinite") }, "infinite", "infinite", "infinite", "infinite", "lane"],
        ["an end not known", { ...plates, ...end("unknown") }, "unknown", "unknown", "unknown", "unknown", "lane"],
        ["a secondary setpoint", { ...plates, ...setpoint }, "secondary_setpoint", "infinite", "infinite", undefined, "export"],
        ["a secondary setpoint of 0", { ...plates, consumption_per_second: 0 }, "secondary_setpoint", "infinite", "infinite", undefined, "export"],
        ["both, in a draft", { ...plates, ...end("dead_end"), ...setpoint }, "dead_end", "dead_end", "dead_end", "dead_end", "lane"],
    ])("that states %s", (_name, row, stated, pickup, facts, made_infinite, given_by) => {
        const lanes = [row, { ...plates, ...end("unknown") }];
        expect(statedEndOf(row as never)).toBe(stated);
        expect(readers.pickup(lanes)).toBe(pickup);
        expect(readers.facts(lanes)).toBe(facts);
        expect(readers.made_infinite(lanes)).toBe(made_infinite);
        expect(readers.given_by(lanes)).toBe(given_by);
        // an empty lane beside it has the same end from the same giver, and is left as it is
        expect(readers.pickup([empty, row])).toBe(pickup);
        expect(readers.facts([empty, row])).toBe(facts);
        expect(readers.made_infinite([empty, row])).toBeUndefined();
        expect(readers.given_by([empty, row])).toBe(given_by);
    });

    it("that is empty is its own where it states one, or where the other lane has no item", () => {
        const dead_end = { ...plates, ...end("dead_end") };
        expect(readers.pickup([{ ...empty, ...setpoint }, dead_end])).toBe("infinite");
        expect(readers.given_by([{ ...empty, ...end("unknown") }, dead_end])).toBe("lane");
        const beside_empty = [empty, { ...empty, ...end("unknown") }];
        expect(readers.pickup(beside_empty)).toBe("dead_end");
        expect(readers.facts(beside_empty)).toBe("infinite");
        expect(readers.made_infinite(beside_empty)).toBe("infinite");
        expect(readers.given_by(beside_empty)).toBe("role");
    });

    it("that is empty comes from the role of the lane that gives it", () => {
        expect(readers.facts([empty, plates], [null, "input"])).toBe("dead_end");
        expect(readers.facts([empty, plates], ["input", null])).toBe("infinite");
        expect(readers.facts([plates, empty], ["input", null])).toBe("dead_end");
    });

    it("whose item a draft leaves out is its own, and at a pickup that of the other lane", () => {
        const lanes = [{}, { ...plates, ...end("unknown") }];
        expect(endGiverOf(lanes as never, 0)).toBe(0);
        expect(readers.facts(lanes)).toBe("infinite");
        expect(readers.made_infinite(lanes)).toBe("infinite");
        expect(readers.given_by(lanes)).toBe("role");
        expect(readers.pickup(lanes)).toBe("unknown");
    });

    it("that is empty is that of a lane beside it whose item a draft leaves out, and at a pickup its own", () => {
        const lanes = [empty, end("unknown")];
        expect(endGiverOf(lanes as never, 0)).toBe(1);
        expect(readers.facts(lanes)).toBe("unknown");
        expect(readers.made_infinite(lanes)).toBeUndefined();
        expect(readers.given_by(lanes)).toBe("lane");
        expect(readers.pickup(lanes)).toBe("dead_end");
    });

    it("may be left out but not null: the schema refuses it, and a reader that is given it throws", () => {
        const lanes = [{ ...plates, lane_end: null }, plates];
        expect(BeltConfigSchema.safeParse(beltOf([plates, plates])).success).toBe(true);
        expect(BeltConfigSchema.safeParse(beltOf(lanes)).success).toBe(false);
        for (const read of Object.values(readers)) expect(() => read(lanes)).toThrow(TypeError);
    });
});
