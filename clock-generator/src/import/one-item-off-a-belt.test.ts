import { expect, it } from "vitest";
import { pastedOneItem, TAKER, type OneItemOffABelt } from "../../tests/import/paste-clock/one-item";
import { BEND_PLACES } from "../../tests/import/paste-clock/at-bend";
import { IN_LINE_PLACES, isInLine } from "../../tests/import/paste-clock/in-line";
import { cellOf, insertersScopeProblem } from "../config/inserter-scope";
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

/** The pickups of these builds that differ from the game: the belt ends, so its lanes are backed up. The outer line is the longer one */
const DIFFER_AT_A_BEND = ["rare inserter, upstream, outer", "rare inserter, upstream, both"];

const bends = Object.entries(HANDS).flatMap(([prototype, hand]) => ["normal", "rare", "legendary"].flatMap(quality =>
    BEND_PLACES.flatMap(place => (["near", "far", "both"] as const).flatMap(lanes => [false, true].map(mirrored => ({ prototype, hand, quality, place, lanes, mirrored }))))));

it.each(bends)("a pasted $quality $prototype takes plates at $place, $lanes, mirrored $mirrored, and runs where its recordings match", ({ hand, ...build }) => {
    const { prototype, quality, place, lanes, mirrored } = build;
    const legacy = prototype === "stack-inserter" && quality === "legendary" && place === "bend-right-upstream" && !mirrored;
    const made = pastedOneItem(build);
    expect(made.questions).toEqual([]);
    const id = made.entities.find(entity => entity.entity_number === TAKER)?.row?.id;
    const config = ConfigSchema.parse({
        setpoint: { item: itemRef("iron-gear-wheel"), items_per_second: 1, copies: 1 },
        machines: made.machines, belts: made.belts, inserters: made.inserters, chests: made.chests,
    });
    const taker = config.inserters.find(inserter => inserter.id === id)!;
    if (legacy && lanes === "far") {
        // the legendary stack inserter was not measured with an item on line 2 only in this form
        expect(taker.source).toMatchObject({ pickup_capture: { status: "unsupported", reason: "bend" } });
        return;
    }
    expect(taker).toMatchObject({ prototype, quality, stack_size: hand, source: { type: "belt", pickup_layout: place, near_lane: 1, ...(!legacy && { pickup_lane_lines: [1, 2] }),
        pickup_capture: { status: "supported", model_version: legacy ? 3 : 4 } } });
    const plates = (lane: "near" | "far") => lanes === "both" || lanes === lane ? { ingredient: { name: "iron-plate" }, stack_size: 4 } : { ingredient: null };
    const belt = config.belts.find(it => it.id === taker.source.id);
    expect(belt?.lanes).toMatchObject([plates("near"), plates("far")]);
    const [, turn, where] = /^bend-(right|left)-(.+)$/.exec(place)!;
    const line = lanes === "both" ? "both" : (lanes === "near") === (turn === "right") ? "outer" : "inner";
    const differs = [lanes, line].some(use => DIFFER_AT_A_BEND.includes(`${quality} ${prototype}, ${where}, ${use}`));
    expect(cellOf(config, taker)).toMatchObject(differs ? { outcome: "refused", reason: "not matched" } : { outcome: legacy ? "legacy" : "admitted" });
    if (!differs) expect(uncalibratedBeltPickups(config)).toEqual([]);
});
