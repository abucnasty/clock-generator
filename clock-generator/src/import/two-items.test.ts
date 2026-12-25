import { expect, it } from "vitest";
import { pastedTwoItems, TAKER, type TwoItemsOffOneBelt } from "../../tests/import/paste-clock/two-items";
import { IN_LINE_PLACES, isInLine } from "../../tests/import/paste-clock/in-line";
import { insertersScopeProblem } from "../config/inserter-scope";
import { uncalibratedBeltPickups } from "../config/pickup-calibration";
import { ConfigSchema } from "../config/schema";
import { itemRef } from "../data/item-ref";

const HANDS = { "inserter": 4, "long-handed-inserter": 4, "fast-inserter": 4, "bulk-inserter": 12, "stack-inserter": 16 };

const cases = Object.entries(HANDS).flatMap(([prototype, hand]) => ["normal", "legendary"].flatMap(quality =>
    (["straight", "entrance", "exit", ...IN_LINE_PLACES] as const).flatMap(place => (["nutrients", "bioflux"] as const).flatMap(near => (isInLine(place) ? [false, true] : [false])
        .map((mirrored): TwoItemsOffOneBelt & { hand: number; mirrored: boolean } => ({ prototype, hand, quality, place, near, mirrored }))))));

it.each(cases)("a pasted $quality $prototype takes nutrients and bioflux off the two lanes, $place, $near near, mirrored $mirrored, and runs", ({ hand, ...build }) => {
    const { prototype, quality, place, near, mirrored } = build;
    const made = pastedTwoItems(build);
    expect(made.questions).toEqual([]);
    const id = made.entities.find(entity => entity.entity_number === TAKER)?.row?.id;
    const config = ConfigSchema.parse({
        setpoint: { item: itemRef("plastic-bar"), items_per_second: 1, copies: 1 },
        machines: made.machines, belts: made.belts, inserters: made.inserters, chests: made.chests,
    });
    const taker = config.inserters.find(inserter => inserter.id === id);
    expect(taker).toMatchObject({ prototype, quality, stack_size: hand, source: { type: "belt", pickup_layout: isInLine(place) ? place : `side-${place}`, near_lane: mirrored ? 2 : 1 } });
    const belt = config.belts.find(it => it.id === taker?.source.id);
    expect(belt?.lanes.map(lane => lane.ingredient?.name)).toEqual((near === "nutrients") !== mirrored ? ["nutrients", "bioflux"] : ["bioflux", "nutrients"]);
    expect(insertersScopeProblem(config)).toBeNull();
    expect(uncalibratedBeltPickups(config)).toEqual([]);
});
