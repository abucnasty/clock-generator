/**
 * The edits of a saved build, in the terms that the cases are written in: a blueprint with what is stated beside it. The case
 * becomes records, the edit works on these, and the outcome comes back in the same terms.
 */
import { expect } from "vitest";
import { readBuild, type StoredBuild } from "../../src/build/build";
import { setBeltAdditions, setEntityAdditions } from "../../src/build/edits/additions";
import { removeBeltLine, setBeltLine } from "../../src/build/edits/belt-line";
import { drawBelt } from "../../src/build/edits/draw-belt";
import { copyEntities, moveEntities, placeEntities, removeEntities, turnEntities } from "../../src/build/edits/entities";
import { beaconReachIn } from "../../src/build/edits/beacon-reach";
import { withWholeSection } from "../../src/build/edits/head";
import { inserterEndsIn } from "../../src/build/edits/inserter-ends";
import { removeItemRequest, setModules, setModuleSlots } from "../../src/build/edits/modules";
import { editInOneStep } from "../../src/build/edits/one-step";
import type { LayoutEdit as RecordEdit } from "../../src/build/edits/records";
import type { EditedOf, EditOf } from "../../src/build/edits/types";
import { setValues } from "../../src/build/edits/values";
import { typesIn } from "../../src/stored-build/read";
import { DATA, inCaseTerms, recordsOf, type CaseBuild } from "./layout-builds";

/** An edit and its outcome in the terms of the cases */
export type LayoutEdit = EditOf<CaseBuild>;
export type Edited = EditedOf<CaseBuild>;

const isMarked = ({ additions }: CaseBuild): boolean => {
    const stated = Object.values(additions?.belts ?? {}).flatMap(({ lane_1, lane_2 }) => Object.keys({ ...lane_1, ...lane_2 }));
    return stated.some(field => !["item", "supply_rate", "lane_end", "sharing", "stack_size", "export_rate"].includes(field));
};

/** The build opens again as it is, and is what a paste of its own blueprint gives with the same statements */
export function expectSound(build: StoredBuild): void {
    const json: unknown = JSON.parse(JSON.stringify(build));
    expect(readBuild(json, typesIn(DATA))).toStrictEqual({ kind: "build", build });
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

const inCases = <Given extends unknown[]>(make: (...given: Given) => RecordEdit) => (...given: Given): LayoutEdit => inTerms(make(...given));

/** The edits as the cases call them */
export const EDITS = {
    setValues: inCases(setValues), setModules: inCases(setModules), setModuleSlots: inCases(setModuleSlots), removeItemRequest: inCases(removeItemRequest),
    setEntityAdditions: inCases(setEntityAdditions), setBeltAdditions: inCases(setBeltAdditions),
    setBeltLine: inCases(setBeltLine), removeBeltLine: inCases(removeBeltLine), drawBelt: inCases(drawBelt), placeEntities: inCases(placeEntities),
    removeEntities: inCases(removeEntities), moveEntities: inCases(moveEntities), turnEntities: inCases(turnEntities), copyEntities: inCases(copyEntities),
    editInOneStep: (edits: readonly LayoutEdit[]): LayoutEdit => inTerms(editInOneStep(edits.map(onRecords))),
    withWholeSection: (build: CaseBuild, units: Parameters<typeof withWholeSection>[1]): CaseBuild => inCaseTerms(withWholeSection(recordsOf(build), units)),
    inserterEndsIn: (build: CaseBuild, ...given: Parameters<typeof inserterEndsIn> extends [unknown, ...infer Rest] ? Rest : never) => inserterEndsIn(recordsOf(build), ...given),
    beaconReachIn: (build: CaseBuild, ...given: Parameters<typeof beaconReachIn> extends [unknown, ...infer Rest] ? Rest : never) => beaconReachIn(recordsOf(build), ...given),
};
