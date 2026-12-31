import * as engine from 'clock-generator/browser';
import type { LayoutBuild } from 'clock-generator/browser';
import { itemRef, placeEntities, type ItemRef, type LayoutEdit, type NewEntity } from 'clock-generator/light';
import { describe, expect, it } from 'vitest';
import { cableLayout, withCircuits } from '@/test/layoutBuild';
import { emptyLayoutForm } from '@/utils/configForm/layoutForm';
import {
    circuitFilterStateOf,
    editCircuitFilter,
    editInserterFilterRows,
    inserterFilterRowsOf,
    type CircuitFilterAction,
    type InserterFilterOp,
    type InserterFilterTarget,
} from './inserterFilters';
import { recordsIn, statedOf, type StatedRecord } from './statements';

const { edit_data, factorio_data, inputs } = cableLayout(engine);

type FilterRow = Record<string, unknown>;

function makeBuild(entities: NewEntity[]): LayoutBuild {
    const start = emptyLayoutForm(inputs.research)._layout!.build;
    const placed = placeEntities(entities)(start, edit_data);
    if (placed.kind === 'refused') throw new Error(placed.reason);
    return placed.build;
}

function inserterPair(
    filters: readonly FilterRow[],
    options: { use_filters?: boolean; filter_mode?: 'whitelist' | 'blacklist'; circuit?: boolean } = {},
): LayoutBuild {
    const base = makeBuild([
        { name: 'infinity-chest', position: { x: 0.5, y: 0.5 }, infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }], remove_unfiltered_items: false } },
        { name: 'stack-inserter', position: { x: 0.5, y: 1.5 }, direction: 0, use_filters: options.use_filters ?? true, filter_mode: options.filter_mode ?? 'whitelist', filters },
        { name: 'steel-chest', position: { x: 0.5, y: 2.5 } },
    ]);
    return options.circuit ? withCircuits(base, 2, ['filters']) : base;
}

function apply(build: LayoutBuild, edit: LayoutEdit): LayoutBuild {
    const out = edit(build, edit_data);
    if (out.kind === 'refused') throw new Error(`${out.code}: ${out.reason}`);
    return out.build;
}

const recordOf = (build: LayoutBuild, entity_number: number): StatedRecord =>
    recordsIn(build).find(record => record.entity_number === entity_number)!;

function engineReadOf(build: LayoutBuild, entity_number: number): {
    filters: readonly ItemRef[] | undefined;
    has_row: boolean;
    filter_note_codes: string[];
} {
    const read = engine.readLayoutBuild(build, factorio_data);
    if (read.kind !== 'read') throw new Error(JSON.stringify(read));
    const entry = read.build.entities.find(entity => entity.entity_number === entity_number);
    const has_row = entry?.row?.list === 'inserters';
    const row = has_row ? read.build.inserters.find(inserter => inserter.id === entry!.row!.id) : undefined;
    const filter_note_codes = read.build.paste_causes
        .filter(cause => cause.entity_number === entity_number && (cause.code === 'filter-comparator' || cause.code === 'filter-quality'))
        .map(cause => cause.code)
        .sort();
    return { filters: row?.filters, has_row, filter_note_codes };
}

const TARGET_2: InserterFilterTarget = { entity_number: 2, label: 'Inserter 1' };

const STEEL = itemRef('steel-plate');
const PLASTIC = itemRef('plastic-bar', 'rare');

