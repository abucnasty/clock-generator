/** A build to save from a pasted blueprint: its blueprint without circuits, and what the user added in the import */
import { decodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import type { FactorioData } from "../data/factorio-data-types";
import { geometryDataOf, worldDataOf } from "../import/assemble-data";
import { decodeBlueprint, type DecodedBlueprint } from "../import/decode";
import { geometryOf } from "../import/geometry";
import type { ImportBuild, ImportInputs, ImportProblem } from "../import/outcome";
import { isCombinator, withoutCircuits } from "../import/stored-blueprint";
import { admitWorldEntities, worldOf } from "../import/world";
import { additionsOf, type Addition } from "./answers";
import { circuitSetOf } from "./circuits";
import { LAYOUT_BUILD_FORMAT } from "./format";
import { rowNumbersOf } from "./numbers";
import type { BuildStatements } from "./read";
import { isHeldBack, isImportAdditionUsed, isLaneAnswerStated } from "./rows";
import type { EntityAddition, LayoutBuild } from "./schema";

/** What the user chose for a paste that its import does not know */
export interface PasteChoices {
    name?: string;
    items_per_second: LayoutBuild["setpoint"]["items_per_second"];
    counts?: LayoutBuild["setpoint"]["counts"];
    /** Only one that the user stated: the import gives that of the blueprint at each read */
    copy_offset?: LayoutBuild["setpoint"]["copy_offset"];
    advanced?: LayoutBuild["advanced"];
    /** The values typed over a machine, by entity number */
    machines?: Readonly<Record<number, { crafting_speed?: number; productivity?: number }>>;
}

/** A supply, a rate or a sharing that is on no row was not used, and the reader would put it on the row */
const isUsed = (build: ImportBuild, addition: Addition): boolean => addition.on === "lane" && addition.field !== "item"
    ? isLaneAnswerStated(build, addition) : isImportAdditionUsed(build, addition) || (addition.on === "lane" && isHeldBack(build, addition));

function chosenAdditions({ answers, circuit_recipes, inserterFilters }: ImportInputs, build: ImportBuild, machines: PasteChoices["machines"]): Addition[] {
    const entities = Object.entries({ recipe: circuit_recipes, filters: inserterFilters }).flatMap(([field, table]) =>
        Object.entries(table ?? {}).filter(([, value]) => value !== null).map(([at, value]) => ({ on: "entity", at: Number(at), field, value }) as Addition));
    const machine_numbers = new Set((build.whole ?? build).entities.flatMap(({ entity_number, row }) => row?.list === "machines" ? [entity_number] : []));
    const typed = Object.entries(machines ?? {}).filter(([at]) => machine_numbers.has(Number(at)))
        .flatMap(([at, values]) => (["crafting_speed", "productivity"] as const).flatMap((field): Addition[] =>
            values[field] === undefined ? [] : [{ on: "entity", at: Number(at), field, value: values[field] }]));
    return [...[...additionsOf(answers), ...entities].filter(addition => isUsed(build, addition)), ...typed];
}

function additionTables(additions: readonly Addition[]): Pick<LayoutBuild, "additions"> {
    const entities: Record<number, EntityAddition> = {};
    const belts: NonNullable<NonNullable<LayoutBuild["additions"]>["belts"]> = {};
    for (const addition of additions) {
        const { at, field, value } = addition;
        if (addition.on === "entity") entities[at] = { ...entities[at], [field]: value };
        else if (addition.on === "lane") belts[at] = { ...belts[at], [`lane_${addition.lane}`]: { ...belts[at]?.[`lane_${addition.lane}`], [field]: value } };
    }
    return additions.length === 0 ? {} : { additions: {
        ...(Object.keys(entities).length > 0 && { entities }), ...(Object.keys(belts).length > 0 && { belts }),
    } };
}

function sectionOf({ selection, product, sectionProduct }: ImportInputs, kept: ReadonlySet<number>): Pick<LayoutBuild, "section"> {
    // a product of the whole paste comes before a selection, as in the import
    if (product !== undefined) return { section: { product } };
    const entities = selection?.filter(entity_number => kept.has(entity_number)) ?? [];
    return entities.length === 0 ? {} : { section: { entities, ...(sectionProduct !== undefined && { product: sectionProduct }) } };
}

/**
 * The build of a pasted text, or why the text gives none. `build` is what the import gave for the text and `inputs`. Every
 * section of the paste stays in the blueprint. The reader refuses a build of part copies: that is pasted whole as one build.
 */
export function layoutBuildOfPaste(text: string, inputs: ImportInputs, build: ImportBuild, data: FactorioData, choices: PasteChoices): LayoutBuild | { kind: "problem"; problem: ImportProblem } {
    const decoded = decodeBlueprint(text);
    if (decoded.kind === "problem") return decoded;
    const circuit_set = circuitSetOf(decoded.entities, data);
    return {
        format: LAYOUT_BUILD_FORMAT,
        blueprint: withoutCircuits(decodeBlueprintFileBrowser(text.trim()).blueprint),
        ...statementsOfPaste(decoded, inputs, build, data, choices),
        ...(Object.keys(circuit_set).length > 0 && { circuit_set }),
    };
}

/** What a build of this paste states beside its entities, with a number for each entity that can be a row */
export function statementsOfPaste(decoded: DecodedBlueprint, inputs: ImportInputs, build: ImportBuild, data: FactorioData, choices: PasteChoices): BuildStatements & Pick<LayoutBuild, "name"> {
    const { name, items_per_second, counts, copy_offset, advanced, machines } = choices;
    const { profile, template, bonuses } = inputs.research;
    const admitted = admitWorldEntities(decoded.entities).entities;
    const world = worldOf(admitted, worldDataOf(data));
    return {
        ...(name !== undefined && { name }),
        setpoint: { item: inputs.setpoint?.item ?? null, items_per_second, copies: inputs.setpoint?.copies ?? 1,
            ...(copy_offset !== undefined && { copy_offset }), ...(counts !== undefined && { counts }) },
        research: { profile, template, bonuses },
        ...(advanced !== undefined && { advanced }),
        ...sectionOf(inputs, new Set(decoded.entities.filter(entity => !isCombinator(entity)).map(entity => entity.entity_number))),
        ...additionTables(chosenAdditions(inputs, build, machines)),
        numbers: rowNumbersOf(world, geometryOf(world, admitted, geometryDataOf(data)), data),
    };
}
