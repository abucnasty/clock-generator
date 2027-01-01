/** What the records of a pasted blueprint and their head state beside it: what the user added in the import, and the numbers of its rows */
import type { BuildHead } from "../build/head";
import type { ConfigOverrides } from "../config/schema";
import type { FactorioData } from "../data/factorio-data-types";
import type { BuildContext } from "../import/assemble";
import type { DecodedBlueprint } from "../import/decode";
import type { ImportBuild, ImportInputs, ImportNumbers } from "../import/outcome";
import { isCombinator } from "../import/stored-blueprint";
import { contextOf, resolve } from "../resolve/resolve";
import { isPasteAnswerUsed, type StatedInput } from "../resolve/result";
import { sourceOfPaste } from "../resolve/source";
import { additionsOf, type Addition } from "./answers";
import { rowNumbersOf } from "./numbers";

/** What the user chose for a paste that its import does not know */
export interface PasteChoices {
    name?: string;
    items_per_second: BuildHead["setpoint"]["items_per_second"];
    counts?: BuildHead["setpoint"]["counts"];
    /** Only one that the user stated: the import gives that of the blueprint at each read */
    copy_offset?: BuildHead["setpoint"]["copy_offset"];
    /** By the names of a configuration; only what the format holds goes into the build */
    advanced?: ConfigOverrides;
    /** The values typed over a machine, by entity number */
    machines?: Readonly<Record<number, { crafting_speed?: number; productivity?: number }>>;
}

function chosenAdditions(context: BuildContext, inputs: ImportInputs, build: ImportBuild, data: FactorioData, machines: PasteChoices["machines"]): Addition[] {
    const { answers, circuit_recipes, inserterFilters } = inputs;
    const entities = Object.entries({ recipe: circuit_recipes, filters: inserterFilters }).flatMap(([field, table]) =>
        Object.entries(table ?? {}).filter(([, value]) => value !== null).map(([at, value]) => ({ on: "entity", at: Number(at), field, value }) as Addition));
    const candidates = [...additionsOf(answers), ...entities];
    const kept = (() => {
        if (candidates.length === 0) return [];
        const resolved = resolve(context, inputs, data);
        if ("kind" in resolved) return [];
        const ctx = { build: resolved.chosen, chosen_marks: resolved.chosen_marks, whole_marks: resolved.whole.marks, used_circuit_recipes: context.used_circuit_recipes };
        return candidates.filter(addition => isPasteAnswerUsed(ctx, addition as StatedInput));
    })();
    const machine_numbers = new Set((build.whole ?? build).entities.flatMap(({ entity_number, row }) => row?.list === "machines" ? [entity_number] : []));
    const typed = Object.entries(machines ?? {}).filter(([at]) => machine_numbers.has(Number(at)))
        .flatMap(([at, values]) => (["crafting_speed", "productivity"] as const).flatMap((field): Addition[] =>
            values[field] === undefined ? [] : [{ on: "entity", at: Number(at), field, value: values[field] }]));
    return [...kept, ...typed];
}

function sectionOf({ selection, product, sectionProduct }: ImportInputs, kept: ReadonlySet<number>): Pick<BuildHead, "section"> {
    // a product of the whole paste comes before a selection, as in the import
    if (product !== undefined) return { section: { product } };
    const entities = selection?.filter(entity_number => kept.has(entity_number)) ?? [];
    return entities.length === 0 ? {} : { section: { entities, ...(sectionProduct !== undefined && { product: sectionProduct }) } };
}

export interface PasteStatements {
    head: Pick<BuildHead, "name" | "setpoint" | "research" | "advanced" | "section">;
    /** One for a belt is on the first piece of its line */
    additions: Addition[];
    /** For each entity that can be a row */
    numbers: ImportNumbers;
}

/** What a build of this paste states beside its entities */
export function statementsOfPaste(decoded: DecodedBlueprint, inputs: ImportInputs, build: ImportBuild, data: FactorioData, choices: PasteChoices): PasteStatements {
    const { name, items_per_second, counts, copy_offset, advanced, machines } = choices;
    const { profile, template, bonuses } = inputs.research;
    const { terminal_swing_count: setpoint_swing_count, search_for_fewer_wake_ups, judged_start } = advanced ?? {};
    const kept_advanced = {
        ...(setpoint_swing_count !== undefined && { setpoint_swing_count }),
        ...(search_for_fewer_wake_ups !== undefined && { search_for_fewer_wake_ups }),
        ...(judged_start !== undefined && { judged_start }),
    };
    const context = contextOf(sourceOfPaste(decoded, data), inputs.circuit_recipes, data);
    const { world, geometry } = context;
    return {
        head: {
            ...(name !== undefined && { name }),
            setpoint: { item: inputs.setpoint?.item ?? null, items_per_second, copies: inputs.setpoint?.copies ?? 1,
                ...(copy_offset !== undefined && { copy_offset }), ...(counts !== undefined && { counts }) },
            research: { profile, template, bonuses },
            ...(Object.keys(kept_advanced).length > 0 && { advanced: kept_advanced }),
            ...sectionOf(inputs, new Set(decoded.entities.filter(entity => !isCombinator(entity)).map(entity => entity.entity_number))),
        },
        additions: chosenAdditions(context, inputs, build, data, machines),
        numbers: rowNumbersOf(world, geometry, data),
    };
}
