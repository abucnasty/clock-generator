/** The build of records to save from a pasted blueprint, with what the user added in the import */
import { readBlueprint } from "../blueprint-io/blueprint";
import { recordOfEntity } from "../blueprint-io/entity";
import { decodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import type { StoredBuild } from "../build/build";
import { BUILD_FORMAT } from "../build/format";
import type { FactorioData } from "../data/factorio-data-types";
import { recordKindOf } from "../entities/record/all";
import { kindOf } from "../entities/record/kinds";
import { decodeBlueprint } from "../import/decode";
import type { ImportBuild, ImportInputs, ImportProblem } from "../import/outcome";
import { statementsOfPaste, type PasteChoices } from "../layout-build/of-paste";
import { typesIn } from "./read";
import { withStatements } from "./statements";

/**
 * The build of a pasted text, or why the text gives none. `build` is what the import gave for the text and `inputs`. A value
 * that the game does not write stays in the rest of its record, so each read tells of it as the paste did.
 */
export function storedBuildOfPaste(text: string, inputs: ImportInputs, build: ImportBuild, data: FactorioData, choices: PasteChoices): StoredBuild | { kind: "problem"; problem: ImportProblem } {
    const decoded = decodeBlueprint(text);
    if (decoded.kind === "problem") return decoded;
    const read = readBlueprint(decodeBlueprintFileBrowser(text.trim()).blueprint);
    if (read.kind === "refused") return { kind: "problem", problem: "not-a-blueprint" };
    const { additions, numbers, advanced, ...stated } = statementsOfPaste(decoded, inputs, build, data, choices);
    const typeOf = typesIn(data);
    const entities: StoredBuild["entities"] = [];
    for (const { raw, wired } of read.entities) {
        const { name } = raw as { name: string };
        const outcome = recordOfEntity(recordKindOf(kindOf(name, typeOf(name))), raw, { wired });
        if (outcome.kind === "refused") return { kind: "problem", problem: "not-a-blueprint" };
        entities.push(withStatements(outcome.record, { additions, numbers }));
    }
    const { terminal_swing_count: setpoint_swing_count, ...settings } = advanced ?? {};
    return { format: BUILD_FORMAT, ...stated, ...read.head,
        ...(advanced !== undefined && { advanced: { ...settings, ...(setpoint_swing_count !== undefined && { setpoint_swing_count }) } }), entities };
}
