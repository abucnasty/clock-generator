/** What is stated for the belts, one field at a time: each on one piece, for a lane or for the belt */
import { isItemRef, sameItem } from "../../data/item-ref";
import { isRecord } from "../../entities/record/refusal";
import type { BeltNotice, EndField } from "./types";

/** `lane` is 0 for a field of the whole belt */
export interface Statement { at: number; lane: 0 | 1 | 2; field: string; value: unknown }

export const LANE_KEYS = { 1: "lane_1", 2: "lane_2" } as const;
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

/** The statements of the belts with this change stated on `piece` (or kept on its single existing holder when `keep_holder` is true), or removed from the whole line */
export function appliedBeltStatements(
    statements: readonly Statement[],
    line: ReadonlySet<number>,
    piece: number,
    patch: object,
    options?: { keep_holder?: boolean },
): Statement[] {
    const fields = fieldsOf(patch);
    const lanes = removedLanes(patch);
    const targetFor = (lane: 0 | 1 | 2, field: string): number => {
        if (!options?.keep_holder) return piece;
        const matching = statements.filter(one => line.has(one.at) && one.lane === lane && one.field === field);
        if (matching.length === 0) return piece;
        const distinct = matching.filter((one, idx) => matching.findIndex(prev => sameValue(prev.value, one.value)) === idx);
        if (distinct.length !== 1) return piece;
        return matching.some(one => one.at === piece) ? piece : matching[0].at;
    };
    const others = statements.filter(({ at, lane, field }) =>
        !line.has(at) || !(lanes.includes(lane) || fields.some(one => one.lane === lane && one.field === field)));
    const stated = fields.filter(({ value }) => value !== undefined).map(field => ({ at: targetFor(field.lane, field.field), ...field }));
    return [...others, ...stated];
}

export function sameValue(a: unknown, b: unknown): boolean {
    if (isItemRef(a) || isItemRef(b)) return isItemRef(a) && isItemRef(b) && sameItem(a, b);
    return a === b;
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

const END_FIELDS: readonly EndField[] = ["supply_rate", "export_rate", "lane_end"];

/**
 * A mark is a field beside the others that only the edits of one step see, so each of them carries it by the same rules: to another
 * tile, to the other lane, to each part and to a copy. `origin` tells which statement of the build at the start a value comes from.
 */
type MarkKind = BeltNotice["kind"] | "origin";
const markOf = (kind: MarkKind, field: EndField) => `${kind} ${field}`;
const MARKS = new Map(END_FIELDS.flatMap(field => (["repeated", "calculated", "origin"] as const).map(kind => [markOf(kind, field), { kind, field }] as const)));

export const hasMarks = (statements: readonly Statement[]): boolean => statements.some(({ field }) => MARKS.has(field));

/**
 * The statements after an edit with the marks of its notices, and an origin for each statement about an end that has none yet. Of
 * a repeated value the mark has the value. `edit` keeps the origins of two edits apart.
 */
export function withMarks(statements: readonly Statement[], notices: readonly BeltNotice[], edit: number): Statement[] {
    const isAt = (one: Statement, at: number, lane: number, field: string) => one.at === at && one.lane === lane && one.field === field;
    const marks = notices.map(({ kind, entity_number: at, lane, field }): Statement =>
        ({ at, lane, field: markOf(kind, field), value: kind === "calculated" ? true : statements.find(one => isAt(one, at, lane, field))?.value }));
    // a repeated value without an origin comes from a step inside this one, which has compared the two already
    const origins = statements.flatMap(({ at, lane, field }): Statement[] => {
        if (!isEndField(field) || [...statements, ...marks].some(one => isAt(one, at, lane, markOf("origin", field)) || isAt(one, at, lane, markOf("repeated", field)))) return [];
        return [{ at, lane, field: markOf("origin", field), value: `${edit}:${at}:${lane}` }];
    });
    return [...statements, ...marks, ...origins];
}

/** The statements without the marks, and the notices that the marks stand for and that are true at the end of the step */
export function withoutMarks(all: readonly Statement[], lineOf: (piece: number) => number): { statements: Statement[]; notices: BeltNotice[] } {
    const statements = all.filter(({ field }) => !MARKS.has(field));
    const notices = all.flatMap((mark): BeltNotice[] => {
        const known = MARKS.get(mark.field);
        if (known === undefined || known.kind === "origin" || mark.lane === 0) return [];
        const { kind, field } = known;
        const line = lineOf(mark.at);
        const on = (name: string, one: Statement) => one.field === name && one.lane === mark.lane && lineOf(one.at) === line;
        if (kind === "repeated") {
            // a belt that is whole again states the value beside the one that was repeated
            const same = (name: string) => all.filter(one => on(name, one) && one.value === mark.value).length;
            if (same(field) !== same(mark.field)) return [];
            // and where the first belt is gone, the value is said once
            const origins = new Set(all.filter(one => on(markOf("origin", field), one)).map(({ value }) => value));
            if (origins.size > 0 && !all.some(one => one.field === markOf("origin", field) && origins.has(one.value) && lineOf(one.at) !== line)) return [];
        }
        return [{ kind, field, entity_number: mark.at, lane: mark.lane }];
    });
    return { statements, notices: trueNotices(notices, statements, lineOf) };
}

/** What was said about one end of its belt: another part of the belt, or a copy, that states it too is worth a word */
export const isEndField = (field: string): field is EndField => (END_FIELDS as readonly string[]).includes(field);
