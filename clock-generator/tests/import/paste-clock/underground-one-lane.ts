/** A gear assembler fed from the side of an underground belt whose iron plates lie on one lane, as a blueprint string */
import * as fs from "fs";
import * as path from "path";
import * as pako from "pako";
import type { FactorioData } from "../../../src/data/factorio-data-types";
import { itemRef } from "../../../src/data/item-ref";
import { importBlueprint, type ImportBuild, type ImportInputs } from "../../../src/import";

const ENGINE = path.resolve(__dirname, "../../..");
const json = <T>(file: string) => JSON.parse(fs.readFileSync(path.join(ENGINE, file), "utf8")) as T;

export interface UndergroundOneLane {
    prototype: string;
    quality: string;
    /** The end of the underground belt that the inserter stands beside */
    end: "entrance" | "exit";
    /** The lane of the plates, as seen from the inserter */
    lane: "near" | "far";
    belt?: "" | "fast-" | "express-" | "turbo-";
}

/** The inserter's entity number in the blueprint */
export const TAKER = 2;
const FIRST_BELT = 5;

/**
 * The belt runs west, north of the inserter, so lane 1 is the near one. The long-handed inserter stands at the machine
 * like the others, and its belt is one tile further away. An inserter drops onto the far side of a belt, so the plates of
 * the near lane come from the north and those of the far lane from the south.
 */
export function undergroundOneLaneBlueprint({ prototype, quality, end, lane, belt = "turbo-" }: UndergroundOneLane): string {
    const belt_y = prototype === "long-handed-inserter" ? -2.5 : -1.5;
    const [input_x, output_x] = end === "entrance" ? [1.5, -2.5] : [5.5, 1.5];
    const from = lane === "near" ? -1 : 1;
    const at = (entity_number: number, name: string, x: number, y: number, fields: object = {}) => ({ entity_number, name, position: { x, y }, ...fields });
    const entities = [
        at(1, "assembling-machine-3", 1.5, 1.5, { recipe: "iron-gear-wheel" }),
        at(TAKER, prototype, 1.5, -0.5, { quality }),
        at(3, "bulk-inserter", 1.5, 3.5, { quality: "legendary" }),
        at(4, "steel-chest", 1.5, 4.5),
        ...[2, 1].map((tiles, i) => at(FIRST_BELT + i, `${belt}transport-belt`, input_x + tiles, belt_y, { direction: 12 })),
        at(7, `${belt}underground-belt`, input_x, belt_y, { direction: 12, type: "input" }),
        at(8, `${belt}underground-belt`, output_x, belt_y, { direction: 12, type: "output" }),
        at(9, `${belt}transport-belt`, output_x - 1, belt_y, { direction: 12 }),
        at(10, "stack-inserter", input_x + 2, belt_y + from, { quality: "legendary", direction: lane === "near" ? 0 : 8 }),
        at(11, "infinity-chest", input_x + 2, belt_y + 2 * from, { infinity_settings: { filters: [{ index: 1, name: "iron-plate", count: 100, mode: "at-least" }] } }),
    ];
    return "0" + Buffer.from(pako.deflate(JSON.stringify({ blueprint: { item: "blueprint", version: 562949954076673, entities } }))).toString("base64");
}

/** The paste with all research and no answer given */
export function pastedUndergroundOneLane(build: UndergroundOneLane): ImportBuild {
    const inputs: ImportInputs = {
        research: json<ImportInputs["research"]>("src/import/fixtures/parts/all-research.json"),
        setpoint: { item: itemRef("iron-gear-wheel"), copies: 1 },
        answers: {},
    };
    const outcome = importBlueprint(undergroundOneLaneBlueprint(build), inputs, json<FactorioData>("resources/data-filtered.json"));
    if (outcome.kind !== "build") throw new Error(`Expected a build, got ${outcome.problem}`);
    return outcome;
}
