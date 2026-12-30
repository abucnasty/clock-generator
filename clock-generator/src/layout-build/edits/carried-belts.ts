/**
 * What was stated for the belts, carried over an edit: a belt can be cut, joined, moved in part or copied, and nothing that the
 * user stated gets lost. The rules are in docs/maintainer/layout-build-format.md.
 */
import { beltLinesOf } from "../../import/belt-lines";
import type { BuildWorld } from "../../import/world";
import { sameValue } from "../belt-additions";
import type { LayoutBuild } from "../schema";
import { isEndField, statementsOf, tableOf, type BeltTable, type Statement } from "./belt-statements";
import type { BeltNotice, EndField } from "./types";

export interface BeltChange {
    before: BuildWorld;
    after: BuildWorld;
    /** The entity that each copy is of */
    original_of: ReadonlyMap<number, number>;
    /** A statement as it is on a piece that was moved, turned or copied: a direction turns with its belt */
    turned?: (statement: Statement) => Statement;
}

/** Whether the edit moved the piece, or turned it by its `direction` or `type` */
function isTouched(number: number, { before, after }: BeltChange): boolean {
    const [from, to] = [before.entity(number), after.entity(number)];
    return from !== undefined && to !== undefined && (from.position.x !== to.position.x || from.position.y !== to.position.y || from.direction !== to.direction
        || before.piece(number)?.end !== after.piece(number)?.end);
}

/** The piece of these that is nearest to another, by where they were before the edit; the lower entity number of two at one distance */
function nearestOf(pieces: readonly number[], to: number, world: BuildWorld): number {
    const { x, y } = world.entity(to)!.position;
    const distance = (piece: number) => {
        const at = world.entity(piece)!.position;
        return (at.x - x) ** 2 + (at.y - y) ** 2;
    };
    return pieces.reduce((best, piece) => {
        const difference = distance(piece) - distance(best);
        return difference < 0 || (difference === 0 && piece < best) ? piece : best;
    });
}

function groupedBy<Value, Key>(values: Iterable<Value>, keyOf: (value: Value) => Key): Map<Key, Value[]> {
    const groups = new Map<Key, Value[]>();
    for (const value of values) {
        const group = groups.get(keyOf(value));
        if (group) group.push(value);
        else groups.set(keyOf(value), [value]);
    }
    return groups;
}

/** The one piece that feeds no other piece of its belt; undefined where there is none, as in a loop, or more than one */
function endOf(line: readonly number[], world: BuildWorld): number | undefined {
    const ends = line.filter(number => !world.lineAfter(world.piece(number)!).some(next => line.includes(next.entity_number)));
    return ends.length === 1 ? ends[0] : undefined;
}

class Carrier {
    readonly statements: Statement[] = [];
    readonly notices: BeltNotice[] = [];
    private readonly line_of = new Map<number, number>();

    constructor(private readonly change: BeltChange) {
        for (const [first, line] of beltLinesOf(change.after)) for (const piece of line) this.line_of.set(piece, first);
    }

    lineOf(piece: number): number {
        return this.line_of.get(piece) ?? piece;
    }

    /** States a field on a piece, and gives it as it is there */
    put(at: number, statement: Statement): Statement {
        const { original_of, turned } = this.change;
        const placed = { ...(turned !== undefined && (original_of.has(at) || isTouched(at, this.change)) ? turned(statement) : statement), at };
        this.statements.push(placed);
        return placed;
    }

    repeat(at: number, statement: Statement): void {
        const { field, lane } = this.put(at, statement);
        if (isEndField(field) && lane !== 0) this.notices.push({ kind: "repeated", entity_number: at, lane, field });
    }

    leaveOut(at: number, { lane, field }: Statement): void {
        this.notices.push({ kind: "calculated", entity_number: at, lane: lane as 1 | 2, field: field as EndField });
    }

    /** Whether the belt that a piece is part of now states a field of a lane, or has its notice */
    isSaid(piece: number, { lane, field }: Statement): boolean {
        const isThis = (at: number, one: { lane: number; field: string }) => one.lane === lane && one.field === field && this.lineOf(at) === this.lineOf(piece);
        return this.statements.some(one => isThis(one.at, one)) || this.notices.some(one => isThis(one.entity_number, one));
    }

    /**
     * One field of a belt on the pieces that keep it, by the parts that they are now. Each part states the field; the end of a
     * lane is for the part that has the end of the old belt, since the import calculates the others.
     */
    keep(parts: readonly number[][], stated: readonly Statement[], end: number | undefined): void {
        const { before } = this.change;
        const pieces = parts.flat();
        const partOf = (piece: number) => parts.find(part => part.includes(piece));
        const is_end = stated[0].field === "lane_end";
        const nearest = (part: readonly number[], to: number) => nearestOf(part, to, before);
        const given = groupedBy(stated, ({ at }) => (is_end && end !== undefined ? partOf(end) : undefined) ?? partOf(at) ?? partOf(nearest(pieces, at))!);
        for (const part of parts) {
            const [own, others] = [true, false].map(is_own => (given.get(part) ?? []).filter(({ at }) => part.includes(at) === is_own));
            for (const statement of own) this.put(statement.at, statement);
            const here = [...own];
            for (const statement of others) {
                // the belt says it already, or no piece is left to say something else on
                const free = part.filter(piece => !here.some(({ at }) => at === piece));
                if (free.length === 0 || here.some(({ value }) => sameValue(value, statement.value))) continue;
                const at = nearest(free, statement.at);
                this.put(at, statement);
                here.push({ ...statement, at });
            }
            if (here.length > 0) continue;
            const { statement, at } = this.nearestStatement(part, stated);
            if (is_end) this.leaveOut(at, statement);
            else this.repeat(at, statement);
        }
    }

