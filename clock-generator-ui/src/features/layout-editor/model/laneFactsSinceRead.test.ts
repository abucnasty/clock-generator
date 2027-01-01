import { describe, expect, it } from 'vitest';
import type { LaneEnd, LaneSharing } from 'clock-generator/light';
import type { BeltFormData } from '@/utils/configForm/formData';
import type { FormLaneFact, FormLaneFacts } from '@/utils/laneFacts';
import type { BuildReadState } from './facts';
import {
    laneFactsSinceRead,
    type BeltLaneChange,
    type LaneFactsAndRows,
    type LaneFieldChange,
    type LaneStatement,
} from './laneFactsSinceRead';
import type { FieldState, ResolvedCalculated } from './resolved';

function makeFacts(lanes: readonly (FormLaneFact & { belt_id: number; lane: 1 | 2 })[]): FormLaneFacts {
    const by_key = new Map(lanes.map(lane => [`${lane.belt_id}.${lane.lane}`, lane]));
    return { of: (belt_id, lane) => by_key.get(`${belt_id}.${lane}`), lanes };
}

function makeRow(id: number, lane1: Partial<BeltFormData['lanes'][number]> = {}, lane2: Partial<BeltFormData['lanes'][number]> = {}): BeltFormData {
    return {
        _uuid: `belt-${id}`,
        id,
        type: 'turbo-transport-belt',
        lanes: [
            { ingredient: { name: 'iron-plate', quality: 'normal' }, stack_size: 4, ...lane1 },
            { ingredient: null, stack_size: 4, ...lane2 },
        ],
    };
}

const absent = <T,>(): LaneStatement<T> => ({ kind: 'absent' });
const val = <T,>(value: T): LaneStatement<T> => ({ kind: 'value', value });
const conflict = <T,>(): LaneStatement<T> => ({ kind: 'conflict' });
const calc = <T,>(value: T | null): ResolvedCalculated<T> => ({ kind: 'calculated', value });
const none = <T,>(): ResolvedCalculated<T> => ({ kind: 'none' });

const UNCHANGED_END: LaneFieldChange<LaneEnd['kind']> = {
    old_statement: undefined,
    new_statement: absent(),
    calculated: none(),
    mark: null,
    overridden: false,
};
const UNCHANGED_SHARING: LaneFieldChange<LaneSharing> = {
    old_statement: undefined,
    new_statement: absent(),
    calculated: none(),
    mark: null,
    overridden: false,
};

