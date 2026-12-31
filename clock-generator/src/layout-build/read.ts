/**
 * The rows of a saved build: it calculates them each time from the records, by the way of a pasted blueprint (src/resolve/).
 * Every stated value counts inside the import itself, and one result comes out: ready (with a configuration for the planner)
 * or partial (with what is missing and no configuration). The rules are in docs/maintainer/entity-records.md.
 */
import { requestRowStanding } from "../config/chest-filters";
import { outputLinesAtSetpoint } from "../config/output-lines-at-setpoint";
import type { StoredBuild } from "../build/build";
import type { Config } from "../config/schema";
import type { FactorioData } from "../data/factorio-data-types";
import type { EntityRecord } from "../entities/record/all";
import type { Refusal } from "../entities/record/refusal";
import { byNumber, DRILL_TYPES } from "../import/assemble-data";
import type { ImportBuild, ImportInputs, ImportProblem, ImportQuestion } from "../import/outcome";
import { placesOf } from "../import/question-layout";
import { inserterResearchedHandOf } from "../import/stated-marks";
import { contextOf, resolve } from "../resolve/resolve";
import {
    missingOf,
    statedValuesOf,
    unusedOfStated,
    type BeltAdditionQuestion,
    type PartialResult,
    type ReadyResult,
    type StatedInput,
} from "../resolve/result";
import { sourceOfBuild } from "../resolve/source";
import { entityAdditionOf, hasUnusedFilters } from "./additions";
import { answersOf, beltOverridesOf, chestOverridesOf, drillOverridesOf, inserterOverridesOf, laneValuesOf, machineFuelsOf, machineOverridesOf, questionField, type Addition } from "./answers";
import { beltLanesOf, type BeltLanes } from "./belt-lanes";
import { gatherBeltAdditions } from "./belt-additions";
import { rowNumbersOf } from "./numbers";

/** A belt piece: the first piece of its line, the id of its belt row, null where the line has no row, and what can be on its two lanes */
export interface BeltTile { entity_number: number; line: number; belt: number | null; lanes: BeltLanes }

/** A beacon and the entities in its supply area, by number; also those that take nothing from a beacon */
export interface BeaconArea { entity_number: number; position: { x: number; y: number }; reaches: number[] }

interface LayoutReadExtras {
    belt_tiles: BeltTile[];
    beacons: BeaconArea[];
    /** Chests that an input loader fills; loaders are not modelled as a supply in the clock */
    loader_fed_chests?: number[];
    /** Requester chests taken from by a routed inserter with no active request, no incoming feed, and no requester blocker */
    unsupplied_requesters?: number[];
    /** Researched hand size of each inserter prototype present in the build (same calculation as `applyResearch`). */
    inserter_hands?: Record<string, number>;
    /** The records of the entities that the game data did not have when the build was saved and has now, each as its kind. The build is to store them, as `numbers`. */
    lifted?: EntityRecord[];
}

export type ReadyBuildRead = ReadyResult & LayoutReadExtras;
export type PartialBuildRead = PartialResult & LayoutReadExtras;
export type LayoutBuildRead = ReadyBuildRead | PartialBuildRead;

export type LayoutBuildOutcome = LayoutBuildRead | Refusal | { kind: "problem"; problem: ImportProblem; entity_number?: number };

