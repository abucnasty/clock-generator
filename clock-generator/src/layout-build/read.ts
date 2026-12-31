/**
 * The rows of a saved build: it calculates them each time from the records, by the way of a pasted blueprint (src/resolve/).
 * What the user stated goes in as answers where the import can read it, and else onto the rows. The rules are in
 * docs/maintainer/entity-records.md.
 */
import { requestRowStanding } from "../config/chest-filters";
import { outputLinesAtSetpoint } from "../config/output-lines-at-setpoint";
import type { StoredBuild } from "../build/build";
import type { Config } from "../config/schema";
import type { FactorioData } from "../data/factorio-data-types";
import type { EntityRecord } from "../entities/record/all";
import type { Refusal } from "../entities/record/refusal";
import { byNumber, DRILL_TYPES, speedDataOf } from "../import/assemble-data";
import { isBlockingQuestion, type ImportBuild, type ImportInputs, type ImportNumbers, type ImportProblem, type ImportQuestion } from "../import/outcome";
import { placesOf } from "../import/question-layout";
import { speedsOf } from "../import/speeds";
import { contextOf, resolve } from "../resolve/resolve";
import { sourceOfBuild } from "../resolve/source";
import { entityAdditionOf, hasUnusedFilters } from "./additions";
import { answersOf, chestOverridesOf, drillOverridesOf, inserterOverridesOf, laneValuesOf, machineFuelsOf, machineOverridesOf, questionField, type Addition } from "./answers";
import { beltLanesOf, type BeltLanes } from "./belt-lanes";
import { gatherBeltAdditions, type BeltAdditionQuestion, type GatheredAdditions } from "./belt-additions";
import { rowNumbersOf } from "./numbers";
import { additionKey, isHeldBack, isImportAdditionUsed, withAdditions } from "./rows";

/** A belt piece: the first piece of its line, the id of its belt row, null where the line has no row, and what can be on its two lanes */
export interface BeltTile { entity_number: number; line: number; belt: number | null; lanes: BeltLanes }

/** A beacon and the entities in its supply area, by number; also those that take nothing from a beacon */
export interface BeaconArea { entity_number: number; position: { x: number; y: number }; reaches: number[] }

/** An addition that no row states and that no question took, and the entity that it stands at */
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
    /** Chests that an input loader fills; loaders are not modelled as a supply in the clock */
    loader_fed_chests?: number[];
    /** Requester chests taken from by a routed inserter with no active request, no incoming feed, and no requester blocker */
    unsupplied_requesters?: number[];
    /** The number of all that can be a row, to store with the build: a read with them gives the same numbers */
    numbers: ImportNumbers;
    unused: UnusedAddition[];
    /** The records of the entities that the game data did not have when the build was saved and has now, each as its kind. The build is to store them, as `numbers`. */
    lifted?: EntityRecord[];
}

export type LayoutBuildOutcome = LayoutBuildRead | Refusal | { kind: "problem"; problem: ImportProblem; entity_number?: number };

function inputsOf({ setpoint, research, section }: StoredBuild, stated: Pick<ImportInputs, "answers" | "lane_values" | "drill_overrides" | "machine_overrides" | "machine_fuels" | "inserter_overrides" | "chest_overrides" | "numbers" | "circuit_recipes" | "inserterFilters">): ImportInputs {
    const selection = section?.entities ?? [];
    const product = section?.product;
    return {
        research, ...stated,
        // the import narrows a selection to its product only while no item is chosen
        setpoint: { copies: setpoint.copies, ...(setpoint.item !== null && !(selection.length > 0 && product !== undefined) && { item: setpoint.item }) },
        ...(selection.length > 0 && { selection }),
        ...(product !== undefined && (selection.length > 0 ? { sectionProduct: product } : { product })),
    };
}

function configOf(build: ImportBuild, { setpoint: { item, items_per_second, copies, copy_offset, counts }, advanced }: StoredBuild): Config | null {
    if (item === null) return null;
    const { setpoint_swing_count, ...settings } = advanced ?? {};
    const offset = copy_offset ?? build.copy_offset;
    const output_lines = build.output_lines && outputLinesAtSetpoint(build.output_lines, build.output_lines_item, { item, copies });
    return {
        setpoint: { item, items_per_second, copies, ...(offset && { copy_offset: offset }), ...(counts !== undefined && { counts }) },
        machines: build.machines,
        ...(build.drills.length > 0 && { drills: { configs: build.drills } }),
        inserters: build.inserters,
        belts: build.belts,
        // A rocket silo stated as empty generates identically to one with nothing stated; the saved build and import keep `contents: []`.
        chests: build.chests.map(chest =>
            chest.type === "rocket-silo" && chest.contents !== undefined && chest.contents.length === 0
                ? (({ contents: _contents, ...rest }) => rest)(chest)
                : chest,
        ),
        ...(advanced !== undefined && { overrides: { ...settings, ...(setpoint_swing_count !== undefined && { terminal_swing_count: setpoint_swing_count }) } }),
        ...(output_lines && { output_lines }),
        ...(build.fluid_topology && { fluid_topology: build.fluid_topology }),
        research: build.research,
    };
}

