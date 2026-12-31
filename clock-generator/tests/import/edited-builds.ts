/**
 * The formats of a saved build that the tests of the edits run on. Each case is written once, in the terms of a blueprint with
 * the additions beside it. For a build of records the case becomes records, the edit works on these, and the outcome comes back
 * in the same terms, so that one expectation holds for both. To take out the format of today, remove its row from `FORMATS`.
 */
import { expect } from "vitest";
import { readBlueprint, writtenBlueprint } from "../../src/blueprint-io/blueprint";
import { entityOfRecord, recordOfEntity } from "../../src/blueprint-io/entity";
import { readBuild, writtenBuild, type StoredBuild } from "../../src/build/build";
import { setBeltAdditions, setEntityAdditions } from "../../src/build/edits/additions";
import { removeBeltLine, setBeltLine } from "../../src/build/edits/belt-line";
import { drawBelt as record_draw_belt } from "../../src/build/edits/draw-belt";
import { copyEntities, moveEntities, placeEntities, removeEntities, turnEntities } from "../../src/build/edits/entities";
import { withWholeSection } from "../../src/build/edits/head";
import { inserterEndsIn } from "../../src/build/edits/inserter-ends";
import { setModules } from "../../src/build/edits/modules";
import { editInOneStep } from "../../src/build/edits/one-step";
import type { LayoutEdit as RecordEdit } from "../../src/build/edits/records";
import type { EditedOf, EditOf } from "../../src/build/edits/types";
import { setValues } from "../../src/build/edits/values";
import { readRecord } from "../../src/build/read-record";
import { recordKindOf, type EntityRecord } from "../../src/entities/record/all";
import { kindOf } from "../../src/entities/record/kinds";
import * as draft_additions from "../../src/layout-build/edits/additions";
import * as draft_lines from "../../src/layout-build/edits/belt-line";
import { drawBelt } from "../../src/layout-build/edits/draw-belt";
import * as draft_entities from "../../src/layout-build/edits/entities";
import * as draft_modules from "../../src/layout-build/edits/modules";
import * as draft_section from "../../src/layout-build/edits/of-read";
import * as draft_step from "../../src/layout-build/edits/one-step";
import * as draft_values from "../../src/layout-build/edits/values";
import * as draft_ends from "../../src/layout-build/inserter-ends";
import type { LayoutBuildRead } from "../../src/layout-build/read";
import { CIRCUIT_KINDS, type LayoutBuild } from "../../src/layout-build/schema";
import { statementsOf, withStatements } from "../../src/stored-build/statements";
import { typesIn } from "../../src/stored-build/read";
import { DATA, readStored } from "./layout-builds";
import { readJson } from "./stored-builds";

type Json = Record<string, unknown>;
/** An edit and its outcome in the terms of the cases */
export type LayoutEdit = EditOf<LayoutBuild>;
export type Edited = EditedOf<LayoutBuild>;

const typeOf = typesIn(DATA);
const orNone = <Table extends object>(table: Table): Table | undefined => Object.values(table).some(one => one !== undefined) ? table : undefined;
const withoutUndefined = <Value>(value: Value): Value => JSON.parse(JSON.stringify(value)) as Value;
const renamed = (fields: object, from: string, to: string): Json => Object.fromEntries(Object.entries(fields).map(([key, value]) => [key === from ? to : key, value]));

/** A flag of a circuit as a record has it before the user answers, for a kind that has it */
function circuitSetOf(kind: EntityRecord["kind"], flags: readonly string[]): Json | undefined {
    const flagged = flags.map((flag): [string, unknown] => [flag, flag === "recipe" || flag === "filters" ? null : true]);
    return orNone(Object.fromEntries(flagged.filter(([flag, value]) =>
        readRecord(recordKindOf(kind), { kind, prototype: "any", entity_number: 1, position: { x: 0, y: 0 }, circuit_set: { [flag]: value } }).kind === "record")));
}

/** The build of records of this blueprint, as a paste of it gives them, with all that is stated beside it. A lane keeps also the marks of a step that is not at its end. */
export function recordsOf({ format: _format, blueprint, additions, numbers, circuit_set, advanced, ...stated }: LayoutBuild): StoredBuild {
    const read = readBlueprint(blueprint);
    if (read.kind === "refused") throw new Error(read.reason);
    const entities = read.entities.map(({ raw }) => {
        const { name } = raw as { name: string }, outcome = recordOfEntity(recordKindOf(kindOf(name, typeOf(name))), raw, { wired: false });
        if (outcome.kind === "refused") throw new Error(outcome.reason);
        const { entity_number, kind } = outcome.record, set = circuitSetOf(kind, circuit_set?.[entity_number] ?? []);
        const record = withStatements({ ...outcome.record, ...(set && { circuit_set: set }) } as EntityRecord, { additions: { entities: additions?.entities }, numbers });
        const { flow_direction, lane_1, lane_2 } = additions?.belts?.[entity_number] ?? {};
        const lanes = orNone({ ...(lane_1 && { 1: renamed(lane_1, "export_rate", "secondary_setpoint") }), ...(lane_2 && { 2: renamed(lane_2, "export_rate", "secondary_setpoint") }) });
        return { ...record, ...(flow_direction !== undefined && { flow_direction }), ...(lanes && { lanes }) } as EntityRecord;
    });
    return withoutUndefined({ head: { ...stated, ...read.head, advanced: advanced && renamed(advanced, "terminal_swing_count", "setpoint_swing_count") }, entities }) as StoredBuild;
}

