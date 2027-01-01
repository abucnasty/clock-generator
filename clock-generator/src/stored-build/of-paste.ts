/** The build of records to save from a pasted blueprint, with what the user added in the import */
import { readBlueprint } from "../blueprint-io/blueprint";
import { recordOfEntity } from "../blueprint-io/entity";
import { decodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import type { StoredBuild } from "../build/build";
import { LIST_OF } from "../build/edits/places";
import { BUILD_FORMAT } from "../build/format";
import type { FactorioData } from "../data/factorio-data-types";
import { recordKindOf } from "../entities/record/all";
import { kindOf } from "../entities/record/kinds";
import { decodeBlueprint } from "../import/decode";
import type { ImportBuild, ImportInputs, ImportProblem } from "../import/outcome";
import { withAdditionsOn } from "../layout-build/additions";
import type { Addition } from "../layout-build/answers";
import { statementsOfPaste, type PasteChoices } from "../layout-build/of-paste";
import { typesIn } from "./read";

/**
 * The build of a pasted text, or why the text gives none. `build` is what the import gave for the text and `inputs`. A value
 * that the game does not write stays in the rest of its record, so each read tells of it as the paste did.
 */
export function storedBuildOfPaste(text: string, inputs: ImportInputs, build: ImportBuild, data: FactorioData, choices: PasteChoices): StoredBuild | { kind: "problem"; problem: ImportProblem } {
    const decoded = decodeBlueprint(text);
    if (decoded.kind === "problem") return decoded;
    const read = readBlueprint(decodeBlueprintFileBrowser(text.trim()).blueprint);
    if (read.kind === "refused") return { kind: "problem", problem: "not-a-blueprint" };
    const { head, additions, numbers } = statementsOfPaste(decoded, inputs, build, data, choices);
    const additions_at = new Map<number, Addition[]>();
    for (const addition of additions) additions_at.set(addition.at, [...additions_at.get(addition.at) ?? [], addition]);
    const typeOf = typesIn(data);
    const entities: StoredBuild["entities"] = [];
    for (const { raw, wired } of read.entities) {
        const { name } = raw as { name: string };
        const outcome = recordOfEntity(recordKindOf(kindOf(name, typeOf(name))), raw, { wired });
        if (outcome.kind === "refused") return { kind: "problem", problem: "not-a-blueprint" };
        const { record } = outcome, list = LIST_OF[record.kind];
        entities.push(withAdditionsOn(record, additions_at.get(record.entity_number) ?? [], list && numbers[list][record.entity_number]));
    }
    return { format: BUILD_FORMAT, ...head, ...read.head, entities };
}