describe('inserter filter row edits (table)', () => {
    interface RowCase {
        name: string;
        use_filters?: boolean;
        filter_mode?: 'whitelist' | 'blacklist';
        rows: readonly FilterRow[];
        op: InserterFilterOp;
        expected_rows: readonly FilterRow[] | undefined;
        expected_use_filters: boolean | undefined;
        expected_filter_mode: 'whitelist' | 'blacklist' | undefined;
        expected_engine_filters: readonly ItemRef[] | undefined;
        expected_refused?: RegExp;
    }

    const cases: readonly RowCase[] = [
        // Comparator >=
        {
            name: 'comparator >= : replace counting row keeps >= untouched',
            rows: [
                { index: 1, name: 'iron-plate', quality: 'rare', comparator: '>=' },
                { index: 2, name: 'copper-plate', quality: 'normal', comparator: '=' },
            ],
            op: { kind: 'replace', place: 1, item: STEEL },
            expected_rows: [
                { index: 1, name: 'iron-plate', quality: 'rare', comparator: '>=' },
                { index: 2, name: 'steel-plate', quality: 'normal', comparator: '=' },
            ],
            expected_use_filters: true,
            expected_filter_mode: 'whitelist',
            expected_engine_filters: [STEEL],
        },
        {
            name: 'comparator >= : replace >= row sets = and keeps index',
            rows: [
                { index: 3, name: 'iron-plate', quality: 'rare', comparator: '>=' },
            ],
            op: { kind: 'replace', place: 0, item: PLASTIC },
            expected_rows: [
                { index: 3, name: 'plastic-bar', quality: 'rare', comparator: '=' },
            ],
            expected_use_filters: true,
            expected_filter_mode: 'whitelist',
            expected_engine_filters: [PLASTIC],
        },
        {
            name: 'comparator >= : remove counting row leaves >= and mode (automatic for clock)',
            filter_mode: 'blacklist',
            rows: [
                { index: 1, name: 'iron-plate', quality: 'rare', comparator: '>=' },
                { index: 2, name: 'copper-plate', quality: 'normal', comparator: '=' },
            ],
            op: { kind: 'remove', place: 1 },
            expected_rows: [
                { index: 1, name: 'iron-plate', quality: 'rare', comparator: '>=' },
            ],
            expected_use_filters: true,
            expected_filter_mode: 'blacklist',
            expected_engine_filters: undefined,
        },
        // Unknown quality
        {
            name: 'unknown quality : add picks lowest free index and keeps unknown row',
            rows: [
                { index: 2, name: 'coal', quality: 'quality-unknown', comparator: '=' },
            ],
            op: { kind: 'add', item: STEEL },
            expected_rows: [
                { index: 2, name: 'coal', quality: 'quality-unknown', comparator: '=' },
                { index: 1, name: 'steel-plate', quality: 'normal', comparator: '=' },
            ],
            expected_use_filters: true,
            expected_filter_mode: 'whitelist',
            expected_engine_filters: [STEEL],
        },
        {
            name: 'unknown quality : remove last row clears use_filters, filters, and filter_mode',
            filter_mode: 'blacklist',
            rows: [
                { index: 4, name: 'coal', quality: 'quality-unknown', comparator: '=' },
            ],
            op: { kind: 'remove', place: 0 },
            expected_rows: undefined,
            expected_use_filters: undefined,
            expected_filter_mode: undefined,
            expected_engine_filters: undefined,
        },
        // Row without item
        {
            name: 'row without item : add takes lowest free index and keeps no-item row',
            rows: [
                { index: 1, comparator: '=' },
                { index: 3, name: 'copper-plate', quality: 'normal', comparator: '=' },
            ],
            op: { kind: 'add', item: STEEL },
            expected_rows: [
                { index: 1, comparator: '=' },
                { index: 3, name: 'copper-plate', quality: 'normal', comparator: '=' },
                { index: 2, name: 'steel-plate', quality: 'normal', comparator: '=' },
            ],
            expected_use_filters: true,
            expected_filter_mode: 'whitelist',
            expected_engine_filters: [STEEL, itemRef('copper-plate')],
        },
        {
            name: 'row without item : remove empty row leaves counting row untouched',
            rows: [
                { index: 1, comparator: '=' },
                { index: 3, name: 'copper-plate', quality: 'normal', comparator: '=' },
            ],
            op: { kind: 'remove', place: 0 },
            expected_rows: [
                { index: 3, name: 'copper-plate', quality: 'normal', comparator: '=' },
            ],
            expected_use_filters: true,
            expected_filter_mode: 'whitelist',
            expected_engine_filters: [itemRef('copper-plate')],
        },
        // Gaps and out-of-order indexes
        {
            name: 'gaps and out-of-order indexes : replace keeps order and index',
            rows: [
                { index: 5, name: 'copper-plate', quality: 'normal', comparator: '=' },
                { index: 2, name: 'iron-plate', quality: 'normal', comparator: '=' },
            ],
            op: { kind: 'replace', place: 0, item: STEEL },
            expected_rows: [
                { index: 5, name: 'steel-plate', quality: 'normal', comparator: '=' },
                { index: 2, name: 'iron-plate', quality: 'normal', comparator: '=' },
            ],
            expected_use_filters: true,
            expected_filter_mode: 'whitelist',
            expected_engine_filters: [itemRef('iron-plate'), STEEL],
        },
        {
            name: 'gaps and out-of-order indexes : add picks index 1',
            rows: [
                { index: 5, name: 'copper-plate', quality: 'normal', comparator: '=' },
                { index: 2, name: 'iron-plate', quality: 'normal', comparator: '=' },
            ],
            op: { kind: 'add', item: STEEL },
            expected_rows: [
                { index: 5, name: 'copper-plate', quality: 'normal', comparator: '=' },
                { index: 2, name: 'iron-plate', quality: 'normal', comparator: '=' },
                { index: 1, name: 'steel-plate', quality: 'normal', comparator: '=' },
            ],
            expected_use_filters: true,
            expected_filter_mode: 'whitelist',
            expected_engine_filters: [STEEL, itemRef('iron-plate'), itemRef('copper-plate')],
        },
        // Duplicate index and index outside 1..5
        {
            name: 'duplicate index and index outside 1..5 : replace acts by place, leaving twin index intact',
            rows: [
                { index: 1, name: 'iron-plate', quality: 'normal', comparator: '=', blueprint_rest: { tag: 'first' } },
                { index: 1, name: 'copper-plate', quality: 'normal', comparator: '=', blueprint_rest: { tag: 'second' } },
                { index: 7, name: 'coal', quality: 'rare', comparator: '>=' },
            ],
            op: { kind: 'replace', place: 1, item: STEEL },
            expected_rows: [
                { index: 1, name: 'iron-plate', quality: 'normal', comparator: '=', blueprint_rest: { tag: 'first' } },
                { index: 1, name: 'steel-plate', quality: 'normal', comparator: '=', blueprint_rest: { tag: 'second' } },
                { index: 7, name: 'coal', quality: 'rare', comparator: '>=' },
            ],
            expected_use_filters: true,
            expected_filter_mode: 'whitelist',
            expected_engine_filters: [itemRef('iron-plate'), STEEL],
        },
        {
            name: 'duplicate index and index outside 1..5 : remove acts by place, leaving twin index intact',
            rows: [
                { index: 1, name: 'iron-plate', quality: 'normal', comparator: '=' },
                { index: 1, name: 'copper-plate', quality: 'normal', comparator: '=' },
                { index: 7, name: 'coal', quality: 'rare', comparator: '>=' },
            ],
            op: { kind: 'remove', place: 0 },
            expected_rows: [
                { index: 1, name: 'copper-plate', quality: 'normal', comparator: '=' },
                { index: 7, name: 'coal', quality: 'rare', comparator: '>=' },
            ],
            expected_use_filters: true,
            expected_filter_mode: 'whitelist',
            expected_engine_filters: [itemRef('copper-plate')],
        },
        {
            name: 'duplicate index and index outside 1..5 : add picks lowest free index in 1..5 (index 2)',
            rows: [
                { index: 1, name: 'iron-plate', quality: 'normal', comparator: '=' },
                { index: 1, name: 'copper-plate', quality: 'normal', comparator: '=' },
                { index: 7, name: 'coal', quality: 'rare', comparator: '>=' },
            ],
            op: { kind: 'add', item: STEEL },
            expected_rows: [
                { index: 1, name: 'iron-plate', quality: 'normal', comparator: '=' },
                { index: 1, name: 'copper-plate', quality: 'normal', comparator: '=' },
                { index: 7, name: 'coal', quality: 'rare', comparator: '>=' },
                { index: 2, name: 'steel-plate', quality: 'normal', comparator: '=' },
            ],
            expected_use_filters: true,
            expected_filter_mode: 'whitelist',
            expected_engine_filters: [itemRef('iron-plate'), itemRef('copper-plate'), STEEL],
        },
        // Extra unknown keys on a row
        {
            name: 'extra unknown keys : replace keeps blueprint_rest on edited and untouched rows',
            rows: [
                { index: 1, name: 'iron-plate', quality: 'normal', comparator: '=', blueprint_rest: { custom_flag: true, note: 'keep' } },
                { index: 2, name: 'copper-plate', quality: 'rare', comparator: '>=', blueprint_rest: { other_flag: 42 } },
            ],
            op: { kind: 'replace', place: 0, item: PLASTIC },
            expected_rows: [
                { index: 1, name: 'plastic-bar', quality: 'rare', comparator: '=', blueprint_rest: { custom_flag: true, note: 'keep' } },
                { index: 2, name: 'copper-plate', quality: 'rare', comparator: '>=', blueprint_rest: { other_flag: 42 } },
            ],
            expected_use_filters: true,
            expected_filter_mode: 'whitelist',
            expected_engine_filters: [PLASTIC],
        },
        // use_filters off
        {
            name: 'use_filters off : adding replaces inactive stored rows',
            use_filters: false,
            rows: [
                { index: 1, name: 'iron-plate', quality: 'rare', comparator: '>=' },
                { index: 2, name: 'stone', quality: 'normal', comparator: '=' },
            ],
            op: { kind: 'add', item: STEEL },
            expected_rows: [
                { index: 1, name: 'steel-plate', quality: 'normal', comparator: '=' },
            ],
            expected_use_filters: true,
            expected_filter_mode: 'whitelist',
            expected_engine_filters: [STEEL],
        },
        // Five rows
        {
            name: 'five rows : adding is refused naming the inserter',
            rows: [
                { index: 1, name: 'iron-plate', quality: 'normal', comparator: '=' },
                { index: 2, name: 'copper-plate', quality: 'normal', comparator: '=' },
                { index: 3, name: 'coal', quality: 'quality-unknown', comparator: '=' },
                { index: 4, name: 'stone', quality: 'rare', comparator: '>=' },
                { index: 5, comparator: '=' },
            ],
            op: { kind: 'add', item: STEEL },
            expected_rows: undefined,
            expected_use_filters: undefined,
            expected_filter_mode: undefined,
            expected_engine_filters: undefined,
            expected_refused: /Inserter 1 has no free filter slot/,
        },
        {
            name: 'five rows : replacing one row succeeds and preserves the other four',
            rows: [
                { index: 1, name: 'iron-plate', quality: 'normal', comparator: '=' },
                { index: 2, name: 'copper-plate', quality: 'normal', comparator: '=' },
                { index: 3, name: 'coal', quality: 'quality-unknown', comparator: '=' },
                { index: 4, name: 'stone', quality: 'rare', comparator: '>=' },
                { index: 5, comparator: '=' },
            ],
            op: { kind: 'replace', place: 1, item: STEEL },
            expected_rows: [
                { index: 1, name: 'iron-plate', quality: 'normal', comparator: '=' },
                { index: 2, name: 'steel-plate', quality: 'normal', comparator: '=' },
                { index: 3, name: 'coal', quality: 'quality-unknown', comparator: '=' },
                { index: 4, name: 'stone', quality: 'rare', comparator: '>=' },
                { index: 5, comparator: '=' },
            ],
            expected_use_filters: true,
            expected_filter_mode: 'whitelist',
            expected_engine_filters: [itemRef('iron-plate'), STEEL],
        },
        {
            name: 'clear_all removes all rows including non-counting and clears mode',
            filter_mode: 'blacklist',
            rows: [
                { index: 1, name: 'iron-plate', quality: 'rare', comparator: '>=' },
                { index: 2, name: 'coal', quality: 'quality-unknown', comparator: '=' },
            ],
            op: { kind: 'clear_all' },
            expected_rows: undefined,
            expected_use_filters: undefined,
            expected_filter_mode: undefined,
            expected_engine_filters: undefined,
        },
    ];

    it.each(cases)('$name', test_case => {
        const before = inserterPair(test_case.rows, { use_filters: test_case.use_filters, filter_mode: test_case.filter_mode });
        const before_record = structuredClone(recordOf(before, 2));
        const outcome = editInserterFilterRows([TARGET_2], new Map(), test_case.op)(before, edit_data);

        if (test_case.expected_refused !== undefined) {
            expect(outcome.kind).toBe('refused');
            if (outcome.kind === 'refused') {
                expect(outcome.reason).toMatch(test_case.expected_refused);
                expect(outcome.entities).toEqual([2]);
            }
            expect(recordOf(before, 2)).toEqual(before_record);
            return;
        }

        expect(outcome.kind).toBe('edited');
        if (outcome.kind !== 'edited') return;

        const expected = structuredClone(before_record);
        if (test_case.expected_rows === undefined) delete expected.filters;
        else expected.filters = test_case.expected_rows;
        if (test_case.expected_use_filters === undefined) delete expected.use_filters;
        else expected.use_filters = test_case.expected_use_filters;
        if (test_case.expected_filter_mode === undefined) delete expected.filter_mode;
        else expected.filter_mode = test_case.expected_filter_mode;

        expect(recordOf(outcome.build, 2)).toEqual(expected);
        // Undo snapshot is unchanged
        expect(recordOf(before, 2)).toEqual(before_record);
        // Engine reader and model stated filters agree (when the inserter carries iron-plate, row.filters matches directly;
        // filter notes from resolveInserterFilters match the remaining non-counting rows in every case)
        const engine_read = engineReadOf(outcome.build, 2);
        const rows_info = inserterFilterRowsOf(outcome.build, 2);
        const expected_note_codes = rows_info.blocking
            .flatMap(row => row.reason === 'comparator' ? ['filter-comparator'] : row.reason === 'quality' ? ['filter-quality'] : [])
            .sort();
        expect(engine_read.filter_note_codes).toEqual(expected_note_codes);
        if (engine_read.has_row) {
            expect(engine_read.filters).toEqual(test_case.expected_engine_filters);
        }
        expect(statedOf('inserter', recordOf(outcome.build, 2)).filters).toEqual(test_case.expected_engine_filters);
    });
});