describe('laneFactsSinceRead', () => {
    describe('exhaustive five-rule matrix for lane_end', () => {
        const read_states: readonly BuildReadState[] = ['current', 'reading', 'failed'];
        const old_values: readonly (LaneEnd['kind'] | undefined)[] = [undefined, 'infinite'];
        const new_values: readonly { label: string; stmt: LaneStatement<LaneEnd['kind']> }[] = [
            { label: 'absent', stmt: absent() },
            { label: 'same(infinite)', stmt: val('infinite') },
            { label: 'replaced(dead_end)', stmt: val('dead_end') },
            { label: 'conflict', stmt: conflict() },
        ];
        const calculateds: readonly { label: string; value: ResolvedCalculated<LaneEnd['kind']> }[] = [
            { label: 'calc(dead_end)', value: calc('dead_end') },
            { label: 'calc(null)', value: calc(null) },
            { label: 'none', value: none() },
        ];
        const marks: readonly FieldState[] = ['used', 'unused', 'waiting', null];
        const overrides = [false, true] as const;
        const mappings: readonly (0 | null)[] = [0, null];

        it('follows the five rules in exact order across every combination and preserves object identity when unchanged', () => {
            for (const read_state of read_states) {
                for (const old_statement of old_values) {
                    for (const { label: new_label, stmt: new_statement } of new_values) {
                        for (const { label: calc_label, value: calculated } of calculateds) {
                            for (const mark of marks) {
                                for (const overridden of overrides) {
                                    for (const at of mappings) {
                                        const initial_end: LaneEnd['kind'] = 'infinite';
                                        const lane_facts = makeFacts([
                                            { belt_id: 1, lane: 1, role: 'input', end: initial_end, capacity: 120, sharing: 'shared' },
                                            { belt_id: 1, lane: 2, role: 'input', end: 'dead_end', capacity: 120, sharing: 'shared' },
                                        ]);
                                        const lane_rows = new Map([[1, makeRow(1, { lane_end: { kind: initial_end } })]]);
                                        const current: LaneFactsAndRows = { lane_facts, lane_rows };
                                        const change: BeltLaneChange = {
                                            belt_id: 1,
                                            at,
                                            lane_end: { old_statement, new_statement, calculated, mark, overridden },
                                            sharing: UNCHANGED_SHARING,
                                        };

                                        // Compute expected outcome from the 5 rules in strict order
                                        const same = (new_statement.kind === 'absent' && old_statement === undefined)
                                            || (new_statement.kind === 'value' && new_statement.value === old_statement);
                                        let expected_changed = false;
                                        let expected_value: LaneEnd['kind'] | undefined = initial_end;
                                        if (read_state !== 'current' && !same) {
                                            if (at !== null && !overridden && mark !== 'unused' && mark !== 'waiting') {
                                                if (new_statement.kind === 'value') {
                                                    expected_changed = new_statement.value !== initial_end;
                                                    expected_value = new_statement.value;
                                                } else if (new_statement.kind === 'absent' && calculated.kind === 'calculated') {
                                                    expected_value = calculated.value ?? undefined;
                                                    expected_changed = expected_value !== initial_end;
                                                }
                                            }
                                        }

                                        const out = laneFactsSinceRead(current, read_state, [change]);
                                        const ctx = `${read_state} old=${String(old_statement)} new=${new_label} ${calc_label} mark=${String(mark)} over=${overridden} at=${String(at)}`;

                                        if (!expected_changed) {
                                            expect(out, ctx).toBe(current);
                                            expect(out.lane_facts, ctx).toBe(lane_facts);
                                            expect(out.lane_rows, ctx).toBe(lane_rows);
                                        } else {
                                            expect(out, ctx).not.toBe(current);
                                            expect(out.lane_facts?.of(1, 1)?.end, ctx).toBe(expected_value);
                                            expect(out.lane_rows.get(1)?.lanes[0].lane_end?.kind, ctx).toBe(expected_value);
                                            // Untouched lane 2 keeps exact object reference
                                            expect(out.lane_facts?.of(1, 2), ctx).toBe(lane_facts.of(1, 2));
                                            expect(out.lane_rows.get(1)?.lanes[1], ctx).toBe(lane_rows.get(1)?.lanes[1]);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        });
    });

    describe('exhaustive five-rule matrix for sharing', () => {
        const read_states: readonly BuildReadState[] = ['current', 'reading', 'failed'];
        const old_values: readonly (LaneSharing | undefined)[] = [undefined, 'per_copy'];
        const new_values: readonly { label: string; stmt: LaneStatement<LaneSharing> }[] = [
            { label: 'absent', stmt: absent() },
            { label: 'same(per_copy)', stmt: val('per_copy') },
            { label: 'replaced(shared)', stmt: val('shared') },
            { label: 'conflict', stmt: conflict() },
        ];
        const calculateds: readonly { label: string; value: ResolvedCalculated<LaneSharing> }[] = [
            { label: 'calc(shared)', value: calc('shared') },
            { label: 'calc(null)', value: calc(null) },
            { label: 'none', value: none() },
        ];
        const marks: readonly FieldState[] = ['used', 'unused', 'waiting', null];
        const overrides = [false, true] as const;
        const mappings: readonly (0 | null)[] = [0, null];

        it('follows the five rules in exact order across every combination and preserves object identity when unchanged', () => {
            for (const read_state of read_states) {
                for (const old_statement of old_values) {
                    for (const { label: new_label, stmt: new_statement } of new_values) {
                        for (const { label: calc_label, value: calculated } of calculateds) {
                            for (const mark of marks) {
                                for (const overridden of overrides) {
                                    for (const at of mappings) {
                                        const initial_sharing: LaneSharing = 'per_copy';
                                        const lane_facts = makeFacts([
                                            { belt_id: 1, lane: 1, role: 'input', end: 'dead_end', capacity: 120, sharing: initial_sharing },
                                            { belt_id: 1, lane: 2, role: 'input', end: 'dead_end', capacity: 120, sharing: 'shared' },
                                        ]);
                                        const lane_rows = new Map([[1, makeRow(1, { sharing: initial_sharing })]]);
                                        const current: LaneFactsAndRows = { lane_facts, lane_rows };
                                        const change: BeltLaneChange = {
                                            belt_id: 1,
                                            at,
                                            lane_end: UNCHANGED_END,
                                            sharing: { old_statement, new_statement, calculated, mark, overridden },
                                        };

                                        const same = (new_statement.kind === 'absent' && old_statement === undefined)
                                            || (new_statement.kind === 'value' && new_statement.value === old_statement);
                                        let expected_changed = false;
                                        let expected_value: LaneSharing | undefined = initial_sharing;
                                        if (read_state !== 'current' && !same) {
                                            if (at !== null && !overridden && mark !== 'unused' && mark !== 'waiting') {
                                                if (new_statement.kind === 'value') {
                                                    expected_changed = new_statement.value !== initial_sharing;
                                                    expected_value = new_statement.value;
                                                } else if (new_statement.kind === 'absent' && calculated.kind === 'calculated') {
                                                    expected_value = calculated.value ?? undefined;
                                                    expected_changed = expected_value !== initial_sharing;
                                                }
                                            }
                                        }

                                        const out = laneFactsSinceRead(current, read_state, [change]);
                                        const ctx = `${read_state} old=${String(old_statement)} new=${new_label} ${calc_label} mark=${String(mark)} over=${overridden} at=${String(at)}`;

                                        if (!expected_changed) {
                                            expect(out, ctx).toBe(current);
                                            expect(out.lane_facts, ctx).toBe(lane_facts);
                                            expect(out.lane_rows, ctx).toBe(lane_rows);
                                        } else {
                                            expect(out, ctx).not.toBe(current);
                                            expect(out.lane_facts?.of(1, 1)?.sharing, ctx).toBe(expected_value);
                                            expect(out.lane_rows.get(1)?.lanes[0].sharing, ctx).toBe(expected_value);
                                            expect(out.lane_facts?.of(1, 2), ctx).toBe(lane_facts.of(1, 2));
                                            expect(out.lane_rows.get(1)?.lanes[1], ctx).toBe(lane_rows.get(1)?.lanes[1]);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        });
    });

    it('keeps unknown-role fact.end undefined while still updating lane_rows when lane_facts has no roles yet or is null', () => {
        const unknown_role_facts = makeFacts([
            { belt_id: 1, lane: 1, role: undefined, end: undefined, capacity: 120, sharing: 'shared' },
        ]);
        const lane_rows = new Map([[1, makeRow(1, { lane_end: { kind: 'infinite' } })]]);
        const change: BeltLaneChange = {
            belt_id: 1,
            at: 0,
            lane_end: { old_statement: 'infinite', new_statement: absent(), calculated: calc('dead_end'), mark: 'used', overridden: false },
            sharing: UNCHANGED_SHARING,
        };

        const out_unknown = laneFactsSinceRead({ lane_facts: unknown_role_facts, lane_rows }, 'reading', [change]);
        expect(out_unknown.lane_facts).toBe(unknown_role_facts);
        expect(out_unknown.lane_facts?.of(1, 1)?.end).toBeUndefined();
        expect(out_unknown.lane_rows.get(1)?.lanes[0].lane_end).toEqual({ kind: 'dead_end' });

        const out_null = laneFactsSinceRead({ lane_facts: null, lane_rows }, 'failed', [change]);
        expect(out_null.lane_facts).toBeNull();
        expect(out_null.lane_rows.get(1)?.lanes[0].lane_end).toEqual({ kind: 'dead_end' });
    });
});
