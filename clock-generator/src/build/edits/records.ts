/** The records of a build as the edits take them, and what they state for the belts */
import type { EntityRecord } from "../../entities/record/all";
import { isRecord } from "../../entities/record/refusal";
import type { StoredBuild } from "../build";
import { sameValue, type Statement } from "./belt-statements";
import { SECONDARY_SETPOINT } from "./places";
import { refused } from "./refusals";
import { withFields, type StandingEntity } from "./standing";
import type { EditedOf, EditOf, EditRefusal } from "./types";

export type Edited = EditedOf<StoredBuild>;
export type EditOutcome = Edited | EditRefusal;
export type LayoutEdit = EditOf<StoredBuild>;

export const unchanged = (build: StoredBuild): Edited => ({ kind: "edited", build, placed: [], belt_notices: [] });

export const recordsByNumber = ({ entities }: StoredBuild): Map<number, EntityRecord> => new Map(entities.map(record => [record.entity_number, record]));

/** The numbers for this many new entities, after the highest one of the build. A number beyond the safe integers does not open again. */
export function newNumbers({ entities }: StoredBuild, count: number): number[] | EditRefusal {
    const highest = entities.reduce((most, { entity_number }) => Math.max(most, entity_number), 0);
    return Number.isSafeInteger(highest + count) ? Array.from({ length: count }, (_, index) => highest + 1 + index) : refused("no-number-left", []);
}

export const isEmpty = (value: object): boolean => Object.keys(value).length === 0;

/** The entity as the grid and the belts take it */
export const standingOf = (record: EntityRecord): StandingEntity => ({ ...record, name: record.prototype });

/**
 * The record with these settings of its blueprint, `undefined` for none. What the blueprint had for them in `blueprint_rest`,
 * a value that the game does not write, goes too: it would come back when the blueprint is written.
 */
export function withSettings<Entity extends EntityRecord>(record: Entity, settings: Readonly<Record<string, unknown>>): Entity {
    const rest = Object.entries(record.blueprint_rest ?? {}).filter(([key]) => !Object.hasOwn(settings, key));
    return withFields(record, { ...settings, blueprint_rest: rest.length === 0 ? undefined : Object.fromEntries(rest) });
}

/** The first error is that of the first record; the others stay as they are */
export function withRecords(build: StoredBuild, numbers: Iterable<number>, change: (record: EntityRecord) => EntityRecord | EditRefusal): StoredBuild | EditRefusal {
    const changed = new Map<number, EntityRecord>();
    const present = recordsByNumber(build);
    for (const number of new Set(numbers)) {
        const outcome = change(present.get(number)!);
        if (outcome.kind === "refused") return outcome;
        changed.set(number, outcome);
    }
    return { ...build, entities: build.entities.map(record => changed.get(record.entity_number) ?? record) };
}

type Lanes = Readonly<Partial<Record<1 | 2, Readonly<Record<string, unknown>>>>>;

function statementsOfRecord(record: EntityRecord): Statement[] {
    const { entity_number: at, flow_direction, lanes = {} } = record as EntityRecord & { flow_direction?: number; lanes?: Lanes };
    return [
        ...(flow_direction === undefined ? [] : [{ at, lane: 0 as const, field: "flow_direction", value: flow_direction }]),
        ...([1, 2] as const).flatMap(lane => Object.entries(lanes[lane] ?? {})
            .map(([field, value]) => ({ at, lane, field: field === SECONDARY_SETPOINT.record ? SECONDARY_SETPOINT.stated : field, value }))),
    ];
}

export const statementsIn = (records: readonly EntityRecord[]): Statement[] => records.flatMap(statementsOfRecord);

const isSame = (one: readonly Statement[], other: readonly Statement[]): boolean => one.length === other.length
    && one.every(({ lane, field, value }) => other.some(same => same.lane === lane && same.field === field && sameValue(same.value, value)));

/** The records with these statements for the belts and no others. A record that states the same as before is the same object. */
export function withStatements(records: readonly EntityRecord[], statements: readonly Statement[]): EntityRecord[] {
    const by_piece = new Map<number, Statement[]>();
    for (const statement of statements) by_piece.set(statement.at, [...by_piece.get(statement.at) ?? [], statement]);
    return records.map(record => {
        const stated = by_piece.get(record.entity_number) ?? [];
        if (isSame(statementsOfRecord(record), stated)) return record;
        const onLane = (lane: 1 | 2) => stated.filter(one => one.lane === lane).map(({ field, value }) => [field === SECONDARY_SETPOINT.stated ? SECONDARY_SETPOINT.record : field, value]);
        const lanes = Object.fromEntries(([1, 2] as const).map(lane => [lane, onLane(lane)] as const).filter(([, fields]) => fields.length > 0).map(([lane, fields]) => [lane, Object.fromEntries(fields)]));
        return withFields(record, { flow_direction: stated.find(({ lane }) => lane === 0)?.value, lanes: isEmpty(lanes) ? undefined : lanes });
    });
}

/** The numbers of the belts, by the pieces that have one */
export const beltNumbersOf = (records: readonly EntityRecord[]): Record<number, number> => Object.fromEntries(records.flatMap(({ kind, entity_number, number }) =>
    number !== undefined && (kind === "belt" || kind === "underground-belt" || kind === "splitter" || kind === "loader") ? [[entity_number, number]] : []));

/** The value where it is an object, for the fields that not every kind has */
export const fieldOf = (record: EntityRecord, key: string): Readonly<Record<string, unknown>> | undefined => {
    const value = (record as unknown as Readonly<Record<string, unknown>>)[key];
    return isRecord(value) ? value : undefined;
};