/** Whether something stands open for which the page does not import a paste either */
function isBlocked({ missing_circuit_recipes = [], requester_blockers = [], silo_blockers = [], paste_causes, stated_contradictions = [] }: ImportBuild, questions: LayoutBuildRead["questions"]): boolean {
    return questions.some(question => question.kind === "belt-addition" || isBlockingQuestion(question))
        || [missing_circuit_recipes, requester_blockers, silo_blockers, paste_causes, stated_contradictions].some(list => list.length > 0);
}

/** The import's question about a field of a lane that the user has to settle among the additions first */
function isAskedAsAddition({ kind, subject }: ImportQuestion, conflicts: readonly BeltAdditionQuestion[]): boolean {
    const field = questionField(kind);
    return field !== undefined && conflicts.some(conflict => conflict.field === field && conflict.subject.entity_number === subject.entity_number
        && (subject.lane === undefined || conflict.subject.lane === subject.lane));
}

/** `asks_sharing`: the lines whose sharing the import asks, by first piece, also those with no row */
function unusedOf(build: ImportBuild, entities: readonly Addition[], belts: GatheredAdditions, used: ReadonlySet<string>, asks_sharing: ReadonlySet<number>, used_stated_lanes: ReadonlySet<string>): UnusedAddition[] {
    const changed = (addition: Addition) => (addition.field === "sharing" && asks_sharing.has(addition.at))
        || (addition.on === "lane" && addition.field === "item" && used_stated_lanes.has(`${addition.at}:${addition.lane}`))
        || used.has(additionKey(addition.at, addition.field, addition.on === "lane" ? addition.lane : undefined))
        || isImportAdditionUsed(build, addition) || isHeldBack(build, addition);
    const named = (addition: Addition, entity_number: number): UnusedAddition =>
        ({ entity_number, field: addition.field, ...(addition.on === "lane" && { lane: addition.lane }) });
    return [
        ...entities.filter(addition => !changed(addition)).map(addition => named(addition, addition.at)),
        ...belts.agreed.filter(({ addition }) => !changed(addition)).flatMap(({ addition, tiles }) => tiles.map(tile => named(addition, tile))),
        ...belts.astray.map(addition => named(addition, addition.at)),
    ].sort((a, b) => a.entity_number - b.entity_number);
}

/** The additions on the entities themselves, each on its own */
const additionsOn = (record: EntityRecord): Addition[] =>
    Object.entries(entityAdditionOf(record)).map(([field, value]) => ({ on: "entity", at: record.entity_number, field, value }) as Addition);

