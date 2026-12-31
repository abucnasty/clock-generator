/**
 * What the tests of a saved build share: the import of a paste, the way through a saved text, and small blueprints. The tests
 * write a build as a `CaseBuild`: a blueprint in the game's own form, with what the user stated beside it. `recordsOf` makes
 * the build of records of it, and `inCaseTerms` the other way.
 */
import fs from "node:fs";
import path from "node:path";
import { expect } from "vitest";
import { encodeBlueprintFileBrowser } from "../../src/blueprints/serde-browser";
import type { FactorioData } from "../../src/data/factorio-data-types";
import { followRowNumbers } from "../../src/config/row-numbers";
import { importBlueprint, type ImportBuild, type ImportInputs, type ImportList } from "../../src/import";
import { readBlueprint, writtenHead } from "../../src/blueprint-io/blueprint";
import { entityOfRecord, recordOfEntity } from "../../src/blueprint-io/entity";
import type { StoredBuild } from "../../src/build/build";
import { LIST_OF } from "../../src/build/edits/places";
import { BUILD_FORMAT } from "../../src/build/format";
import { readRecord } from "../../src/build/read-record";
import { recordKindOf, type EntityRecord } from "../../src/entities/record/all";
import { kindOf } from "../../src/entities/record/kinds";
import { entityAdditionOf, withAdditionsOn, type BeltAddition, type EntityAddition } from "../../src/layout-build/additions";
import type { Addition } from "../../src/layout-build/answers";
import type { PasteChoices } from "../../src/layout-build/of-paste";
import type { LayoutBuildRead } from "../../src/layout-build/read";
import { storedBuildOfPaste } from "../../src/stored-build/of-paste";
import { readStoredBuild, typesIn } from "../../src/stored-build/read";

