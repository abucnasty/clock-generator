/**
 * The answers that settleAnswers gives: an output-end question takes the answer its question gives by default.
 */
import fs from "fs";
import path from "path";
import * as pako from "pako";
import { describe, expect, it } from "vitest";
import type { FactorioData } from "../../../src/data/factorio-data-types";
import { itemRef } from "../../../src/data/item-ref";
import type { ImportInputs } from "../../../src/import";
import { settleAnswers } from "./paste-clock-helpers";

const ENGINE = path.resolve(__dirname, "../../..");
const DATA = JSON.parse(fs.readFileSync(path.join(ENGINE, "resources", "data-filtered.json"), "utf8")) as FactorioData;
const RESEARCH: ImportInputs["research"] = {
    profile: "Belt stacks of 4", template: "no-research",
    bonuses: { mining_drill_productivity_bonus: 0, inserter_stack_size_bonus: 0, bulk_inserter_capacity_bonus: 0, belt_stack_size_bonus: 3, recipes: {} },
};
const pack = (json: unknown): string => "0" + Buffer.from(pako.deflate(new TextEncoder().encode(JSON.stringify(json)))).toString("base64");
/** Fixture g2: an output line that ends in an unpaired underground entrance (entity 4) */
const G2 = fs.readFileSync(path.join(ENGINE, "src", "import", "fixtures", "output-lines", "g2", "blueprint.json"), "utf8");

describe("the answers that the paste-clock tests give", () => {
    it("answers an output-end question with the question's default", () => {
        const settled = settleAnswers({
            name: "g2", text: pack(JSON.parse(G2)), data: DATA, source: {}, translation: { x: 0, y: 0 },
            research: RESEARCH, setpoint: { item: itemRef("iron-plate") },
        });
        expect(settled.first.questions.map((q) => [q.key, q.default_answer])).toEqual([["output-end:4", "drain"]]);
        expect(settled.asked.filter((a) => a.key === "output-end:4").map((a) => a.answer)).toEqual(["drain"]);
        expect(settled.answers["output-end:4"]).toBe("drain");
        expect(settled.unanswered).toEqual([]);
    });
});