describe('many inserters filter row edits', () => {
    function fourInserters(): LayoutBuild {
        const base = makeBuild([
            // Pair 1 (entity 2): same counting [iron-plate] + ignored >=
            { name: 'infinity-chest', position: { x: 0.5, y: 0.5 }, infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }], remove_unfiltered_items: false } },
            { name: 'stack-inserter', position: { x: 0.5, y: 1.5 }, direction: 0, use_filters: true, filter_mode: 'whitelist', filters: [{ index: 2, name: 'coal', quality: 'rare', comparator: '>=' }, { index: 4, name: 'iron-plate', quality: 'normal', comparator: '=' }] },
            { name: 'steel-chest', position: { x: 0.5, y: 2.5 } },
            // Pair 2 (entity 5): same counting [iron-plate] + unknown quality + different index
            { name: 'infinity-chest', position: { x: 4.5, y: 0.5 }, infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }], remove_unfiltered_items: false } },
            { name: 'stack-inserter', position: { x: 4.5, y: 1.5 }, direction: 0, use_filters: true, filter_mode: 'blacklist', filters: [{ index: 1, name: 'stone', quality: 'quality-unknown', comparator: '=' }, { index: 5, name: 'iron-plate', quality: 'normal', comparator: '=' }] },
            { name: 'steel-chest', position: { x: 4.5, y: 2.5 } },
            // Pair 3 (entity 8): full (5 rows: 1 counting + 4 ignored)
            { name: 'infinity-chest', position: { x: 8.5, y: 0.5 }, infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }], remove_unfiltered_items: false } },
            {
                name: 'stack-inserter', position: { x: 8.5, y: 1.5 }, direction: 0, use_filters: true, filter_mode: 'whitelist',
                filters: [
                    { index: 1, name: 'iron-plate', quality: 'normal', comparator: '=' },
                    { index: 2, name: 'coal', quality: 'rare', comparator: '>=' },
                    { index: 3, name: 'stone', quality: 'quality-unknown', comparator: '=' },
                    { index: 4, comparator: '=' },
                    { index: 5, name: 'wood', quality: 'epic', comparator: '<' },
                ],
            },
            { name: 'steel-chest', position: { x: 8.5, y: 2.5 } },
            // Pair 4 (entity 11): circuit-set, blueprint has [stone] + blacklist
            { name: 'infinity-chest', position: { x: 12.5, y: 0.5 }, infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }], remove_unfiltered_items: false } },
            { name: 'stack-inserter', position: { x: 12.5, y: 1.5 }, direction: 0, use_filters: true, filter_mode: 'blacklist', filters: [{ index: 1, name: 'stone', quality: 'normal', comparator: '=' }] },
            { name: 'steel-chest', position: { x: 12.5, y: 2.5 } },
        ]);
        return withCircuits(base, 11, ['filters']);
    }

    const TARGETS: InserterFilterTarget[] = [
        { entity_number: 2, label: 'Inserter 1' },
        { entity_number: 5, label: 'Inserter 2' },
        { entity_number: 8, label: 'Inserter 3' },
        { entity_number: 11, label: 'Inserter 4' },
    ];
    const CIRCUIT = new Map<number, boolean>([[11, true]]);

    it('replaces and removes by item on inserters with the same counting filters while keeping other rows and circuit blueprint untouched', () => {
        const before = fourInserters();
        const with_ans = apply(before, editInserterFilterRows([TARGETS[3]], CIRCUIT, { kind: 'replace_counted', items: [itemRef('iron-plate')] }));

        // Replace iron-plate with steel-plate across all 4 (including full Inserter 3 and circuit Inserter 4)
        const replaced = apply(with_ans, editInserterFilterRows(TARGETS, CIRCUIT, { kind: 'replace_item', item: itemRef('iron-plate'), occurrence: 0, next: STEEL }));
        expect(recordOf(replaced, 2).filters).toEqual([
            { index: 2, name: 'coal', quality: 'rare', comparator: '>=' },
            { index: 4, name: 'steel-plate', quality: 'normal', comparator: '=' },
        ]);
        expect(recordOf(replaced, 5).filters).toEqual([
            { index: 1, name: 'stone', quality: 'quality-unknown', comparator: '=' },
            { index: 5, name: 'steel-plate', quality: 'normal', comparator: '=' },
        ]);
        expect(recordOf(replaced, 8).filters?.[0]).toEqual({ index: 1, name: 'steel-plate', quality: 'normal', comparator: '=' });
        expect(recordOf(replaced, 8).filters?.slice(1)).toEqual(recordOf(with_ans, 8).filters?.slice(1));
        expect(recordOf(replaced, 11).filters).toEqual([{ index: 1, name: 'stone', quality: 'normal', comparator: '=' }]);
        expect(recordOf(replaced, 11).filter_mode).toBe('blacklist');
        expect(recordOf(replaced, 11).circuit_set).toEqual({ filters: [STEEL] });

        // Remove steel-plate: non-counting rows stay on 2, 5, 8; circuit_set.filters becomes [] on 11 with blueprint intact
        const removed = apply(replaced, editInserterFilterRows(TARGETS, CIRCUIT, { kind: 'remove_item', item: STEEL, occurrence: 0 }));
        expect(recordOf(removed, 2).filters).toEqual([{ index: 2, name: 'coal', quality: 'rare', comparator: '>=' }]);
        expect(recordOf(removed, 5).filters).toEqual([{ index: 1, name: 'stone', quality: 'quality-unknown', comparator: '=' }]);
        expect(recordOf(removed, 8).filters).toHaveLength(4);
        expect(recordOf(removed, 11).circuit_set).toEqual({ filters: [] });
        expect(recordOf(removed, 11).filters).toEqual([{ index: 1, name: 'stone', quality: 'normal', comparator: '=' }]);
    });

    it('refuses adding to a group when one inserter is full, leaving every record unchanged', () => {
        const before = fourInserters();
        const before_snap = structuredClone(recordsIn(before));
        const outcome = editInserterFilterRows(TARGETS, CIRCUIT, { kind: 'add', item: STEEL })(before, edit_data);
        expect(outcome.kind).toBe('refused');
        if (outcome.kind === 'refused') {
            expect(outcome.reason).toContain('Inserter 3');
            expect(outcome.entities).toEqual([8]);
        }
        expect(recordsIn(before)).toEqual(before_snap);
    });

    it('replaces counting filters across mixed inserters while keeping non-counting rows, and refuses if one has 5 non-counting rows', () => {
        const before = fourInserters();
        const changed = apply(before, editInserterFilterRows([TARGETS[0], TARGETS[1], TARGETS[3]], CIRCUIT, { kind: 'replace_counted', items: [PLASTIC] }));
        expect(recordOf(changed, 2).filters).toEqual([
            { index: 2, name: 'coal', quality: 'rare', comparator: '>=' },
            { index: 4, name: 'plastic-bar', quality: 'rare', comparator: '=' },
        ]);
        expect(recordOf(changed, 5).filters).toEqual([
            { index: 1, name: 'stone', quality: 'quality-unknown', comparator: '=' },
            { index: 5, name: 'plastic-bar', quality: 'rare', comparator: '=' },
        ]);
        expect(recordOf(changed, 11).filters).toEqual([{ index: 1, name: 'stone', quality: 'normal', comparator: '=' }]);
        expect(recordOf(changed, 11).circuit_set).toEqual({ filters: [PLASTIC] });

        // Five non-counting rows on Inserter 3: replacing counting filters with a single item is refused naming Inserter 3
        const five_ignored = apply(before, editInserterFilterRows([TARGETS[2]], new Map(), { kind: 'replace', place: 0, item: STEEL }));
        const full_ignored = structuredClone(five_ignored) as unknown as { entities: Record<string, unknown>[] };
        const rec8 = full_ignored.entities.find(entity => entity.entity_number === 8)!;
        (rec8.filters as Record<string, unknown>[])[0] = { index: 1, name: 'iron-plate', quality: 'rare', comparator: '>=' };
        const five_ignored_build = full_ignored as unknown as LayoutBuild;
        expect(inserterFilterRowsOf(five_ignored_build, 8).blocking.length + inserterFilterRowsOf(five_ignored_build, 8).ignored.length).toBe(5);
        const refused = editInserterFilterRows([TARGETS[0], TARGETS[2]], new Map(), { kind: 'replace_counted', items: [STEEL] })(five_ignored_build, edit_data);
        expect(refused.kind).toBe('refused');
        if (refused.kind === 'refused') {
            expect(refused.reason).toContain('Inserter 3');
        }
    });

    it('returns the exact same build reference for actions that change nothing (no Undo step)', () => {
        const no_filters = makeBuild([
            { name: 'infinity-chest', position: { x: 0.5, y: 0.5 }, infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }], remove_unfiltered_items: false } },
            { name: 'stack-inserter', position: { x: 0.5, y: 1.5 }, direction: 0 },
            { name: 'steel-chest', position: { x: 0.5, y: 2.5 } },
        ]);
        const same_clear = editInserterFilterRows([TARGET_2], new Map(), { kind: 'clear_all' })(no_filters, edit_data);
        expect(same_clear.kind === 'edited' && same_clear.build === no_filters).toBe(true);
        const same_empty = editInserterFilterRows([TARGET_2], new Map(), { kind: 'replace_counted', items: [] })(no_filters, edit_data);
        expect(same_empty.kind === 'edited' && same_empty.build === no_filters).toBe(true);

        const only_kept = inserterPair([{ index: 2, name: 'copper-plate', quality: 'rare', comparator: '>=' }]);
        const same_kept = editInserterFilterRows([TARGET_2], new Map(), { kind: 'replace_counted', items: [] })(only_kept, edit_data);
        expect(same_kept.kind === 'edited' && same_kept.build === only_kept).toBe(true);

        const with_item = inserterPair([{ index: 1, name: 'iron-plate', quality: 'normal', comparator: '=' }]);
        const same_replace = editInserterFilterRows([TARGET_2], new Map(), { kind: 'replace', place: 0, item: itemRef('iron-plate') })(with_item, edit_data);
        expect(same_replace.kind === 'edited' && same_replace.build === with_item).toBe(true);
    });
});

