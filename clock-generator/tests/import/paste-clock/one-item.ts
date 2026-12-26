/** A gear assembler fed from a belt that carries iron plates on one lane or on both, as a blueprint string */
import * as fs from "fs";
import * as path from "path";
import * as pako from "pako";
import type { FactorioData } from "../../../src/data/factorio-data-types";
import { itemRef } from "../../../src/data/item-ref";
import { importBlueprint, type ImportBuild, type ImportInputs } from "../../../src/import";
import { bendBelt, isBend, type BendPlace } from "./at-bend";
import { inLineBelt, isInLine, type InLinePlace } from "./in-line";

const ENGINE = path.resolve(__dirname, "../../..");
const json = <T>(file: string) => JSON.parse(fs.readFileSync(path.join(ENGINE, file), "utf8")) as T;

export interface OneItemOffABelt {
    prototype: string;
    quality: string;
    /** What the inserter stands beside: a straight belt, or an end of an underground belt. Or its place in line with an underground belt, or at a bend */
    place: "straight" | "entrance" | "exit" | InLinePlace | BendPlace;
    /** Whether the inserter is mirrored */
    mirrored?: boolean;
    /** The lanes of the plates, as seen from the inserter. At a bend near is line 1 of the belt */
    lanes: "near" | "far" | "both";
    belt?: "" | "fast-" | "express-" | "turbo-";
    /** The belt stack: 4 from stack inserters, 1 from fast inserters, which lay single items */
    stack?: 1 | 4;
    /** The hand of the inserter that takes the gears out, if the blueprint sets one: 12 gears need more plates than some hands bring */
    output_hand?: number;
}

/** The inserter's entity number in the blueprint */
export const TAKER = 2;

/**
 * The belt runs west, north of the inserter, so lane 1 is the near one. The long-handed inserter stands at the machine
 * like the others, and its belt is one tile further away. An inserter drops onto the far side of a belt, so the plates of
 * the near lane come from the north and those of the far lane from the south. The chest in the east keeps the start of the
 * belt off the blueprint's edge: a belt that starts there may come from elsewhere, with stacks on it.
 */
export function oneItemBlueprint({ prototype, quality, place, lanes, belt = "turbo-", stack = 4, mirrored = false, output_hand }: OneItemOffABelt): string {
    const belt_y = prototype === "long-handed-inserter" ? -2.5 : -1.5;
    const feed_x = place === "exit" ? 7.5 : 3.5;
    const at = (name: string, x: number, y: number, fields: object = {}) => ({ name, position: { x, y }, ...fields });
    const tile = (x: number) => at(`${belt}transport-belt`, x, belt_y, { direction: 12 });
    const underground = (x: number, type: "input" | "output") => at(`${belt}underground-belt`, x, belt_y, { direction: 12, type });
    const sides = lanes === "both" ? [-1, 1] : lanes === "near" ? [-1] : [1];
    const feeder = stack === 4 ? "stack-inserter" : "fast-inserter";
    const supply = { infinity_settings: { filters: [{ index: 1, name: "iron-plate", count: 100, mode: "at-least" }] } };
    const fed = (lane: "near" | "far") => lanes === "both" || lanes === lane ? { inserter: feeder, chest: supply } : null;
    const entities = [
        at("assembling-machine-3", 1.5, 1.5, { recipe: "iron-gear-wheel" }),
        at(prototype, 1.5, -0.5, { quality, ...(mirrored && { mirror: true }) }),
        at("bulk-inserter", 1.5, 3.5, { quality: "legendary", ...(output_hand !== undefined && { override_stack_size: output_hand }) }),
        at("steel-chest", 1.5, 4.5),
        ...isBend(place) ? bendBelt({ place, belt, belt_y, feeds: { 1: fed("near"), 2: fed("far") } }) : isInLine(place) ? inLineBelt({ place, belt, belt_y, mirrored, feeds: { near: fed("near"), far: fed("far") } }) : [
        at("steel-chest", feed_x + 3, belt_y),
        tile(feed_x), tile(feed_x - 1),
        ...place === "straight" ? [tile(1.5), tile(0.5)]
            : place === "entrance" ? [underground(1.5, "input"), underground(-2.5, "output"), tile(-3.5)]
                : [underground(5.5, "input"), underground(1.5, "output"), tile(0.5)],
        ...sides.flatMap(side => [
            at(feeder, feed_x, belt_y + side, { quality: "legendary", direction: side < 0 ? 0 : 8 }),
            at("infinity-chest", feed_x, belt_y + 2 * side, supply),
        ])],
    ].map((entity, index) => ({ entity_number: index + 1, ...entity }));
    return "0" + Buffer.from(pako.deflate(JSON.stringify({ blueprint: { item: "blueprint", version: 562949954076673, entities } }))).toString("base64");
}

/** The paste with all research and no answer given */
export function pastedOneItem(build: OneItemOffABelt): ImportBuild {
    const inputs: ImportInputs = {
        research: json<ImportInputs["research"]>("src/import/fixtures/parts/all-research.json"),
        setpoint: { item: itemRef("iron-gear-wheel"), copies: 1 },
        answers: {},
    };
    const outcome = importBlueprint(oneItemBlueprint(build), inputs, json<FactorioData>("resources/data-filtered.json"));
    if (outcome.kind !== "build") throw new Error(`Expected a build, got ${outcome.problem}`);
    return outcome;
}
