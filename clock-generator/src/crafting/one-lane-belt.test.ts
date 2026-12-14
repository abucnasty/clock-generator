import { describe, expect, it } from "vitest";
import { Config, ConfigSchema } from "../config/schema";
import { OpenRange } from "../data-types";
import { Entity } from "../entities";
import { everyInputLaneIsDeadEnd, withUnstatedLaneEnds } from "../entities/traits/lane-ends";
import { laneFactsOfConfig } from "../entities/traits/build-traits";
import { isDeadEnd } from "../entities/traits/lane-facts";
import { backpressureHandTicks } from "./clock";
import { countedInserters } from "./inserter-counters";
import { movingPickupPhaseStarts } from "./moving-pickup-phase-starts";
import { clockBeltOf } from "./plan/unclocked-run";
import { createEntityRegistryFromConfig } from "./sequence/config-registry";

type Lane = Config["belts"][number]["lanes"][number];

const iron = (fields: Partial<Lane> = {}): Lane => ({ ingredient: "iron-plate", stack_size: 1, ...fields });

/** One machine fed by one inserter from belt 1, which has the lanes given; with a dead end (`backed`) or an infinite end on each lane that states none, where `backed` is given */
function configOf(lanes: Lane[], backed?: boolean): Config {
    const config = ConfigSchema.parse({
        setpoint: { item: "iron-gear-wheel", items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: "iron-gear-wheel", crafting_speed: 1, productivity: 0 }],
        inserters: [{ id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 } }],
        belts: [{ id: 1, type: "transport-belt", lanes }],
    }) as Config;
    return backed === undefined ? config : withUnstatedLaneEnds(config, backed ? "dead_end" : "infinite");
}

/** Whether every input lane of the config is a dead end, by the ends its lane facts give */
const inputLanesAreDeadEnds = (config: Config) => everyInputLaneIsDeadEnd(config, laneFactsOfConfig(config));

/** The belt a clock is made for when the belt-fed inserter has a window */
function clockBelt(config: Config) {
    const registry = createEntityRegistryFromConfig(config);
    const inserter = registry.getAll().find(Entity.isInserter)!;
    return clockBeltOf(config, registry, new Map([[inserter.entity_id.id, [OpenRange.from(0, 10)]]]));
}

/** What the belt-fed inserter of the config reads of its belt's lanes */
function pickupOf(config: Config) {
    const inserter = createEntityRegistryFromConfig(config).getAll().find(Entity.isInserter)!;
    return {
        lane_ends: inserter.belt_lane_facts!.map(facts => facts.lane_end.kind),
        has_backpressure: countedInserters(config)[0].pickup_has_backpressure,
        hand_ticks: backpressureHandTicks(createEntityRegistryFromConfig(config)).size > 0,
    };
}

describe("a belt that states one lane", () => {
    it("is refused: every belt states two lanes", () => {
        expect(() => configOf([iron()])).toThrow();
    });
});