describe('circuit-set inserter filter path (full matrix)', () => {
    const BP_VARIANTS: readonly { name: string; use_filters?: boolean; rows: readonly FilterRow[]; counted: readonly ItemRef[] }[] = [
        { name: 'none', use_filters: false, rows: [], counted: [] },
        { name: 'counting', use_filters: true, rows: [{ index: 2, name: 'stone', quality: 'normal', comparator: '=' }], counted: [itemRef('stone')] },
        { name: 'only >=', use_filters: true, rows: [{ index: 3, name: 'coal', quality: 'rare', comparator: '>=' }], counted: [] },
        {
            name: 'both',
            use_filters: true,
            rows: [
                { index: 1, name: 'coal', quality: 'rare', comparator: '>=' },
                { index: 4, name: 'stone', quality: 'normal', comparator: '=' },
            ],
            counted: [itemRef('stone')],
        },
    ];
    const ANSWERS: readonly { name: string; value: readonly ItemRef[] | null }[] = [
        { name: 'none', value: null },
        { name: '[]', value: [] },
        { name: 'one', value: [itemRef('copper-plate')] },
        {
            name: 'five',
            value: [
                itemRef('iron-plate'),
                itemRef('copper-plate'),
                itemRef('iron-gear-wheel'),
                itemRef('electronic-circuit'),
                itemRef('coal'),
            ],
        },
    ];
    const MODES: readonly ('whitelist' | 'blacklist')[] = ['whitelist', 'blacklist'];
    const INFERRED: readonly { name: string; items: readonly ItemRef[] }[] = [
        { name: 'none', items: [] },
        { name: 'one', items: [itemRef('iron-plate')] },
        {
            name: 'six',
            items: [
                itemRef('fission-reactor-equipment'),
                itemRef('fusion-power-cell'),
                itemRef('tungsten-plate'),
                itemRef('carbon-fiber'),
                itemRef('supercapacitor'),
                itemRef('quantum-processor'),
            ],
        },
    ];
    const ACTIONS: readonly ('choose' | 'replace' | 'remove' | 'clear')[] = ['choose', 'replace', 'remove', 'clear'];

    const cases = ANSWERS.flatMap(answer =>
        BP_VARIANTS.flatMap(bp =>
            MODES.flatMap(mode =>
                INFERRED.flatMap(inf =>
                    ACTIONS.map(action => ({ answer, bp, mode, inf, action })),
                ),
            ),
        ),
    );

    it('covers all 384 combinations: exact answer, refusal on >5, noop only when existing answer unchanged, blueprint untouched, exact Undo', () => {
        expect(cases).toHaveLength(384);
        for (const { answer, bp, mode, inf, action } of cases) {
            const label = `ans=${answer.name} bp=${bp.name} mode=${mode} inf=${inf.name} act=${action}`;
            const raw_build = inserterPair(bp.rows, { use_filters: bp.use_filters, filter_mode: mode, circuit: true });
            const cloned = structuredClone(raw_build) as unknown as { entities: Record<string, unknown>[] };
            const rec = cloned.entities.find(entity => entity.entity_number === 2)!;
            rec.circuit_set = { filters: answer.value === null ? null : answer.value.map(item => ({ ...item })) };
            const before = cloned as unknown as LayoutBuild;
            const before_rec = structuredClone(recordOf(before, 2));

            // Expected state directly from the ticket rule
            const has_answer = answer.value !== null;
            const expected_shown = has_answer
                ? answer.value!
                : bp.counted.length > 0
                    ? bp.counted
                    : mode === 'whitelist'
                        ? inf.items
                        : [];
            const expected_source = has_answer
                ? 'answer'
                : bp.counted.length > 0
                    ? 'blueprint'
                    : expected_shown.length > 0
                        ? 'inferred'
                        : 'empty';
            const state = circuitFilterStateOf(before, 2, inf.items);
            expect(state.shown, label).toEqual(expected_shown);
            expect(state.source, label).toBe(expected_source);
            expect(state.can_clear, label).toBe(!(has_answer && answer.value!.length === 0));
            expect(state.can_restore_blueprint, label).toBe(has_answer);

            const op: CircuitFilterAction = action === 'choose'
                ? { kind: 'set', slot: expected_shown.length, item: STEEL }
                : action === 'replace'
                    ? { kind: 'set', slot: 0, item: STEEL }
                    : action === 'remove'
                        ? { kind: 'remove', slot: 0 }
                        : { kind: 'clear' };
            const outcome = editCircuitFilter(TARGET_2, op, inf.items)(before, edit_data);

            // Compute expected next list independently
            let expected_next: ItemRef[] | 'noop';
            if (action === 'clear') {
                expected_next = [];
            } else if (action === 'choose') {
                expected_next = [...expected_shown, STEEL];
            } else if (action === 'replace') {
                expected_next = [...expected_shown];
                expected_next[0] = STEEL;
            } else if (expected_shown.length === 0) {
                expected_next = 'noop';
            } else {
                expected_next = expected_shown.slice(1);
            }

            if (expected_next !== 'noop' && expected_next.length > 5) {
                expect(outcome.kind, label).toBe('refused');
                expect(recordOf(before, 2), label).toEqual(before_rec);
                continue;
            }

            expect(outcome.kind, label).toBe('edited');
            if (outcome.kind !== 'edited') continue;

            const is_noop = expected_next === 'noop'
                || (has_answer && answer.value!.length === expected_next.length
                    && answer.value!.every((item, i) => item.name === expected_next[i].name && item.quality === expected_next[i].quality));
            if (is_noop) {
                expect(outcome.build, label).toBe(before);
            } else {
                const after_rec = recordOf(outcome.build, 2);
                // Blueprint rows, use_filters, and filter_mode are NEVER changed
                expect(after_rec.filters, label).toEqual(before_rec.filters);
                expect(after_rec.use_filters, label).toEqual(before_rec.use_filters);
                expect(after_rec.filter_mode, label).toEqual(before_rec.filter_mode);
                expect(after_rec.circuit_set, label).toEqual({ filters: expected_next });
            }
            // Undo snapshot is byte-for-byte unchanged
            expect(recordOf(before, 2), label).toEqual(before_rec);
        }
    });

    it('keeps ordinary and circuit-set inserters on their own rules together in one Undo step', () => {
        const base = makeBuild([
            { name: 'infinity-chest', position: { x: 0.5, y: 0.5 }, infinity_settings: { filters: [{ index: 1, name: 'stone', quality: 'normal', count: 100, mode: 'at-least' }], remove_unfiltered_items: false } },
            { name: 'stack-inserter', position: { x: 0.5, y: 1.5 }, direction: 0, use_filters: true, filter_mode: 'whitelist', filters: [{ index: 2, name: 'coal', quality: 'rare', comparator: '>=' }, { index: 4, name: 'stone', quality: 'normal', comparator: '=' }] },
            { name: 'steel-chest', position: { x: 0.5, y: 2.5 } },
            { name: 'infinity-chest', position: { x: 4.5, y: 0.5 }, infinity_settings: { filters: [{ index: 1, name: 'stone', quality: 'normal', count: 100, mode: 'at-least' }], remove_unfiltered_items: false } },
            { name: 'stack-inserter', position: { x: 4.5, y: 1.5 }, direction: 0, use_filters: true, filter_mode: 'blacklist', filters: [{ index: 1, name: 'coal', quality: 'rare', comparator: '>=' }, { index: 3, name: 'stone', quality: 'normal', comparator: '=' }] },
            { name: 'steel-chest', position: { x: 4.5, y: 2.5 } },
        ]);
        const before = withCircuits(base, 5, ['filters']);
        const before_snap = structuredClone(recordsIn(before));
        const targets: InserterFilterTarget[] = [{ entity_number: 2, label: 'Inserter 1' }, { entity_number: 5, label: 'Inserter 2' }];
        const circuit = new Map([[5, false]]);

        const added = apply(before, editInserterFilterRows(targets, circuit, { kind: 'add', item: STEEL }));
        expect(recordOf(added, 2).filters).toEqual([
            { index: 2, name: 'coal', quality: 'rare', comparator: '>=' },
            { index: 4, name: 'stone', quality: 'normal', comparator: '=' },
            { index: 1, name: 'steel-plate', quality: 'normal', comparator: '=' },
        ]);
        expect(recordOf(added, 5).filters).toEqual([
            { index: 1, name: 'coal', quality: 'rare', comparator: '>=' },
            { index: 3, name: 'stone', quality: 'normal', comparator: '=' },
        ]);
        expect(recordOf(added, 5).filter_mode).toBe('blacklist');
        expect(recordOf(added, 5).circuit_set).toEqual({ filters: [itemRef('stone'), STEEL] });

        const cleared = apply(added, editInserterFilterRows(targets, circuit, { kind: 'clear_all' }));
        expect(recordOf(cleared, 2)).not.toHaveProperty('filters');
        expect(recordOf(cleared, 2)).not.toHaveProperty('use_filters');
        expect(recordOf(cleared, 2)).not.toHaveProperty('filter_mode');
        expect(recordOf(cleared, 5).filters).toEqual([
            { index: 1, name: 'coal', quality: 'rare', comparator: '>=' },
            { index: 3, name: 'stone', quality: 'normal', comparator: '=' },
        ]);
        expect(recordOf(cleared, 5).circuit_set).toEqual({ filters: [] });

        // Undo snapshot unchanged
        expect(recordsIn(before)).toEqual(before_snap);
    });
});
