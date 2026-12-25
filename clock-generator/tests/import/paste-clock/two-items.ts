/** A biochamber that gets its bioflux and its nutrients off the two lanes of one belt by one inserter, as a blueprint string */
import * as fs from "fs";
import * as path from "path";
import * as pako from "pako";
import type { FactorioData } from "../../../src/data/factorio-data-types";
import { itemRef } from "../../../src/data/item-ref";
import { importBlueprint, type ImportBuild, type ImportInputs } from "../../../src/import";
import { inLineBelt, isInLine, type InLinePlace } from "./in-line";

const ENGINE = path.resolve(__dirname, "../../..");
const json = <T>(file: string) => JSON.parse(fs.readFileSync(path.join(ENGINE, file), "utf8")) as T;

export interface TwoItemsOffOneBelt {
    prototype: string;
    quality: string;
    /** What the inserter stands beside: a straight belt, or an end of an underground belt. Or its place in line with an underground belt */
    place: "straight" | "entrance" | "exit" | InLinePlace;
    /** Whether the inserter is mirrored */
    mirrored?: boolean;
    /** The item on the lane near to the inserter; the other one lies on the far lane */
    near: "nutrients" | "bioflux";
}

/** The inserter's entity number in the blueprint */
export const TAKER = 2;

/**
 * The biochamber makes plastic from bioflux and yumako mash and burns nutrients. The belt runs west, north of the
 * inserter, so lane 1 is the near one. The long-handed inserter stands at the machine like the others, and its belt is one
 * tile further away. An inserter drops onto the far side of a belt, so the near lane's item comes from the north.
 */
export function twoItemsBlueprint({ prototype, quality, place, near, mirrored = false }: TwoItemsOffOneBelt): string {
    const belt_y = prototype === "long-handed-inserter" ? -2.5 : -1.5;
    const feed_x = place === "exit" ? 7.5 : 3.5;
    const at = (name: string, x: number, y: number, fields: object = {}) => ({ name, position: { x, y }, ...fields });
    const belt = (x: number) => at("turbo-transport-belt", x, belt_y, { direction: 12 });
    const underground = (x: number, type: "input" | "output") => at("turbo-underground-belt", x, belt_y, { direction: 12, type });
    const supply = (name: string) => ({ infinity_settings: { filters: [{ index: 1, name, count: 100, mode: "at-least" }] } });
    const far = near === "nutrients" ? "bioflux" : "nutrients";
    const fed = (name: string) => ({ inserter: "stack-inserter", chest: supply(name) });
    const entities = [
        at("biochamber", 1.5, 1.5, { recipe: "bioplastic" }),
        at(prototype, 1.5, -0.5, { quality, ...(mirrored && { mirror: true }) }),
        at("bulk-inserter", 1.5, 3.5, { quality: "legendary" }),
        at("infinity-chest", 1.5, 4.5, { infinity_settings: { remove_unfiltered_items: true } }),
        at("stack-inserter", -0.5, 1.5, { quality: "legendary", direction: 12 }),
        at("infinity-chest", -1.5, 1.5, supply("yumako-mash")),
        ...isInLine(place) ? inLineBelt({ place, belt: "turbo-", belt_y, mirrored, feeds: { near: fed(near), far: fed(far) } }) : [
        belt(feed_x), belt(feed_x - 1),
        ...place === "straight" ? [belt(1.5), belt(0.5)]
            : place === "entrance" ? [underground(1.5, "input"), underground(-2.5, "output"), belt(-3.5)]
                : [underground(5.5, "input"), underground(1.5, "output"), belt(0.5)],
        ...([[-1, near], [1, far]] as const).flatMap(([side, item]) => [
            at("stack-inserter", feed_x, belt_y + side, { quality: "legendary", direction: side < 0 ? 0 : 8 }),
            at("infinity-chest", feed_x, belt_y + 2 * side, supply(item)),
        ])],
    ].map((entity, index) => ({ entity_number: index + 1, ...entity }));
    return "0" + Buffer.from(pako.deflate(JSON.stringify({ blueprint: { item: "blueprint", version: 562949954076673, entities } }))).toString("base64");
}

/** The paste with all research and no answer given */
export function pastedTwoItems(build: TwoItemsOffOneBelt): ImportBuild {
    const inputs: ImportInputs = {
        research: json<ImportInputs["research"]>("src/import/fixtures/parts/all-research.json"),
        setpoint: { item: itemRef("plastic-bar"), copies: 1 },
        answers: {},
    };
    const outcome = importBlueprint(twoItemsBlueprint(build), inputs, json<FactorioData>("resources/data-filtered.json"));
    if (outcome.kind !== "build") throw new Error(`Expected a build, got ${outcome.problem}`);
    return outcome;
}