/** A build of records in the terms of the cases */
export function inCaseTerms({ head, entities }: StoredBuild): LayoutBuild {
    const { name, setpoint, research, section, advanced, ...of_blueprint } = head;
    const belts = entities.flatMap(record => {
        const { entity_number, flow_direction, lanes } = record as EntityRecord & { flow_direction?: number; lanes?: Record<1 | 2, Json | undefined> };
        const addition = orNone({ flow_direction, lane_1: lanes?.[1] && renamed(lanes[1], "secondary_setpoint", "export_rate"), lane_2: lanes?.[2] && renamed(lanes[2], "secondary_setpoint", "export_rate") });
        return addition === undefined ? [] : [[entity_number, addition]];
    });
    const { additions, numbers } = statementsOf(entities);
    const circuit_set = Object.fromEntries(entities.flatMap(record => {
        const set = "circuit_set" in record ? record.circuit_set ?? {} : {}, kinds = CIRCUIT_KINDS.filter(kind => kind in set);
        return kinds.length === 0 ? [] : [[record.entity_number, kinds]];
    }));
    return withoutUndefined({
        format: 3, name, setpoint, research, section, advanced: advanced && renamed(advanced, "setpoint_swing_count", "terminal_swing_count"),
        blueprint: writtenBlueprint(of_blueprint, entities.map(record => entityOfRecord(recordKindOf(record.kind), record))),
        additions: orNone({ entities: orNone(additions?.entities ?? {}), belts: orNone(Object.fromEntries(belts)) }), numbers: orNone(numbers ?? {}), circuit_set: orNone(circuit_set),
    }) as LayoutBuild;
}

const isMarked = ({ additions }: LayoutBuild): boolean => {
    const stated = Object.values(additions?.belts ?? {}).flatMap(({ lane_1, lane_2 }) => Object.keys({ ...lane_1, ...lane_2 }));
    return stated.some(field => !["item", "supply_rate", "lane_end", "sharing", "stack_size", "export_rate"].includes(field));
};

/** The build opens again as it is, and is what a paste of its own blueprint gives with the same statements */
export function expectSound(build: StoredBuild): void {
    const json: unknown = JSON.parse(JSON.stringify(writtenBuild(build)));
    expect(readBuild(json, typeOf)).toStrictEqual({ kind: "build", build });
    expect(recordsOf(inCaseTerms(build))).toStrictEqual(build);
}

const RECORD_EDITS = new WeakMap<LayoutEdit, RecordEdit>();

/** The edit of records as an edit in the terms of the cases. It changes nothing in the build that it gets. */
function inTerms(edit: RecordEdit): LayoutEdit {
    const converted: LayoutEdit = (build, data, placed) => {
        const given = recordsOf(build), before = structuredClone(given);
        const outcome = edit(given, data, placed);
        expect(given).toStrictEqual(before);
        if (outcome.kind === "refused") return outcome;
        const edited = inCaseTerms(outcome.build);
        if (!isMarked(edited)) expectSound(outcome.build);
        return { ...outcome, build: edited };
    };
    RECORD_EDITS.set(converted, edit);
    return converted;
}

/** The same edit on records, also for one that a case makes of others */
const onRecords = (edit: LayoutEdit): RecordEdit => RECORD_EDITS.get(edit) ?? ((build, data, placed) => {
    const outcome = edit(inCaseTerms(build), data, placed);
    return outcome.kind === "refused" ? outcome : { ...outcome, build: recordsOf(outcome.build) };
});

const DRAFT_EDITS = {
    setValues: draft_values.setValues, setModules: draft_modules.setModules, setEntityAdditions: draft_additions.setEntityAdditions,
    setBeltAdditions: draft_additions.setBeltAdditions, setBeltLine: draft_lines.setBeltLine, removeBeltLine: draft_lines.removeBeltLine, drawBelt,
    placeEntities: draft_entities.placeEntities, removeEntities: draft_entities.removeEntities, moveEntities: draft_entities.moveEntities,
    turnEntities: draft_entities.turnEntities, copyEntities: draft_entities.copyEntities,
    editInOneStep: draft_step.editInOneStep, withWholeSection: draft_section.withWholeSection, inserterEndsIn: draft_ends.inserterEndsIn,
};

export interface EditedFormat {
    format: string;
    edits: typeof DRAFT_EDITS;
    /** The build read from the text that it is stored as */
    read: (build: LayoutBuild) => LayoutBuildRead;
}

const RECORDS: EditedFormat = {
    format: "records",
    edits: {
        setValues: (...given) => inTerms(setValues(...given)),
        setModules: (...given) => inTerms(setModules(...given)),
        setEntityAdditions: (...given) => inTerms(setEntityAdditions(...given)),
        setBeltAdditions: (...given) => inTerms(setBeltAdditions(...given)),
        setBeltLine: (...given) => inTerms(setBeltLine(...given)),
        removeBeltLine: piece => inTerms(removeBeltLine(piece)),
        drawBelt: (...given) => inTerms(record_draw_belt(...given)),
        placeEntities: entities => inTerms(placeEntities(entities)),
        removeEntities: numbers => inTerms(removeEntities(numbers)),
        moveEntities: (...given) => inTerms(moveEntities(...given)),
        turnEntities: (...given) => inTerms(turnEntities(...given)),
        copyEntities: (...given) => inTerms(copyEntities(...given)),
        editInOneStep: edits => inTerms(editInOneStep(edits.map(onRecords))),
        withWholeSection: (build, units) => inCaseTerms(withWholeSection(recordsOf(build), units)),
        inserterEndsIn: (build, ...given) => inserterEndsIn(recordsOf(build), ...given),
    },
    read: build => readJson(JSON.parse(JSON.stringify(writtenBuild(recordsOf(build))))),
};

export const FORMATS: readonly EditedFormat[] = [{ format: "a blueprint with additions", edits: DRAFT_EDITS, read: readStored }, RECORDS];
