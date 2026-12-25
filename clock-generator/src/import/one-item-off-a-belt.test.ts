import { expect, it } from "vitest";
import { pastedOneItem, TAKER, type OneItemOffABelt } from "../../tests/import/paste-clock/one-item";
import { IN_LINE_PLACES, isInLine } from "../../tests/import/paste-clock/in-line";
import { insertersScopeProblem } from "../config/inserter-scope";
import { uncalibratedBeltPickups } from "../config/pickup-calibration";
import { ConfigSchema } from "../config/schema";
import { itemRef } from "../data/item-ref";

const HANDS = { "inserter": 4, "long-handed-inserter": 4, "fast-inserter": 4, "bulk-inserter": 12, "stack-inserter": 16 };

const cases = Object.entries(HANDS).flatMap(([prototype, hand]) => ["normal", "rare", "legendary"].flatMap(quality =>
    (["straight", "entrance", "exit", ...IN_LINE_PLACES] as const).flatMap(place => (["near", "far", "both"] as const).flatMap(lanes => ([1, 4] as const)
        .flatMap(stack => (isInLine(place) ? [false, true] : [false])
            .map((mirrored): OneItemOffABelt & { hand: number; stack: 1 | 4; mirrored: boolean } => ({ prototype, hand, quality, place, lanes, stack, mirrored })))))));

it.each(cases)("a pasted $quality $prototype takes plates in belt stacks of $stack, $place, $lanes, mirrored $mirrored, and runs", ({ hand, ...build }) => {
    const { prototype, quality, place, lanes, stack, mirrored } = build;
    const made = pastedOneItem(build);
    expect(made.questions).toEqual([]);
    const id = made.entities.find(entity => entity.entity_number === TAKER)?.row?.id;
    const config = ConfigSchema.parse({
        setpoint: { item: itemRef("iron-gear-wheel"), items_per_second: 1, copies: 1 },
        machines: made.machines, belts: made.belts, inserters: made.inserters, chests: made.chests,
    });
    const taker = config.inserters.find(inserter => inserter.id === id);
    expect(taker).toMatchObject({ prototype, quality, stack_size: hand, source: { type: "belt", pickup_layout: isInLine(place) ? place : `side-${place}`, near_lane: mirrored ? 2 : 1 } });
    const belt = config.belts.find(it => it.id === taker?.source.id);
    const plates = (lane: "near" | "far") => lanes === "both" || lanes === lane ? { ingredient: { name: "iron-plate" }, stack_size: stack } : { ingredient: null };
    expect(belt?.lanes).toMatchObject(mirrored ? [plates("far"), plates("near")] : [plates("near"), plates("far")]);
    expect(insertersScopeProblem(config)).toBeNull();
    expect(uncalibratedBeltPickups(config)).toEqual([]);
});
