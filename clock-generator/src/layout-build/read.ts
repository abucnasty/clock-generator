/**
 * The reader of a build that is saved as its blueprint and what the user added: it calculates the rows from the two each
 * time, by the import of a pasted blueprint. Additions that the import can read go in as answers; the others go onto its
 * rows. The format and its rules are in docs/maintainer/layout-build-format.md.
 */
import { outputLinesAtSetpoint } from "../config/output-lines-at-setpoint";
import type { Config } from "../config/schema";
import type { FactorioData } from "../data/factorio-data-types";
import { assembleWhole, chosenPartOf } from "../import/assemble";
import { byNumber, DRILL_TYPES, geometryDataOf, speedDataOf, worldDataOf } from "../import/assemble-data";
import type { BlueprintEntityRead } from "../import/blueprint-entities";
import { decodeBlueprintJson, type DecodedBlueprint } from "../import/decode";
import { geometryOf } from "../import/geometry";
import { isBlockingQuestion, type ImportBuild, type ImportInputs, type ImportNumbers, type ImportProblem, type ImportQuestion } from "../import/outcome";
import { placesOf } from "../import/question-layout";
import { speedsOf } from "../import/speeds";
import { admitWorldEntities, worldOf } from "../import/world";
import { answersOf, laneValuesOf, questionField, type Addition } from "./answers";
import { beltLanesOf, type BeltLanes } from "./belt-lanes";
import { gatherBeltAdditions, type BeltAdditionQuestion, type GatheredAdditions } from "./belt-additions";
import { withCircuitSet } from "./circuits";
import { rowNumbersOf } from "./numbers";
import { additionKey, isHeldBack, isImportAdditionUsed, withAdditions } from "./rows";
import { layoutBuildOf, type LayoutBuild, type LayoutBuildRefusal } from "./schema";

/** A belt piece: the first piece of its line, the id of its belt row, null where the line has no row, and what can be on its two lanes */
export interface BeltTile { entity_number: number; line: number; belt: number | null; lanes: BeltLanes }

/** A beacon and the entities in its supply area, by number; also those that take nothing from a beacon */
export interface BeaconArea { entity_number: number; position: { x: number; y: number }; reaches: number[] }

/** An addition that no row states and that no question took. `entity_number` is the key that it stands at. */
export interface UnusedAddition { entity_number: number; field: Addition["field"]; lane?: 1 | 2 }

export interface LayoutBuildRead {
    kind: "read";
    /** With the additions on its rows, and on those of `whole` where a section is chosen */
    build: ImportBuild;
    questions: (ImportQuestion | BeltAdditionQuestion)[];
    /** What the generator takes; null while the setpoint has no item, a blocking question is open, or the import has a cause that blocks a paste (as `missing_circuit_recipes`) */
    config: Config | null;
    belt_tiles: BeltTile[];
    beacons: BeaconArea[];
    /** The number of all that can be a row, to store with the build: a read with them gives the same numbers */
    numbers: ImportNumbers;
    unused: UnusedAddition[];
}

export type LayoutBuildOutcome = LayoutBuildRead | LayoutBuildRefusal | { kind: "problem"; problem: ImportProblem; entity_number?: number };

/** The first number of the build that is no entity of its blueprint, or the first addition for what the blueprint holds itself */
function misplacedNumber({ additions, circuit_set, section }: LayoutBuild, present: ReadonlySet<number>): LayoutBuildRefusal | undefined {
    const refused = (path: string, reason: string): LayoutBuildRefusal => ({ kind: "refused", reason, path });
    const keys = [["additions.entities", additions?.entities], ["additions.belts", additions?.belts], ["circuit_set", circuit_set]] as const;
    const named = [
        ...keys.flatMap(([path, table]) => Object.keys(table ?? {}).map(key => ({ path: `${path}.${key}`, entity_number: Number(key) }))),
        ...(section?.entities ?? []).map((entity_number, index) => ({ path: `section.entities.${index}`, entity_number })),
    ];
    const missing = named.find(({ entity_number }) => !present.has(entity_number));
    if (missing !== undefined) return refused(missing.path, `The blueprint of the build has no entity ${missing.entity_number}.`);
    for (const [key, addition] of Object.entries(additions?.entities ?? {})) {
        for (const field of ["recipe", "filters"] as const) {
            if (addition[field] !== undefined && circuit_set?.[Number(key)]?.includes(field) !== true) {
                return refused(`additions.entities.${key}.${field}`, `The blueprint holds the ${field} of entity ${key}: only a recipe or filters that a circuit sets can be an addition.`);
            }
        }
    }
    return undefined;
}

/** What a build states beside its entities, whatever its format */
export type BuildStatements = Pick<LayoutBuild, "setpoint" | "research" | "advanced" | "section" | "additions" | "numbers">;

