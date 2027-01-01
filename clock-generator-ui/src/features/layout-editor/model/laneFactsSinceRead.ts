import type { LaneEnd, LaneSharing } from 'clock-generator/light';
import type { BeltFormData } from '@/utils/configForm/formData';
import type { FormLaneFacts } from '@/utils/laneFacts';
import { laneStatedKeyOf } from './belts';
import type { EntityOf } from './entities';
import type { BeltConflict, BuildFacts, BuildReadState } from './facts';
import { entityRowOf, hasStaleReadType, type FieldState, type ResolvedCalculated } from './resolved';

export interface LaneFieldChange<Value> {
    /** Distinct statements in the build that was read (empty when absent, 1 when agreed, 2+ when in conflict). */
    old_statements: readonly Value[];
    /** Distinct statements in the open build (empty when absent, 1 when agreed, 2+ when in conflict). */
    new_statements: readonly Value[];
    /** Calculated value from `read.stated` when present, else `{ kind: 'none' }`. */
    calculated: ResolvedCalculated<Value>;
    /** Mark the reader gave the old statement (`'used' | 'unused' | 'waiting' | null`). */
    mark: FieldState;
    /** True when another field on this lane overrides this field now (e.g. secondary setpoint over `lane_end`). */
    overridden: boolean;
}

export interface BeltLaneChange {
    /** Belt row id in `lane_facts` and `lane_rows`. */
    belt_id: number;
    /** Config row lane index (`0` or `1`), or `null` when unmapped (splitter, loader). */
    at: 0 | 1 | null;
    lane_end: LaneFieldChange<LaneEnd['kind']>;
    sharing: LaneFieldChange<LaneSharing>;
}

export interface LaneFactsAndRows {
    lane_facts: FormLaneFacts | null;
    lane_rows: ReadonlyMap<number, BeltFormData>;
}

type FieldAdjustment<Value> =
    | { changed: false }
    | { changed: true; value: Value | undefined };

function sameStatementSet<Value>(a: readonly Value[], b: readonly Value[]): boolean {
    return a.length === b.length && a.every(value => b.includes(value));
}

function resolveLaneFieldChange<Value>(
    read_state: BuildReadState,
    mapped: boolean,
    change: LaneFieldChange<Value>,
): FieldAdjustment<Value> {
    // 1. Read is current, or the whole set of statements is the same in both builds: untouched.
    if (read_state === 'current' || sameStatementSet(change.old_statements, change.new_statements)) {
        return { changed: false };
    }

    // 2. Lane is not mapped to a row (splitter, loader), overridden now, old statement marked unused,
    //    or more than one statement still stands on that lane (conflict): untouched.
    if (!mapped || change.overridden || change.mark === 'unused' || change.new_statements.length > 1) {
        return { changed: false };
    }

    // 3. Exactly one statement is set now (new, replaced, chosen again after a clear, or settling a conflict): take it.
    if (change.new_statements.length === 1) {
        return { changed: true, value: change.new_statements[0] };
    }

    // 4. Statement (or conflict) was cleared completely and a calculated value is known (`null` included): take it.
    if (change.calculated.kind === 'calculated') {
        return { changed: true, value: change.calculated.value ?? undefined };
    }

    // 5. Cleared and nothing calculated: untouched.
    return { changed: false };
}

/**
 * Corrects the last read's `lane_facts` and belt `lane_rows` for belt lane statements (`lane_end`, `sharing`)
 * whose statement set differs from the read build while the next read is pending or failed.
 * Returns `current` unchanged (same object reference) when the read is current or nothing changed.
 */