/** The rows, questions and configuration of a build whose records are checked */
export function readRecords(build_of_records: StoredBuild, data: FactorioData): LayoutBuildOutcome {
    const source = sourceOfBuild(build_of_records, data);
    if ("kind" in source) return source.problem === "not-a-blueprint" ? { kind: "refused", reason: "The build has a value that the game does not write.", path: "entities" } : source;
    const { setpoint } = build_of_records;
    const records = [...build_of_records.entities].sort((a, b) => byNumber(a.entity_number, b.entity_number));
    const on_entities = records.flatMap(additionsOn);
    const circuit_recipes = Object.fromEntries(on_entities.flatMap(({ at, field, value }) => field === "recipe" ? [[at, value]] : []));
    const inserter_filters = Object.fromEntries(on_entities.flatMap(({ at, field, value }) => field === "filters" ? [[at, value]] : []));
    const context = contextOf(source, circuit_recipes, data);
    const { world, geometry } = context;
    const places = placesOf(world, geometry, DRILL_TYPES);
    const belts = gatherBeltAdditions(records, places);
    const lines = belts.agreed.map(({ addition }) => addition);

    const numbers = rowNumbersOf(world, geometry, data, records);
    const drill_overrides = drillOverridesOf(records.filter(record => record.kind === "drill").flatMap(additionsOn));
    const machine_additions = records.filter(record => record.kind === "machine").flatMap(additionsOn);
    const machine_overrides = machineOverridesOf(machine_additions);
    const machine_fuels = machineFuelsOf(machine_additions);
    const inserter_overrides = inserterOverridesOf(records.filter(record => record.kind === "inserter").flatMap(additionsOn));
    const chest_overrides = chestOverridesOf(records.filter(record => record.kind === "vehicle" || record.kind === "rocket-silo").flatMap(additionsOn));
    const inputs = inputsOf(build_of_records, { answers: answersOf([...on_entities, ...lines]), lane_values: laneValuesOf(lines), drill_overrides, machine_overrides, machine_fuels, inserter_overrides, chest_overrides, numbers, circuit_recipes, inserterFilters: inserter_filters });
    const first = resolve(context, inputs, data);
    // as the page asks: a section that offers no choice of a product is read with the setpoint's item
    const resolved = inputs.sectionProduct === undefined || "kind" in first || (first.chosen.products?.length ?? 0) > 1 ? first
        : resolve(context, { ...inputs, sectionProduct: undefined, setpoint: { ...inputs.setpoint, ...(setpoint.item !== null && { item: setpoint.item }) } }, data);
    if ("kind" in resolved) return resolved;
    const { whole, chosen: imported } = resolved;
    const used = new Set<string>();
    const build = {
        ...withAdditions(imported, lines, used),
        whole: imported.whole && withAdditions(imported.whole, lines, used),
    };
    const conflicts = belts.questions.map(question => ({ ...question, subject: { ...question.subject, label: `Belt ${numbers.belts[question.subject.entity_number]}` } }));
    const questions = [...imported.questions.filter(question => !isAskedAsAddition(question, conflicts)), ...conflicts];
    const belt_of_line = new Map(build.layout.lines.map(line => [line.first, line.belt]));
    const reach_of = new Map(speedsOf(context.entities, world, speedDataOf(data)).beacon_reach?.map(({ entity_number, reaches }) => [entity_number, reaches]));
    const asks_sharing = new Set(setpoint.copies === 1 ? [] : geometry.lines
        .filter(({ first, sharing }) => places.arm_lines.includes(first) && sharing.some(({ basis }) => basis === "default")).map(line => line.first));
    const lanes_of = beltLanesOf(whole, lines, conflicts);
    const loader_fed_chests = [...new Set(
        world.pieces.flatMap(piece => piece.kind === "loader" && piece.end === "input" && piece.loader?.chest != null ? [piece.loader.chest] : []),
    )].sort(byNumber);
    const view_for_chests = build.whole ?? build;
    const active_chest_rows = new Set(view_for_chests.entities.filter(e => e.row?.list === "chests").map(e => e.entity_number));
    const blocked_requesters = new Set((build.requester_blockers ?? []).map(b => b.entity_number));
    const routed_taken_chests = new Set(geometry.ends.flatMap(end => end.source?.target === "chest" && end.sink !== null ? [end.source.entity_number] : []));
    const incoming_inserter_chests = new Set(geometry.ends.flatMap(end => end.sink?.target === "chest" ? [end.sink.entity_number] : []));
    const hasCountedRequest = (record: Extract<EntityRecord, { kind: "chest" }>): boolean =>
        (record.request_filters?.sections ?? []).some(section =>
            (section.filters ?? []).some(row =>
                requestRowStanding({ item: row.name, type: row.type, quality: row.quality, comparator: row.comparator, count: row.count }, section).kind === "counts",
            ),
        );
    const unsupplied_requesters = records
        .filter((record): record is Extract<EntityRecord, { kind: "chest" }> => record.kind === "chest"
            && record.prototype === "requester-chest"
            && routed_taken_chests.has(record.entity_number)
            && !active_chest_rows.has(record.entity_number)
            && !incoming_inserter_chests.has(record.entity_number)
            && !blocked_requesters.has(record.entity_number)
            && record.circuit_set?.requests !== true
            && !hasCountedRequest(record))
        .map(record => record.entity_number);
    return {
        kind: "read", build, questions,
        config: isBlocked(build, questions) ? null : configOf(build, build_of_records),
        belt_tiles: geometry.lines.flatMap(({ first, pieces }) => pieces.map(entity_number => ({ entity_number, line: first, belt: belt_of_line.get(first) ?? null, lanes: lanes_of.get(entity_number)! })))
            .sort((a, b) => byNumber(a.entity_number, b.entity_number)),
        ...(loader_fed_chests.length > 0 && { loader_fed_chests }),
        ...(unsupplied_requesters.length > 0 && { unsupplied_requesters }),
        beacons: world.entities.filter(entity => entity.prototype === "beacon")
            .map(({ entity_number, position }) => ({ entity_number, position, reaches: reach_of.get(entity_number) ?? [] })).sort((a, b) => byNumber(a.entity_number, b.entity_number)),
        numbers,
        unused: [
            ...unusedOf(build, on_entities, belts, used, asks_sharing, whole.flows.used_stated_lanes),
            ...records.filter(hasUnusedFilters).map(({ entity_number }) => ({ entity_number, field: "filters" as const })),
        ].sort((a, b) => byNumber(a.entity_number, b.entity_number)),
    };
}