function inputsOf({ setpoint, research, section, additions }: BuildStatements, stated: Pick<ImportInputs, "answers" | "lane_values" | "numbers">): ImportInputs {
    const entities = Object.entries(additions?.entities ?? {});
    const selection = section?.entities ?? [];
    const product = section?.product;
    return {
        research, ...stated,
        circuit_recipes: Object.fromEntries(entities.flatMap(([key, { recipe }]) => recipe === undefined ? [] : [[key, recipe]])),
        inserterFilters: Object.fromEntries(entities.flatMap(([key, { filters }]) => filters === undefined ? [] : [[key, filters]])),
        // the import narrows a selection to its product only while no item is chosen
        setpoint: { copies: setpoint.copies, ...(setpoint.item !== null && !(selection.length > 0 && product !== undefined) && { item: setpoint.item }) },
        ...(selection.length > 0 && { selection }),
        ...(product !== undefined && (selection.length > 0 ? { sectionProduct: product } : { product })),
    };
}

function configOf(build: ImportBuild, { setpoint: { item, items_per_second, copies, copy_offset, counts }, advanced }: BuildStatements): Config | null {
    if (item === null) return null;
    const offset = copy_offset ?? build.copy_offset;
    const output_lines = build.output_lines && outputLinesAtSetpoint(build.output_lines, build.output_lines_item, { item, copies });
    return {
        setpoint: { item, items_per_second, copies, ...(offset && { copy_offset: offset }), ...(counts !== undefined && { counts }) },
        machines: build.machines,
        ...(build.drills.length > 0 && { drills: { configs: build.drills } }),
        inserters: build.inserters,
        belts: build.belts,
        chests: build.chests,
        ...(advanced !== undefined && { overrides: advanced }),
        ...(output_lines && { output_lines }),
        ...(build.fluid_topology && { fluid_topology: build.fluid_topology }),
        research: build.research,
    };
}

/** Whether something stands open for which the page does not import a paste either */
function isBlocked({ missing_circuit_recipes = [], requester_blockers = [], silo_blockers = [], paste_causes }: ImportBuild, questions: LayoutBuildRead["questions"]): boolean {
    return questions.some(question => question.kind === "belt-addition" || isBlockingQuestion(question))
        || [missing_circuit_recipes, requester_blockers, silo_blockers, paste_causes].some(list => list.length > 0);
}

/** The import's question about a field of a lane that the user has to settle among the additions first */
function isAskedAsAddition({ kind, subject }: ImportQuestion, conflicts: readonly BeltAdditionQuestion[]): boolean {
    const field = questionField(kind);
    return field !== undefined && conflicts.some(conflict => conflict.field === field && conflict.subject.entity_number === subject.entity_number
        && (subject.lane === undefined || conflict.subject.lane === subject.lane));
}

/** `asks_sharing`: the lines whose sharing the import asks, by first piece, also those with no row */
function unusedOf(build: ImportBuild, entities: readonly Addition[], belts: GatheredAdditions, used: ReadonlySet<string>, asks_sharing: ReadonlySet<number>): UnusedAddition[] {
    const changed = (addition: Addition) => (addition.field === "sharing" && asks_sharing.has(addition.at)) || used.has(additionKey(addition.at, addition.field, addition.on === "lane" ? addition.lane : undefined))
        || isImportAdditionUsed(build, addition) || isHeldBack(build, addition);
    const named = (addition: Addition, entity_number: number): UnusedAddition =>
        ({ entity_number, field: addition.field, ...(addition.on === "lane" && { lane: addition.lane }) });
    return [
        ...entities.filter(addition => !changed(addition)).map(addition => named(addition, addition.at)),
        ...belts.agreed.filter(({ addition }) => !changed(addition)).flatMap(({ addition, tiles }) => tiles.map(tile => named(addition, tile))),
        ...belts.astray.map(addition => named(addition, addition.at)),
    ].sort((a, b) => a.entity_number - b.entity_number);
}

function readShaped(layout_build: LayoutBuild, data: FactorioData): LayoutBuildOutcome {
    const decoded = decodeBlueprintJson(layout_build.blueprint);
    if (decoded.kind === "problem" && decoded.problem !== "no-entities") {
        return decoded.problem === "not-a-blueprint" ? { kind: "refused", reason: "The blueprint of the build cannot be read.", path: "blueprint" } : decoded;
    }
    const read: readonly BlueprintEntityRead[] = decoded.kind === "blueprint" ? decoded.entities : [];
    const misplaced = misplacedNumber(layout_build, new Set(read.map(entity => entity.entity_number)));
    if (misplaced !== undefined) return misplaced;
    if (decoded.kind === "problem") return decoded;

    const { circuit_wires: _wires, ...blueprint } = decoded;
    return readDecoded({ ...blueprint, entities: withCircuitSet(read, layout_build.circuit_set) }, layout_build, data);
}

