import { expect, it } from "vitest";
import { pastedUndergroundOneLane, TAKER, type UndergroundOneLane } from "../../tests/import/paste-clock/underground-one-lane";
import { insertersScopeProblem } from "../config/inserter-scope";
import { ConfigSchema } from "../config/schema";
import { itemRef } from "../data/item-ref";

const HANDS = { "inserter": 4, "long-handed-inserter": 4, "fast-inserter": 4, "bulk-inserter": 12, "stack-inserter": 16 };

/** The paste, its inserter beside the underground belt, and whether the page refuses the build */
function pasted(build: UndergroundOneLane) {
    const made = pastedUndergroundOneLane(build);
    const id = made.entities.find(entity => entity.entity_number === TAKER)?.row?.id;
    const config = ConfigSchema.parse({
        setpoint: { item: itemRef("iron-gear-wheel"), items_per_second: 1, copies: 1 },
        machines: made.machines, belts: made.belts, inserters: made.inserters, chests: made.chests,
    });
    const taker = config.inserters.find(inserter => inserter.id === id);
    if (taker?.source.type !== "belt") throw new Error("The paste has no inserter that takes from the belt");
    const { source } = taker;
    return { questions: made.questions, taker, source, belt: config.belts.find(belt => belt.id === source.id), problem: insertersScopeProblem(config) };
}

const kinds = Object.entries(HANDS).flatMap(([prototype, hand]) => ["normal", "legendary"].flatMap(quality =>
    (["near", "far"] as const).map(lane => ({ prototype, hand, quality, lane }))));

it.each(kinds)("a pasted $quality $prototype beside an underground entrance takes the $lane lane and runs", ({ prototype, hand, quality, lane }) => {
    const { questions, taker, source, belt, problem } = pasted({ prototype, quality, end: "entrance", lane });
    expect(questions).toEqual([]);
    expect(taker).toMatchObject({ prototype, quality, stack_size: hand });
    expect(source).toMatchObject({ pickup_layout: "side-entrance", pickup_length: 0.5, near_lane: 1 });
    expect(belt?.lanes.map(it => it.ingredient?.name ?? null)).toEqual(lane === "near" ? ["iron-plate", null] : [null, "iron-plate"]);
    expect(problem).toBeNull();
});

it.each(kinds)("a pasted $quality $prototype beside an underground exit is read on the $lane lane", ({ prototype, quality, lane }) => {
    const { questions, source, problem } = pasted({ prototype, quality, end: "exit", lane });
    expect(questions).toEqual([]);
    expect(source).toMatchObject({ pickup_layout: "side-exit", pickup_length: 0.5, near_lane: 1 });
    if (prototype === "stack-inserter" && quality === "legendary") expect(problem).toBeNull();
    else expect(problem).toContain("beside an underground belt, with its item on one lane only, is not supported yet");
});
