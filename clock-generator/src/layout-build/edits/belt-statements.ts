/**
 * The additions of the belts one field at a time: each is stated on one piece, for a lane or for the belt. The fields are read
 * from the tables, so a new field of an addition needs no change here.
 */
import type { BeltAddition, LayoutBuild } from "../schema";
import { isRecord } from "./blueprint";
import type { BeltNotice, EndField } from "./types";

export type BeltTable = NonNullable<NonNullable<LayoutBuild["additions"]>["belts"]>;

/** `lane` is 0 for a field of the whole belt */
export interface Statement { at: number; lane: 0 | 1 | 2; field: string; value: unknown }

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

/**
 * The notices that tell what the belts state now: a repeated value on a piece that states it, and a calculated one where the belt
 * states none. `lineOf` gives the belt of a piece.
 */
export function trueNotices(notices: readonly BeltNotice[], statements: readonly Statement[], lineOf: (piece: number) => number): BeltNotice[] {
    const result = new Map<string, BeltNotice>();
    for (const notice of notices) {
        const { kind, entity_number, lane, field } = notice;
        const here = statements.filter(one => one.lane === lane && one.field === field && lineOf(one.at) === lineOf(entity_number));
        if ((here.length > 0) !== (kind === "repeated")) continue;
        const at = kind === "calculated" || here.some(one => one.at === entity_number) ? entity_number : here[0].at;
        result.set(`${kind}:${kind === "calculated" ? lineOf(at) : at}:${lane}:${field}`, { ...notice, entity_number: at });
    }
    return [...result.values()];
}

const marked = (kind: BeltNotice["kind"], field: string) => `${kind} ${field}`;

/**
 * The statements with a mark beside each one that has a notice. A mark is a field like any other, so the next edit of the same
 * step carries it by the same rules: to another tile, to the other lane, to each part and to a copy.
 */
export function withMarks(statements: readonly Statement[], notices: readonly BeltNotice[]): Statement[] {
    return [...statements, ...notices.map(({ kind, entity_number: at, lane, field }): Statement =>
        ({ at, lane, field: marked(kind, field), value: kind === "calculated" ? true : statements.find(one => one.at === at && one.lane === lane && one.field === field)?.value }))];
}

const END_FIELDS: readonly EndField[] = ["supply_rate", "export_rate", "lane_end"];

/** The statements without the marks, and the notices that the marks stand for */
export function withoutMarks(all: readonly Statement[], lineOf: (piece: number) => number): { statements: Statement[]; notices: BeltNotice[] } {
    const kinds = new Map(END_FIELDS.flatMap(field => (["repeated", "calculated"] as const).map(kind => [marked(kind, field), { kind, field }] as const)));
    const statements = all.filter(({ field }) => !kinds.has(field));
    const notices = all.flatMap((mark): BeltNotice[] => {
        const known = kinds.get(mark.field);
        if (known === undefined || mark.lane === 0) return [];
        if (known.kind === "repeated") {
            // a belt that is whole again states the value beside the one that was repeated
            const same = (field: string) => all.filter(one => one.field === field && one.lane === mark.lane && one.value === mark.value && lineOf(one.at) === lineOf(mark.at)).length;
            if (same(known.field) !== same(mark.field)) return [];
        }
        return [{ ...known, entity_number: mark.at, lane: mark.lane }];
    });
    return { statements, notices };
}

/** What was said about one end of its belt: another part of the belt, or a copy, that states it too is worth a word */
export const isEndField = (field: string): field is EndField => (END_FIELDS as readonly string[]).includes(field);