describe("a belt with an item on one lane and an empty lane", () => {
    const empty = (fields: Partial<Lane> = {}): Lane => ({ ingredient: "", stack_size: 1, ...fields });
    const one = (first: Lane, backed?: boolean) => configOf([first, empty()], backed);

    it("holds a fact for each of its two lanes", () => {
        for (const backed of [true, false, undefined]) {
            expect(laneFactsOfConfig(one(iron(), backed)).lanesOf(1)).toHaveLength(2);
        }
    });

    it("is backed up where its lane is a dead end, stated on the lane, stated for the whole build or by its role, and gets a clock for backed-up belts", () => {
        // a lane an inserter takes from that states no end is an input lane: a dead end; the empty lane has the end of the other lane
        for (const config of [one(iron({ lane_end: { kind: "dead_end" } })), one(iron(), true), one(iron())]) {
            expect(inputLanesAreDeadEnds(config)).toBe(true);
            expect(clockBelt(config)).toEqual({ kind: "backed_up" });
            expect(pickupOf(config)).toEqual({ lane_ends: ["dead_end", "dead_end"], has_backpressure: true, hand_ticks: true });
        }
    });

    it("moves where its lane is an infinite end, stated on the lane or for the whole build", () => {
        for (const config of [one(iron(), false), one(iron({ lane_end: { kind: "infinite" } }))]) {
            expect(inputLanesAreDeadEnds(config)).toBe(false);
            expect(clockBelt(config)).toEqual({ kind: "moving" });
            expect(pickupOf(config)).toEqual({ lane_ends: ["infinite", "infinite"], has_backpressure: false, hand_ticks: false });
        }
    });

    it("moves where its lane states an infinite end and the config's belts are backed up, its empty lane taking the dead end of the build", () => {
        const config = one(iron({ lane_end: { kind: "infinite" } }), true);
        expect(inputLanesAreDeadEnds(config)).toBe(false);
        expect(clockBelt(config)).toEqual({ kind: "moving" });
        expect(pickupOf(config)).toEqual({ lane_ends: ["infinite", "dead_end"], has_backpressure: false, hand_ticks: false });
        // a pickup with a dead-end lane gets no varied starts; an empty lane that states an infinite end keeps them
        expect([...movingPickupPhaseStarts(config)]).toHaveLength(0);
        const both_moving = configOf([iron({ lane_end: { kind: "infinite" } }), empty({ lane_end: { kind: "infinite" } })], true);
        expect([...movingPickupPhaseStarts(both_moving)].length).toBeGreaterThan(0);
    });
});

describe("a belt that states two lanes", () => {
    const two = (first: Lane, second: Lane, backed?: boolean) => configOf([first, second], backed);

    it("is backed up only where both lanes are dead ends", () => {
        const dead_end = iron({ lane_end: { kind: "dead_end" } });
        expect(inputLanesAreDeadEnds(two(dead_end, dead_end))).toBe(true);
        expect(clockBelt(two(dead_end, dead_end))).toEqual({ kind: "backed_up" });
        expect(pickupOf(two(dead_end, dead_end))).toEqual({ lane_ends: ["dead_end", "dead_end"], has_backpressure: true, hand_ticks: true });
    });

    it("moves where one lane is a dead end and the other an infinite end", () => {
        const infinite = iron({ lane_end: { kind: "infinite" } });
        for (const config of [two(iron({ lane_end: { kind: "dead_end" } }), infinite), two(infinite, iron({ lane_end: { kind: "dead_end" } }))]) {
            expect(inputLanesAreDeadEnds(config)).toBe(false);
            expect(clockBelt(config)).toEqual({ kind: "moving" });
            expect(pickupOf(config).has_backpressure).toBe(false);
        }
    });

    it("keeps a stated lane with no item as a lane, with the end it states, the build states for it or the other lane has", () => {
        const empty = (fields: Partial<Lane> = {}) => ({ ingredient: "", stack_size: 1, ...fields });
        const dead_end = iron({ lane_end: { kind: "dead_end" } });
        // a lane with no item that states no end has the end of the other lane
        expect(inputLanesAreDeadEnds(two(dead_end, empty()))).toBe(true);
        expect(clockBelt(two(dead_end, empty()))).toEqual({ kind: "backed_up" });
        expect(laneFactsOfConfig(two(dead_end, empty())).lanesOf(1).map(facts => isDeadEnd(facts))).toEqual([true, true]);
        expect(laneFactsOfConfig(two(iron({ lane_end: { kind: "infinite" } }), empty())).lanesOf(1).map(facts => isDeadEnd(facts))).toEqual([false, false]);
        expect(inputLanesAreDeadEnds(two(dead_end, empty({ lane_end: { kind: "infinite" } })))).toBe(false);
        expect(inputLanesAreDeadEnds(two(dead_end, empty({ lane_end: { kind: "dead_end" } })))).toBe(true);
        expect(inputLanesAreDeadEnds(two(iron(), empty(), true))).toBe(true);
        // an infinite end stated on every lane that states none reaches the lane with no item too
        expect(laneFactsOfConfig(two(dead_end, empty(), false)).lanesOf(1).map(facts => isDeadEnd(facts))).toEqual([true, false]);
    });
});
