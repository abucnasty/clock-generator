/**
 * The additions of the belts one field at a time: each is stated on one piece, for a lane or for the belt. The fields are read
 * from the tables, so a new field of an addition needs no change here.
 */
import type { BeltAddition, LayoutBuild } from "../schema";
import type { Statement } from "../../build/edits/belt-statements";
import { isRecord } from "./blueprint";

export type BeltTable = NonNullable<NonNullable<LayoutBuild["additions"]>["belts"]>;

const LANE_KEYS = { 1: "lane_1", 2: "lane_2" } as const;
const laneOf = (key: string): 0 | 1 | 2 => key === LANE_KEYS[1] ? 1 : key === LANE_KEYS[2] ? 2 : 0;

/** Each field of an addition or of a change of one. A lane that is `undefined` gives none. */
export function fieldsOf(addition: object): Omit<Statement, "at">[] {
    return Object.entries(addition).flatMap(([key, value]): Omit<Statement, "at">[] => {
        const lane = laneOf(key);
        if (lane === 0) return [{ lane, field: key, value }];
        return isRecord(value) ? Object.entries(value).map(([field, one]) => ({ lane, field, value: one })) : [];
    });
}

/** The lanes that a change removes as a whole */
export const removedLanes = (patch: object): (0 | 1 | 2)[] => Object.entries(patch).filter(([key, value]) => laneOf(key) !== 0 && value === undefined).map(([key]) => laneOf(key));

export function statementsOf(belts: BeltTable | undefined): Statement[] {
    return Object.entries(belts ?? {}).flatMap(([at, addition]) => fieldsOf(addition).filter(({ value }) => value !== undefined).map(field => ({ at: Number(at), ...field })));
}

/** The table of these statements, undefined for none */
export function tableOf(statements: readonly Statement[]): BeltTable | undefined {
    const table: Record<number, Record<string, unknown>> = {};
    for (const { at, lane, field, value } of statements) {
        const addition = table[at] ??= {};
        if (lane === 0) addition[field] = value;
        else addition[LANE_KEYS[lane]] = { ...addition[LANE_KEYS[lane]] as object | undefined, [field]: value };
    }
    return statements.length === 0 ? undefined : table as Record<number, BeltAddition>;
}