/** The rows, questions and configuration of these entities, as the import sees them, with what the build states */
export function readDecoded(blueprint: DecodedBlueprint, layout_build: BuildStatements, data: FactorioData): LayoutBuildOutcome {
    const { entities } = blueprint;
    const admitted = admitWorldEntities(entities).entities;
    const world = worldOf(admitted, worldDataOf(data));
    const geometry = geometryOf(world, admitted, geometryDataOf(data));
    const places = placesOf(world, geometry, DRILL_TYPES);
    const belts = gatherBeltAdditions(layout_build.additions?.belts, places);
    const lines = belts.agreed.map(({ addition }) => addition);
    const entity_additions = layout_build.additions?.entities ?? {};
    const on_entities = Object.entries(entity_additions).flatMap(([at, addition]) => Object.entries(addition).filter(([, value]) => value !== undefined)
        .map(([field, value]) => ({ on: "entity", at: Number(at), field, value }) as Addition));

    const numbers = rowNumbersOf(world, geometry, data, layout_build.numbers);
    const inputs = inputsOf(layout_build, { answers: answersOf([...on_entities, ...lines]), lane_values: laneValuesOf(lines), numbers });
    const importWith = (asked: ImportInputs) => {
        const whole = assembleWhole(blueprint, asked, data);
        return "kind" in whole ? { whole, outcome: whole } : { whole, outcome: chosenPartOf(whole, asked, data) };
    };
    const first = importWith(inputs);
    // as the page asks: a section that offers no choice of a product is read with the setpoint's item
    const { whole, outcome: imported } = inputs.sectionProduct === undefined || first.outcome.kind === "problem" || (first.outcome.products?.length ?? 0) > 1 ? first
        : importWith({ ...inputs, sectionProduct: undefined, setpoint: { ...inputs.setpoint, ...(layout_build.setpoint.item !== null && { item: layout_build.setpoint.item }) } });
    if ("kind" in whole) return whole;
    if (imported.kind === "problem") return imported;
    const used = new Set<string>();
    const with_rows = {
        ...withAdditions(imported, entity_additions, lines, used),
        whole: imported.whole && withAdditions(imported.whole, entity_additions, lines, used),
    };
    // a supply that the user states is not assumed
    const build = { ...with_rows, notes: with_rows.notes.filter(({ code, entity_number }) =>
        code !== "default:front-end-supply" || !used.has(additionKey(entity_number, "front_end_supply"))) };
    const conflicts = belts.questions.map(question => ({ ...question, subject: { ...question.subject, label: `Belt ${numbers.belts[question.subject.entity_number]}` } }));
    const questions = [...imported.questions.filter(question => !isAskedAsAddition(question, conflicts)), ...conflicts];
    const belt_of_line = new Map(build.layout.lines.map(line => [line.first, line.belt]));
    const reach_of = new Map(speedsOf(admitted, world, speedDataOf(data)).beacon_reach?.map(({ entity_number, reaches }) => [entity_number, reaches]));
    const asks_sharing = new Set(layout_build.setpoint.copies === 1 ? [] : geometry.lines
        .filter(({ first, sharing }) => places.arm_lines.includes(first) && sharing.some(({ basis }) => basis === "default")).map(line => line.first));
    const lanes_of = beltLanesOf(whole, lines, conflicts);
    return {
        kind: "read", build, questions,
        config: isBlocked(build, questions) ? null : configOf(build, layout_build),
        belt_tiles: geometry.lines.flatMap(({ first, pieces }) => pieces.map(entity_number => ({ entity_number, line: first, belt: belt_of_line.get(first) ?? null, lanes: lanes_of.get(entity_number)! })))
            .sort((a, b) => byNumber(a.entity_number, b.entity_number)),
        beacons: world.entities.filter(entity => entity.prototype === "beacon")
            .map(({ entity_number, position }) => ({ entity_number, position, reaches: reach_of.get(entity_number) ?? [] })).sort((a, b) => byNumber(a.entity_number, b.entity_number)),
        numbers,
        unused: unusedOf(build, on_entities, belts, used, asks_sharing),
    };
}

/** The rows, questions and configuration of a saved build, or why there are none. It takes any value and never throws. */
export function readLayoutBuild(value: unknown, data: FactorioData): LayoutBuildOutcome {
    try {
        const shaped = layoutBuildOf(value);
        return shaped.kind === "refused" ? shaped : readShaped(shaped.build, data);
    } catch {
        // data nested deeper than the checks can follow
        return { kind: "refused", reason: "The build cannot be read." };
    }
}
