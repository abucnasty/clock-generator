/** What the build of a pasted blueprint states beside it: what the user added in the import, and the numbers of its rows */
import type { FactorioData } from "../data/factorio-data-types";
import { geometryDataOf, worldDataOf } from "../import/assemble-data";
import type { DecodedBlueprint } from "../import/decode";
import { geometryOf } from "../import/geometry";
import type { ImportBuild, ImportInputs } from "../import/outcome";
import { isCombinator } from "../import/stored-blueprint";
import { admitWorldEntities, worldOf } from "../import/world";
import type { BuildStatements, EntityAddition } from "./additions";
import { additionsOf, type Addition } from "./answers";
import { rowNumbersOf } from "./numbers";
import { isHeldBack, isImportAdditionUsed, isLaneAnswerStated } from "./rows";

/** What the user chose for a paste that its import does not know */
export interface PasteChoices {
    name?: string;
    items_per_second: BuildStatements["setpoint"]["items_per_second"];
    counts?: BuildStatements["setpoint"]["counts"];
    /** Only one that the user stated: the import gives that of the blueprint at each read */
    copy_offset?: BuildStatements["setpoint"]["copy_offset"];
    advanced?: BuildStatements["advanced"];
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

function additionTables(additions: readonly Addition[]): Pick<BuildStatements, "additions"> {
    const entities: Record<number, EntityAddition> = {};
    const belts: NonNullable<NonNullable<BuildStatements["additions"]>["belts"]> = {};
    for (const addition of additions) {
        const { at, field, value } = addition;
        if (addition.on === "entity") entities[at] = { ...entities[at], [field]: value };
        else if (addition.on === "lane") belts[at] = { ...belts[at], [`lane_${addition.lane}`]: { ...belts[at]?.[`lane_${addition.lane}`], [field]: value } };
    }
    return additions.length === 0 ? {} : { additions: {
        ...(Object.keys(entities).length > 0 && { entities }), ...(Object.keys(belts).length > 0 && { belts }),
    } };
}

function sectionOf({ selection, product, sectionProduct }: ImportInputs, kept: ReadonlySet<number>): Pick<BuildStatements, "section"> {
    // a product of the whole paste comes before a selection, as in the import
    if (product !== undefined) return { section: { product } };
    const entities = selection?.filter(entity_number => kept.has(entity_number)) ?? [];
    return entities.length === 0 ? {} : { section: { entities, ...(sectionProduct !== undefined && { product: sectionProduct }) } };
}

/** What a build of this paste states beside its entities, with a number for each entity that can be a row */
export function statementsOfPaste(decoded: DecodedBlueprint, inputs: ImportInputs, build: ImportBuild, data: FactorioData, choices: PasteChoices): BuildStatements {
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
