import { BlueprintBookBuilder, type FactorioBlueprint, type FactorioBlueprintFile } from "../../blueprints/blueprint";
import { decodeBlueprintFileBrowser } from "../../blueprints/serde-browser";
import type { BlueprintGenerationResult } from "../plan/unclocked-run-types";

/** The blueprint a player uses first from an export: the modulo clock when one exists, else the full-window blueprint. */
export function primaryExportBlueprint(result: Pick<BlueprintGenerationResult, "blueprint" | "modulo_blueprint">): FactorioBlueprint {
    return result.modulo_blueprint ?? result.blueprint;
}

/** The active blueprint inside an encoded clock export string made by `blueprintFileFor`. */
export function primaryBlueprintInExport(encoded: string): FactorioBlueprint | undefined {
    const { blueprint, blueprint_book } = decodeBlueprintFileBrowser(encoded);
    return blueprint_book?.blueprints[0]?.blueprint ?? blueprint;
}

/** The window-enabling decider combinators of a clock blueprint, with the config ids each switches on. */
export function windowDecidersOf(blueprint: FactorioBlueprint): { inserters?: number[]; drills?: number[] }[] {
    return blueprint.entities.flatMap(entity => {
        const named = entity.name === "decider-combinator" ? entity.tags?.clock_generator : undefined;
        return named !== undefined && (named.inserters !== undefined || named.drills !== undefined) ? [named] : [];
    });
}

/** A book with the modulo-clock and the full-window blueprint when both exist, otherwise the single blueprint */
export function blueprintFileFor(result: BlueprintGenerationResult): FactorioBlueprintFile {
    if (!result.modulo_blueprint) {
        return { blueprint: result.blueprint };
    }
    const book = new BlueprintBookBuilder()
        .setLabel(result.blueprint.label)
        .addBlueprint(result.modulo_blueprint)
        .addBlueprint(result.blueprint)
        .setActiveIndex(0)
        .build();
    return {
        blueprint_book: {
            ...book,
            description: "Same enable windows, two ways: the modulo clock checks enable windows that repeat several times in the period "
                + "against the clock modulo that length (far fewer decider conditions); the other lists every enable window on the raw clock.",
        },
    };
}