function inputsOf({ setpoint, research, section }: StoredBuild, stated: Pick<ImportInputs, "answers" | "lane_values" | "belt_overrides" | "drill_overrides" | "machine_overrides" | "machine_fuels" | "inserter_overrides" | "chest_overrides" | "numbers" | "circuit_recipes" | "inserterFilters">): ImportInputs {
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

function configOf(build: ImportBuild, { setpoint: { item, items_per_second, copies, copy_offset, counts }, advanced }: StoredBuild): Config {
    const { setpoint_swing_count, ...settings } = advanced ?? {};
    const offset = copy_offset ?? build.copy_offset;
    const output_lines = build.output_lines && outputLinesAtSetpoint(build.output_lines, build.output_lines_item, { item: item!, copies });
    return {
        setpoint: { item: item!, items_per_second, copies, ...(offset && { copy_offset: offset }), ...(counts !== undefined && { counts }) },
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

/** The import's question about a field of a lane that the user has to settle among the additions first */
function isAskedAsAddition({ kind, subject }: ImportQuestion, conflicts: readonly BeltAdditionQuestion[]): boolean {
    const field = questionField(kind);
    return field !== undefined && conflicts.some(conflict => conflict.field === field && conflict.subject.entity_number === subject.entity_number
        && (subject.lane === undefined || conflict.subject.lane === subject.lane));
}

/** The additions on the entities themselves, each on its own */
const additionsOn = (record: EntityRecord): Extract<Addition, { on: "entity" }>[] =>
    Object.entries(entityAdditionOf(record)).map(([field, value]) => ({ on: "entity", at: record.entity_number, field, value }) as Extract<Addition, { on: "entity" }>);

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
    const inputs = inputsOf(build_of_records, { answers: answersOf([...on_entities, ...lines]), lane_values: laneValuesOf(lines), belt_overrides: beltOverridesOf(lines), drill_overrides, machine_overrides, machine_fuels, inserter_overrides, chest_overrides, numbers, circuit_recipes, inserterFilters: inserter_filters });
    const first = resolve(context, inputs, data);
    // as the page asks: a section that offers no choice of a product is read with the setpoint's item
    const resolved = inputs.sectionProduct === undefined || "kind" in first || (first.chosen.products?.length ?? 0) > 1 ? first
        : resolve(context, { ...inputs, sectionProduct: undefined, setpoint: { ...inputs.setpoint, ...(setpoint.item !== null && { item: setpoint.item }) } }, data);
    if ("kind" in resolved) return resolved;
    const { whole, chosen: build, chosen_marks } = resolved;
    const conflicts = belts.questions.map(question => ({ ...question, subject: { ...question.subject, label: `Belt ${numbers.belts[question.subject.entity_number]}` } }));
    const questions = [...build.questions.filter(question => !isAskedAsAddition(question, conflicts)), ...conflicts];
    const belt_of_line = new Map(build.layout.lines.map(line => [line.first, line.belt]));
    const reach_of = new Map(whole.beacon_reach.map(({ entity_number, reaches }) => [entity_number, reaches]));
    const lanes_of = beltLanesOf(whole, lines, conflicts);
    const unused_loader_filters = records.filter(hasUnusedFilters).map(record => ({
        entity_number: record.entity_number,
        value: (record.kind === "loader" ? record.circuit_set?.filters : undefined) ?? [],
    }));
    const inserter_hands = records.flatMap(record =>
        record.kind === "inserter" && record.override_stack_size !== undefined
            ? [{ entity_number: record.entity_number, value: record.override_stack_size }]
            : []);
    const stated = statedValuesOf(
        { build, chosen_marks, whole_marks: whole.marks, used_circuit_recipes: context.used_circuit_recipes },
        {
            entities: on_entities as readonly Extract<StatedInput, { on: "entity" }>[],
            agreed_belts: belts.agreed as readonly { addition: Exclude<StatedInput, { on: "entity" }>; tiles: readonly number[] }[],
            conflicts,
            astray_belts: belts.astray as readonly Exclude<StatedInput, { on: "entity" }>[],
            unused_loader_filters,
            inserter_hands,
        },
    );
    const unused = unusedOfStated(stated);
    const missing = missingOf(build, questions, setpoint.item);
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
    const inserter_hands_by_type: Record<string, number> = {};
    for (const record of records) {
        if (record.kind !== "inserter" || Object.hasOwn(inserter_hands_by_type, record.prototype)) continue;
        const hand = inserterResearchedHandOf(record.prototype, build_of_records.research.bonuses, data);
        if (hand !== undefined) inserter_hands_by_type[record.prototype] = hand;
    }
    const common = {
        kind: "read" as const,
        build,
        questions,
        belt_tiles: geometry.lines.flatMap(({ first, pieces }) => pieces.map(entity_number => ({ entity_number, line: first, belt: belt_of_line.get(first) ?? null, lanes: lanes_of.get(entity_number)! })))
            .sort((a, b) => byNumber(a.entity_number, b.entity_number)),
        ...(loader_fed_chests.length > 0 && { loader_fed_chests }),
        ...(unsupplied_requesters.length > 0 && { unsupplied_requesters }),
        ...(Object.keys(inserter_hands_by_type).length > 0 && { inserter_hands: inserter_hands_by_type }),
        beacons: world.entities.filter(entity => entity.prototype === "beacon")
            .map(({ entity_number, position }) => ({ entity_number, position, reaches: reach_of.get(entity_number) ?? [] })).sort((a, b) => byNumber(a.entity_number, b.entity_number)),
        numbers,
        stated,
        unused,
    };
    return missing.length === 0
        ? { ...common, status: "ready", config: configOf(build, build_of_records) }
        : { ...common, status: "partial", missing };
}