    /**
     * One field of a belt on pieces that were moved away or copied: they take it along where their belt now states none. The end of
     * a lane goes only with a copy of the last piece, since that copy ends as the belt does.
     */
    takeAlong(part: readonly number[], stated: readonly Statement[], end: number | undefined): void {
        const originalOf = (piece: number) => this.change.original_of.get(piece) ?? piece;
        if (this.isSaid(part[0], stated[0])) return;
        const originals = new Map(part.map(piece => [originalOf(piece), piece]));
        const { statement, at } = this.nearestStatement([...originals.keys()], stated);
        const has_end = end !== undefined && part.some(piece => this.change.original_of.get(piece) === end);
        if (statement.field === "lane_end" && !has_end) return this.leaveOut(originals.get(at)!, statement);
        const own = stated.filter(one => originals.has(one.at));
        for (const one of own.length > 0 ? own : [{ ...statement, at }]) this.repeat(originals.get(one.at)!, one);
    }

    /** The statement that is nearest to a part, and the piece of the part that is nearest to it */
    private nearestStatement(part: readonly number[], stated: readonly Statement[]): { statement: Statement; at: number } {
        const { before } = this.change;
        const distances = stated.map(statement => {
            const at = nearestOf(part, statement.at, before);
            const [from, to] = [before.entity(statement.at)!.position, before.entity(at)!.position];
            return { statement, at, distance: (from.x - to.x) ** 2 + (from.y - to.y) ** 2 };
        });
        return distances.reduce((best, one) => one.distance < best.distance || (one.distance === best.distance && one.statement.at < best.statement.at) ? one : best);
    }
}

/** The belt additions after an edit, and what it has to tell about the ends of the belts */
export function carriedBelts(belts: BeltTable | undefined, change: BeltChange): { belts: BeltTable | undefined; belt_notices: BeltNotice[] } {
    if (belts === undefined || Object.keys(belts).length === 0) return { belts, belt_notices: [] };
    const { before, after, original_of } = change;
    const carrier = new Carrier(change);
    const by_piece = groupedBy(statementsOf(belts), ({ at }) => at);
    const copies_of = groupedBy(original_of, ([, original]) => original);
    const partsOf = (pieces: readonly number[]) => [...groupedBy(pieces, piece => carrier.lineOf(piece)).values()];
    const along: { parts: number[][]; fields: Statement[][]; end: number | undefined }[] = [];
    for (const line of beltLinesOf(before).values()) {
        const stated = line.flatMap(piece => by_piece.get(piece) ?? []);
        for (const piece of line) by_piece.delete(piece);
        if (stated.length === 0) continue;
        const fields = [...groupedBy(stated, ({ lane, field }) => `${lane}:${field}`).values()];
        const [moved, still] = [true, false].map(touched => line.filter(piece => after.entity(piece) !== undefined && isTouched(piece, change) === touched));
        // a belt that is moved as a whole keeps what is stated, wherever it lands
        const kept = partsOf(still.length > 0 ? still : moved);
        const end = endOf(line, before);
        if (kept.length > 0) for (const field of fields) carrier.keep(kept, field, end);
        along.push({ fields, end, parts: [...(still.length > 0 ? partsOf(moved) : []), ...partsOf(line.flatMap(piece => (copies_of.get(piece) ?? []).map(([copy]) => copy)))] });
    }
    // an addition on what is no piece of a belt: the reader names it as unused
    for (const [piece, statements] of by_piece) for (const statement of statements) {
        for (const at of [...(after.entity(piece) === undefined ? [] : [piece]), ...(copies_of.get(piece) ?? []).map(([copy]) => copy)]) carrier.put(at, statement);
    }
    for (const { parts, fields, end } of along) for (const part of parts) for (const field of fields) carrier.takeAlong(part, field, end);
    return { belts: tableOf(carrier.statements), belt_notices: carrier.notices };
}

/** The stored numbers of the belts without those of pieces that left a belt: the number stays with the pieces that stay */
export function keptBeltNumbers(numbers: NonNullable<LayoutBuild["numbers"]>["belts"], change: BeltChange): (piece: number) => boolean {
    if (numbers === undefined) return () => true;
    const left = new Set<number>();
    for (const line of beltLinesOf(change.before).values()) {
        const [moved, still] = [true, false].map(touched => line.filter(piece => change.after.entity(piece) !== undefined && isTouched(piece, change) === touched));
        const staying = new Set(still.map(piece => numbers[piece]));
        for (const piece of moved) if (staying.has(numbers[piece])) left.add(piece);
    }
    return piece => !left.has(piece);
}