export function laneFactsSinceRead(
    current: LaneFactsAndRows,
    read_state: BuildReadState,
    changes: readonly BeltLaneChange[],
): LaneFactsAndRows {
    if (read_state === 'current' || changes.length === 0) return current;

    const adjustments = new Map<string, {
        belt_id: number;
        at: 0 | 1;
        end: FieldAdjustment<LaneEnd['kind']>;
        sharing: FieldAdjustment<LaneSharing>;
    }>();

    for (const change of changes) {
        const mapped = change.at !== null;
        const end = resolveLaneFieldChange(read_state, mapped, change.lane_end);
        const sharing = resolveLaneFieldChange(read_state, mapped, change.sharing);
        if (!end.changed && !sharing.changed) continue;
        const at = change.at!;
        adjustments.set(`${change.belt_id}.${at}`, { belt_id: change.belt_id, at, end, sharing });
    }

    if (adjustments.size === 0) return current;

    let facts_changed = false;
    let next_facts = current.lane_facts;
    if (current.lane_facts !== null) {
        const next_lanes = current.lane_facts.lanes.map(fact => {
            const adj = adjustments.get(`${fact.belt_id}.${fact.lane - 1}`);
            if (adj === undefined) return fact;
            const next_end = adj.end.changed && fact.role !== undefined ? adj.end.value : fact.end;
            const next_sharing = adj.sharing.changed ? adj.sharing.value : fact.sharing;
            if (next_end === fact.end && next_sharing === fact.sharing) return fact;
            facts_changed = true;
            return { ...fact, end: next_end, sharing: next_sharing };
        });
        if (facts_changed) {
            const of = new Map(next_lanes.map(lane => [`${lane.belt_id}.${lane.lane}`, lane]));
            next_facts = { of: (belt_id, lane) => of.get(`${belt_id}.${lane}`), lanes: next_lanes };
        }
    }

    let rows_changed = false;
    const next_rows = new Map(current.lane_rows);
    for (const [belt_id, row] of current.lane_rows) {
        let row_dirty = false;
        const next_lanes = row.lanes.map((lane, at) => {
            const adj = adjustments.get(`${belt_id}.${at}`);
            if (adj === undefined) return lane;
            let lane_dirty = false;
            const updated = { ...lane };
            if (adj.end.changed) {
                if (adj.end.value === undefined) {
                    if (updated.lane_end !== undefined) {
                        delete updated.lane_end;
                        lane_dirty = true;
                    }
                } else if (updated.lane_end?.kind !== adj.end.value) {
                    updated.lane_end = { kind: adj.end.value };
                    lane_dirty = true;
                }
            }
            if (adj.sharing.changed) {
                if (adj.sharing.value === undefined) {
                    if (updated.sharing !== undefined) {
                        delete updated.sharing;
                        lane_dirty = true;
                    }
                } else if (updated.sharing !== adj.sharing.value) {
                    updated.sharing = adj.sharing.value;
                    lane_dirty = true;
                }
            }
            if (!lane_dirty) return lane;
            row_dirty = true;
            return updated;
        }) as BeltFormData['lanes'];
        if (row_dirty) {
            rows_changed = true;
            next_rows.set(belt_id, { ...row, lanes: next_lanes });
        }
    }

    if (!facts_changed && !rows_changed) return current;
    return {
        lane_facts: facts_changed ? next_facts : current.lane_facts,
        lane_rows: rows_changed ? next_rows : current.lane_rows,
    };
}

type ChangeFacts = Pick<BuildFacts, 'questions' | 'stated_map' | 'belt_line_of' | 'whole_row_index' | 'held_back_rows' | 'held_back_belts' | 'beltOf' | 'read_entity_type_of'>;

/** Builds `BeltLaneChange` descriptors from the last read's statements/conflicts and the open build's `beltOf`. */
export function beltLaneChangesOf(
    belts: readonly EntityOf<'belt'>[],
    facts: ChangeFacts,
    rowOf: (belt: EntityOf<'belt'>) => BeltFormData | null = belt => entityRowOf(belt, facts),
): BeltLaneChange[] {
    const out: BeltLaneChange[] = [];
    for (const belt of belts) {
        if (hasStaleReadType(belt, facts)) continue;
        const row = rowOf(belt);
        if (row === null) continue;
        const stated_belt = facts.beltOf(belt);
        if (stated_belt === null) continue;
        const line = facts.belt_line_of.get(belt.entity_number) ?? stated_belt.line;
        for (const stated_lane of stated_belt.lanes) {
            const has_secondary = stated_lane.stated.secondary_setpoint?.length === 1;
            const fieldChange = <Value>(field: 'lane_end' | 'sharing', overridden: boolean): LaneFieldChange<Value> => {
                const entry = facts.stated_map.get(laneStatedKeyOf(line, belt.entity_number, stated_lane.lane, field));
                const conflict = facts.questions.find((question): question is BeltConflict & { blocks: boolean } =>
                    question.kind === 'belt-conflict'
                    && question.subject.entity_number === line
                    && question.subject.lane === stated_lane.lane
                    && question.field === field);
                const old_statements: readonly Value[] = conflict !== undefined
                    ? conflict.values.map(item => item.value as Value)
                    : entry !== undefined
                        ? [entry.value as Value]
                        : [];
                const new_statements: readonly Value[] = (stated_lane.stated[field] ?? []).map(item => item.value as Value);
                return {
                    old_statements,
                    new_statements,
                    calculated: (entry?.calculated ?? { kind: 'none' }) as ResolvedCalculated<Value>,
                    mark: entry?.state ?? null,
                    overridden,
                };
            };
            out.push({
                belt_id: row.id,
                at: stated_lane.at as 0 | 1 | null,
                lane_end: fieldChange<LaneEnd['kind']>('lane_end', has_secondary),
                sharing: fieldChange<LaneSharing>('sharing', false),
            });
        }
    }
    return out;
}