const ENGINE = path.resolve(__dirname, "../..");
export const DATA = JSON.parse(fs.readFileSync(path.join(ENGINE, "resources/data-filtered.json"), "utf8")) as FactorioData;
const { profile, template, bonuses } = JSON.parse(fs.readFileSync(path.join(ENGINE, "src/import/fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];
export const RESEARCH: ImportInputs["research"] = { profile, template, bonuses };

export type Raw = Record<string, unknown>;
export type RawEntity = Raw & { entity_number: number; name: string };
export type Blueprint = Raw & { entities: readonly RawEntity[]; wires?: number[][] };

/** A build in the terms of the tests: what a record has is here in tables by entity number. `circuit_set`: what circuits set on an entity. */
export interface CaseBuild extends Pick<StoredBuild, "name" | "setpoint" | "research" | "section"> {
    blueprint: Raw;
    circuit_set?: Record<number, readonly CircuitSet[]>;
    /** By the names of a configuration */
    advanced?: PasteChoices["advanced"];
    additions?: { entities?: Record<number, EntityAddition>; belts?: Record<number, BeltAddition> };
    numbers?: Partial<Record<ImportList, Record<number, number>>>;
}
const CIRCUIT_SETS = ["recipe", "filters", "requests", "enabled"] as const;
export type CircuitSet = (typeof CIRCUIT_SETS)[number];

const typeOf = typesIn(DATA);
const orNone = <Table extends object>(table: Table): Table | undefined => Object.values(table).some(one => one !== undefined) ? table : undefined;
const withoutUndefined = <Value>(value: Value): Value => JSON.parse(JSON.stringify(value)) as Value;
const renamed = (fields: object, from: string, to: string): Raw => Object.fromEntries(Object.entries(fields).map(([key, value]) => [key === from ? to : key, value]));

/** A flag of a circuit as a record has it before the user answers, for a kind that has it */
function circuitSetOf(kind: EntityRecord["kind"], flags: readonly string[]): Raw | undefined {
    const flagged = flags.map((flag): [string, unknown] => [flag, flag === "recipe" || flag === "filters" ? null : true]);
    return orNone(Object.fromEntries(flagged.filter(([flag, value]) =>
        readRecord(recordKindOf(kind), { kind, prototype: "any", entity_number: 1, position: { x: 0, y: 0 }, circuit_set: { [flag]: value } }).kind === "record")));
}

/** The build of records of this blueprint, as a paste of it gives them, with all that is stated beside it. A lane keeps also the marks of a step that is not at its end. */
export function recordsOf({ blueprint, additions, numbers, circuit_set, advanced, ...stated }: CaseBuild): StoredBuild {
    const read = readBlueprint(blueprint);
    if (read.kind === "refused") throw new Error(read.reason);
    const entities = read.entities.map(({ raw }) => {
        const { name } = raw as { name: string }, outcome = recordOfEntity(recordKindOf(kindOf(name, typeOf(name))), raw, { wired: false });
        if (outcome.kind === "refused") throw new Error(outcome.reason);
        const { entity_number, kind } = outcome.record, set = circuitSetOf(kind, circuit_set?.[entity_number] ?? []);
        const list = LIST_OF[kind], stated = Object.entries(additions?.entities?.[entity_number] ?? {}).map(([field, value]) => ({ on: "entity", at: entity_number, field, value }) as Addition);
        const record = withAdditionsOn({ ...outcome.record, ...(set && { circuit_set: set }) } as EntityRecord, stated, list && numbers?.[list]?.[entity_number]);
        const { flow_direction, lane_1, lane_2 } = additions?.belts?.[entity_number] ?? {};
        const lanes = orNone({ ...(lane_1 && { 1: renamed(lane_1, "export_rate", "secondary_setpoint") }), ...(lane_2 && { 2: renamed(lane_2, "export_rate", "secondary_setpoint") }) });
        return { ...record, ...(flow_direction !== undefined && { flow_direction }), ...(lanes && { lanes }) } as EntityRecord;
    });
    return withoutUndefined({ format: BUILD_FORMAT, ...stated, ...read.head, advanced: advanced && renamed(advanced, "terminal_swing_count", "setpoint_swing_count"), entities }) as StoredBuild;
}

/** The numbers with a table for each list, as a read gives them: a build of records has none for a list without a row */
export const inEachList = (numbers: CaseBuild["numbers"]) => ({ machines: {}, drills: {}, inserters: {}, belts: {}, chests: {}, ...numbers });

/** A build of records in the terms of the cases */
export function inCaseTerms({ format: _format, entities, name, setpoint, research, section, advanced, ...of_blueprint }: StoredBuild): CaseBuild {
    const belts = entities.flatMap(record => {
        const { entity_number, flow_direction, lanes } = record as EntityRecord & { flow_direction?: number; lanes?: Record<1 | 2, Raw | undefined> };
        const addition = orNone({ flow_direction, lane_1: lanes?.[1] && renamed(lanes[1], "secondary_setpoint", "export_rate"), lane_2: lanes?.[2] && renamed(lanes[2], "secondary_setpoint", "export_rate") });
        return addition === undefined ? [] : [[entity_number, addition]];
    });
    const additions = Object.fromEntries(entities.map(record => [record.entity_number, entityAdditionOf(record)] as const).filter(([, addition]) => Object.keys(addition).length > 0));
    const numbers: NonNullable<CaseBuild["numbers"]> = {};
    for (const { kind, entity_number, number } of entities) {
        const list = LIST_OF[kind];
        if (list !== undefined && number !== undefined) (numbers[list] ??= {})[entity_number] = number;
    }
    const circuit_set = Object.fromEntries(entities.flatMap(record => {
        const set = "circuit_set" in record ? record.circuit_set ?? {} : {}, kinds = CIRCUIT_SETS.filter(kind => kind in set);
        return kinds.length === 0 ? [] : [[record.entity_number, kinds]];
    }));
    return withoutUndefined({
        name, setpoint, research, section, advanced: advanced && renamed(advanced, "setpoint_swing_count", "terminal_swing_count"),
        blueprint: { ...writtenHead(of_blueprint), entities: entities.map(record => entityOfRecord(recordKindOf(record.kind), record)) },
        additions: orNone({ entities: orNone(additions), belts: orNone(Object.fromEntries(belts)) }), numbers: orNone(numbers), circuit_set: orNone(circuit_set),
    }) as CaseBuild;
}

export const encode = (blueprint: Raw): string => encodeBlueprintFileBrowser({ blueprint } as never);
export const at = (entity_number: number, name: string, x: number, y: number, more: Raw = {}): RawEntity => ({ entity_number, name, position: { x, y }, ...more });
/** Turbo belts going east from `x`, numbered from `first` */
export const belts = (first: number, count: number, x: number, y: number): RawEntity[] =>
    Array.from({ length: count }, (_, index) => at(first + index, "turbo-transport-belt", x + index, y, { direction: 4 }));
/** A legendary stack inserter that takes from the north and drops to the south */
export const arm = (entity_number: number, x: number, y: number, more: Raw = {}): RawEntity => at(entity_number, "stack-inserter", x, y, { quality: "legendary", ...more });
export const blueprintOf = (entities: readonly RawEntity[], more: Raw = {}): Blueprint => ({ item: "blueprint", version: 562954248388608, entities, ...more });

export function importOf(text: string, change: Partial<ImportInputs> = {}): ImportBuild {
    const build = importBlueprint(text, { research: RESEARCH, answers: {}, ...change }, DATA);
    if (build.kind !== "build") throw new Error(build.problem);
    return build;
}

/** The import of a text once each question has an answer, with the inputs that gave it. It keeps the answers so far, as the page does, also those that are not asked now. */
export function settle(text: string, change: Partial<ImportInputs> = {}, known: ImportInputs["answers"] = {}): { build: ImportBuild; inputs: ImportInputs } {
    const answers = { ...known };
    for (let round = 0; round < 30; round++) {
        const inputs = { research: RESEARCH, answers, ...change };
        const build = importOf(text, inputs);
        const open = build.questions.filter(question => !(question.key in answers));
        if (open.length === 0) return { build, inputs };
        for (const { key, kind, candidates } of open) answers[key] = kind === "lane-export" ? "10" : candidates[0] ?? null;
    }
    throw new Error("questions did not settle");
}

/** The paste as it is saved */
export function saved(text: string, inputs: ImportInputs, build: ImportBuild, choices: Partial<PasteChoices> = {}): CaseBuild {
    const stored = storedBuildOfPaste(text, inputs, build, DATA, { items_per_second: 10, ...choices });
    if ("kind" in stored) throw new Error(stored.problem);
    return inCaseTerms(stored);
}

/** A build with this blueprint, by default with nothing added */
export const buildOf = (entities: readonly RawEntity[], change: Partial<CaseBuild> = {}): CaseBuild => ({
    blueprint: blueprintOf(entities), setpoint: { item: null, items_per_second: 10, copies: 1 }, research: RESEARCH, ...change,
});

/** A build read from the text that it is stored as */
export function readStored(build: CaseBuild): LayoutBuildRead {
    const outcome = readStoredBuild(JSON.parse(JSON.stringify(recordsOf(build))), DATA);
    if (outcome.kind !== "read") throw new Error(JSON.stringify(outcome));
    return outcome;
}

/** What the page takes of an import */
export const takenOf = ({ machines, drills, inserters, belts, chests, suggested_target, output_lines, output_lines_item, research, questions, fluid_topology, copy_offset, selection }: ImportBuild) =>
    ({ machines, drills, inserters, belts, chests, suggested_target, output_lines, output_lines_item, research, questions, fluid_topology, copy_offset, selection });

/** Without the numbers that only name a belt or a drill to the user */
export const withoutLabels = (taken: unknown): unknown => JSON.parse(JSON.stringify(taken, (key, value) => key === "label" || key === "place" ? undefined : value));

/**
 * What the page takes of a read build, each row with the number that the paste gives the same entity, references included and
 * in the order of the read. `renumbered` are the lists where a number differs. It throws where the two have other rows.
 */
export function inPasteNumbers(read: ImportBuild, paste: ImportBuild): { taken: Partial<ReturnType<typeof takenOf>>; renumbered: ImportList[] } {
    const rows = ({ entities }: ImportBuild) => new Map(entities.flatMap(({ entity_number, row }) => row === undefined ? [] : [[`${row.list}:${entity_number}`, row] as const]));
    const [of_read, of_paste] = [rows(read), rows(paste)];
    const paste_number = new Map<string, number>(), read_number = new Map<string, number>();
    for (const [key, { list, id }] of of_read) {
        const other = of_paste.get(key)?.id;
        if (other === undefined || (paste_number.get(`${list}:${id}`) ?? other) !== other || (read_number.get(`${list}:${other}`) ?? id) !== id) throw new Error(`${key} has no row of its own in both`);
        paste_number.set(`${list}:${id}`, other);
        read_number.set(`${list}:${other}`, id);
    }
    if (of_read.size !== of_paste.size) throw new Error("the paste has more rows");
    const numberOf = (list: ImportList, id: number) => paste_number.get(`${list}:${id}`);
    const own = <Row extends { id?: number }>(list: ImportList, table: readonly Row[]): Row[] => table.map(row => ({ ...row, id: numberOf(list, row.id!) }));
    const { machines, drills, inserters, belts, chests, research, output_lines, fluid_topology, ...rest } = takenOf(read);
    const followed = followRowNumbers({
        machines: own("machines", machines), drills: { configs: own("drills", drills) }, inserters: own("inserters", inserters), belts: own("belts", belts), chests: own("chests", chests), research,
        ...(output_lines && { output_lines }), ...(fluid_topology && { fluid_topology }),
    }, numberOf);
    // the belts of a suggested rate, which are in no configuration, and what the text of its limit names, as in "Machines 1, 2 and 4"
    const inText = (text: string) => text.replace(/\b(machine|drill|inserter|belt|chest)(s?) (\d+(?:(?:, | and )\d+)*)/gi, (_, name: string, plural: string, ids: string) =>
        `${name}${plural} ${ids.replace(/\d+/g, id => String(numberOf(`${name.toLowerCase()}s` as ImportList, Number(id))))}`);
    const { belt_limit, build_limit } = rest.suggested_target ?? {};
    const suggested_target = rest.suggested_target && { ...rest.suggested_target,
        ...(belt_limit && { belt_limit: {
            ...belt_limit, belt_id: numberOf("belts", belt_limit.belt_id)!, ...(belt_limit.lanes && { lanes: belt_limit.lanes.map(lane => ({ ...lane, belt: numberOf("belts", lane.belt)! })) }),
        } }),
        ...(build_limit && { build_limit: { ...build_limit, text: build_limit.text === null ? null : inText(build_limit.text) } }),
    };
    const renumbered = (["machines", "drills", "inserters", "belts", "chests"] as const).filter(list => [...paste_number].some(([key, id]) => key.startsWith(`${list}:`) && key !== `${list}:${id}`));
    return { taken: { ...rest, suggested_target, output_lines, ...followed, drills: followed.drills.configs } as Partial<ReturnType<typeof takenOf>>, renumbered };
}

/** The picture, the table, the questions and the rows call each entity by one number */
export function expectOneNumber({ build, belt_tiles, questions, numbers }: LayoutBuildRead): void {
    for (const { entities, layout: { lines, drills, inserter_lines, held_back } } of build.whole ? [build, build.whole] : [build]) {
        for (const { entity_number, row } of entities) if (row !== undefined) expect([row.list, entity_number, row.id]).toEqual([row.list, entity_number, numbers[row.list][entity_number]]);
        for (const { first, place, belt } of lines) expect([first, place, belt ?? place]).toEqual([first, numbers.belts[first], numbers.belts[first]]);
        for (const { entity_number, place, drill } of drills) expect([place, drill ?? place]).toEqual([numbers.drills[entity_number], numbers.drills[entity_number]]);
        const held = new Map(held_back.inserters.map(inserter => [inserter.id, inserter]));
        for (const { entity_number, id, held_back: waits, source_line, sink_line } of inserter_lines) {
            expect([entity_number, id]).toEqual([entity_number, numbers.inserters[entity_number]]);
            const row = waits ? held.get(id)! : [...build.inserters, ...build.whole?.inserters ?? []].find(inserter => inserter.id === id)!;
            if (source_line !== null) expect(row.source.id).toBe(numbers.belts[source_line]);
            if (sink_line !== null) expect(row.sink.id).toBe(numbers.belts[sink_line]);
        }
        const open_lines = lines.filter(({ belt }) => belt === null).map(({ place }) => place);
        const open_drills = drills.filter(({ drill }) => drill === null).map(({ place }) => place);
        expect(open_lines).toEqual(expect.arrayContaining(held_back.belts.map(({ id }) => id)));
        expect(open_drills).toEqual(expect.arrayContaining(held_back.drills.map(({ id }) => id)));
    }
    for (const { entity_number, line } of belt_tiles) expect(numbers.belts[entity_number]).toBe(numbers.belts[line]);
    for (const { kind, subject } of questions) if (kind !== "output-end") {
        expect(subject.label).toBe(kind === "drill-ore" ? `Drill ${numbers.drills[subject.entity_number]}` : `Belt ${numbers.belts[subject.entity_number]}`);
    }
}
