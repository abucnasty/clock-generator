/**
 * The additions of the belts one field at a time: each is stated on one piece, for a lane or for the belt. The fields are read
 * from the tables, so a new field of an addition needs no change here.
 */
import type { BeltAddition, LayoutBuild } from "../schema";
import { fieldsOf, LANE_KEYS, type Statement } from "../../build/edits/belt-statements";

export type BeltTable = NonNullable<NonNullable<LayoutBuild["additions"]>["belts"]>;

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
