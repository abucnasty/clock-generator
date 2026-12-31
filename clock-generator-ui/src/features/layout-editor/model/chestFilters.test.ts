import * as engine from 'clock-generator/browser';
import type { LayoutBuild } from 'clock-generator/browser';
import { itemRef, placeEntities, type LayoutEdit, type NewEntity } from 'clock-generator/light';
import { describe, expect, it } from 'vitest';
import { cableLayout } from '@/test/layoutBuild';
import { emptyLayoutForm } from '@/utils/configForm/layoutForm';
import {
    chestInfinityRowsOf,
    chestRequestRowsOf,
    chestSlotFilterRowsOf,
    editInfinityRow,
    editRequestRow,
    editSlotFilters,
    rawRecordDisplayOf,
    switchToRequesterEdit,
} from './chestFilters';
import { recordsIn, stateEdit, type StatedRecord } from './statements';

const { edit_data, inputs } = cableLayout(engine);

function makeBuild(entities: NewEntity[]): LayoutBuild {
    const start = emptyLayoutForm(inputs.research)._layout!.build;
    const placed = placeEntities(entities)(start, edit_data);
    if (placed.kind === 'refused') throw new Error(placed.reason);
    return placed.build;
}

function apply(build: LayoutBuild, edit: LayoutEdit): LayoutBuild {
    const out = edit(build, edit_data);
    if (out.kind === 'refused') throw new Error(`${out.code}: ${out.reason}`);
    return out.build;
}

const recordOf = (build: LayoutBuild, entity_number: number): StatedRecord =>
    recordsIn(build).find(record => record.entity_number === entity_number)!;

describe('placed chest filter edits preserve untouched record data byte for byte', () => {
    const requesterRecord = () => makeBuild([{
        name: 'requester-chest',
        position: { x: 1.5, y: 1.5 },
        request_filters: {
            trash_not_requested: true,
            sections: [
                {
                    index: 1,
                    group: 'alpha',
                    multiplier: 2,
                    filters: [
                        { index: 1, name: 'iron-plate', quality: 'normal', comparator: '=', count: 5 },
                        { index: 2, name: 'coal', quality: 'normal', comparator: '=', count: 0 },
                        { index: 3, name: 'calcite', quality: 'normal', comparator: '>=', count: 15 },
                    ],
                },
                {
                    index: 2,
                    active: false,
                    group: 'paused',
                    filters: [
                        { index: 1, name: 'stone', quality: 'normal', comparator: '=', count: 30 },
                    ],
                },
                {
                    index: 3,
                    group: 'beta',
                    filters: [
                        { index: 1, name: 'copper-plate', quality: 'normal', comparator: '=', count: 50 },
                        { index: 2, name: 'iron-plate', quality: 'normal', comparator: '=', count: 20 },
                    ],
                },
            ],
        },
    }]);

    it('reads counted, blocking, duplicate, and truly ignored rows with their exact places', () => {
        const build = requesterRecord();
        const rows = chestRequestRowsOf(build, 1);
        expect(rows.counted).toEqual([
            { place: { section: 0, row: 0 }, item: itemRef('iron-plate') },
            { place: { section: 2, row: 0 }, item: itemRef('copper-plate') },
            { place: { section: 2, row: 1 }, item: itemRef('iron-plate') },
        ]);
        expect(rows.blocking).toEqual([
            { place: { section: 0, row: 2 }, item: 'calcite', quality: 'normal', comparator: '>=', type: 'item', reason: 'inexact' },
        ]);
        expect(rows.has_ignored).toBe(true);
    });

    it.each<[string, LayoutEdit, (before: StatedRecord) => StatedRecord]>([
        [
            'add into first active section',
            editRequestRow(1, { kind: 'add', item: itemRef('steel-plate') }),
            before => {
                const expected = structuredClone(before);
                expected.request_filters!.sections![0].filters = [
                    ...expected.request_filters!.sections![0].filters!,
                    { index: 4, name: 'steel-plate', quality: 'normal', comparator: '=', count: 100 },
                ];
                return expected;
            },
        ],
        [
            'replace row 0 in section 0 keeping its count and index',
            editRequestRow(1, { kind: 'replace', place: { section: 0, row: 0 }, item: itemRef('plastic-bar') }),
            before => {
                const expected = structuredClone(before);
                const filters = [...expected.request_filters!.sections![0].filters!];
                filters[0] = { index: 1, name: 'plastic-bar', quality: 'normal', comparator: '=', count: 5 };
                expected.request_filters!.sections![0].filters = filters;
                return expected;
            },
        ],
        [
            'replace >= blocking row keeping its count and forcing exact comparator =',
            editRequestRow(1, { kind: 'replace', place: { section: 0, row: 2 }, item: itemRef('calcite') }),
            before => {
                const expected = structuredClone(before);
                const filters = [...expected.request_filters!.sections![0].filters!];
                filters[2] = { index: 3, name: 'calcite', quality: 'normal', comparator: '=', count: 15 };
                expected.request_filters!.sections![0].filters = filters;
                return expected;
            },
        ],
        [
            'remove first duplicate iron-plate keeping second duplicate and copper-plate in section 2',
            editRequestRow(1, { kind: 'remove', place: { section: 0, row: 0 } }),
            before => {
                const expected = structuredClone(before);
                expected.request_filters!.sections![0].filters = expected.request_filters!.sections![0].filters!.slice(1);
                return expected;
            },
        ],
        [
            'remove blocking >= row alone',
            editRequestRow(1, { kind: 'remove', place: { section: 0, row: 2 } }),
            before => {
                const expected = structuredClone(before);
                expected.request_filters!.sections![0].filters = expected.request_filters!.sections![0].filters!.slice(0, 2);
                return expected;
            },
        ],
        [
            'remove copper-plate in section 2 keeping section 0 and section 2 iron-plate untouched',
            editRequestRow(1, { kind: 'remove', place: { section: 2, row: 0 } }),
            before => {
                const expected = structuredClone(before);
                expected.request_filters!.sections![2].filters = expected.request_filters!.sections![2].filters!.slice(1);
                return expected;
            },
        ],
    ])('requester edit (%s) changes only that row and Undo restores the exact original record', (_label, edit, expectedOf) => {
        const before_build = requesterRecord();
        const before_rec = structuredClone(recordOf(before_build, 1));
        const after_build = apply(before_build, edit);
        expect(recordOf(after_build, 1)).toEqual(expectedOf(before_rec));
        // Undo model: previous build snapshot is untouched and equals original byte for byte
        expect(recordOf(before_build, 1)).toEqual(before_rec);
    });

    it('removing the last requester row leaves an empty list and keeps trash_not_requested', () => {
        const build = makeBuild([{
            name: 'requester-chest',
            position: { x: 1.5, y: 1.5 },
            request_filters: {
                trash_not_requested: true,
                sections: [{ index: 1, filters: [{ index: 1, name: 'iron-plate', quality: 'normal', comparator: '=', count: 5 }] }],
            },
        }]);
        const after = apply(build, editRequestRow(1, { kind: 'remove', place: { section: 0, row: 0 } }));
        expect(recordOf(after, 1).request_filters).toEqual({
            trash_not_requested: true,
            sections: [{ index: 1, filters: [] }],
        });
    });

    it('adding a request when only an inactive section exists appends a new active section', () => {
        const build = makeBuild([{
            name: 'requester-chest',
            position: { x: 1.5, y: 1.5 },
            request_filters: {
                trash_not_requested: true,
                sections: [{ index: 2, active: false, filters: [{ index: 1, name: 'copper-plate', quality: 'normal', comparator: '=', count: 50 }] }],
            },
        }]);
        const after = apply(build, editRequestRow(1, { kind: 'add', item: itemRef('stone') }));
        expect(recordOf(after, 1).request_filters).toEqual({
            trash_not_requested: true,
            sections: [
                { index: 2, active: false, filters: [{ index: 1, name: 'copper-plate', quality: 'normal', comparator: '=', count: 50 }] },
                { index: 3, filters: [{ index: 1, name: 'stone', quality: 'normal', comparator: '=', count: 100 }] },
            ],
        });
    });

    it('infinity edits keep mode, index, and untouched rows byte for byte and leave empty filters on last remove', () => {
        const build = makeBuild([{
            name: 'infinity-chest',
            position: { x: 1.5, y: 1.5 },
            infinity_settings: {
                remove_unfiltered_items: true,
                filters: [
                    { index: 2, name: 'iron-plate', quality: 'normal', count: 50, mode: 'exactly' },
                    { index: 5, name: 'copper-plate', quality: 'rare', count: 10, mode: 'at-most' },
                ],
            },
        }]);
        expect(chestInfinityRowsOf(build, 1)).toEqual({
            rows: [
                { row: 0, item: itemRef('iron-plate'), count: 50 },
                { row: 1, item: itemRef('copper-plate', 'rare'), count: 10 },
            ],
            ignored: [],
            remove_unfiltered_items: true,
        });
        const replaced = apply(build, editInfinityRow(1, { kind: 'replace', row: 0, item: itemRef('steel-plate'), count: 25 }));
        expect(recordOf(replaced, 1).infinity_settings).toEqual({
            remove_unfiltered_items: true,
            filters: [
                { index: 2, name: 'steel-plate', quality: 'normal', count: 25, mode: 'exactly' },
                { index: 5, name: 'copper-plate', quality: 'rare', count: 10, mode: 'at-most' },
            ],
        });
        const added = apply(build, editInfinityRow(1, { kind: 'add', item: itemRef('coal'), count: 100 }));
        expect(recordOf(added, 1).infinity_settings?.filters).toEqual([
            { index: 2, name: 'iron-plate', quality: 'normal', count: 50, mode: 'exactly' },
            { index: 5, name: 'copper-plate', quality: 'rare', count: 10, mode: 'at-most' },
            { index: 6, name: 'coal', quality: 'normal', count: 100, mode: 'at-least' },
        ]);
        const removed_one = apply(build, editInfinityRow(1, { kind: 'remove', row: 0 }));
        expect(recordOf(removed_one, 1).infinity_settings).toEqual({
            remove_unfiltered_items: true,
            filters: [{ index: 5, name: 'copper-plate', quality: 'rare', count: 10, mode: 'at-most' }],
        });
        const removed_last = apply(removed_one, editInfinityRow(1, { kind: 'remove', row: 0 }));
        expect(recordOf(removed_last, 1).infinity_settings).toEqual({
            remove_unfiltered_items: true,
            filters: [],
        });
    });

    const wagonRecord = () => makeBuild([{
        name: 'cargo-wagon',
        position: { x: 4.5, y: 4.5 },
        orientation: 0,
        inventory: {
            bar: 10,
            filters: [
                { index: 1, name: 'iron-ore', quality: 'rare', comparator: '>=' },
                { index: 2, name: 'coal', quality: 'quality-unknown', comparator: '=' },
                { index: 3, name: 'no-item', quality: 'normal', comparator: '=' },
                { index: 4, name: 'iron-plate', quality: 'normal', comparator: '=' },
                { index: 12, name: 'copper-ore', quality: 'normal', comparator: '=' },
            ],
        },
    }]);

    it('wagon slot filter edits preserve >=, quality-unknown, blocked, behind-limit, and bar byte for byte', () => {
        const before_build = wagonRecord();
        expect(chestSlotFilterRowsOf(before_build, 1)).toEqual({
            counted: [
                { slot: 3, item: itemRef('no-item'), blocked: true },
                { slot: 4, item: itemRef('iron-plate'), blocked: false },
                { slot: 12, item: itemRef('copper-ore'), blocked: false },
            ],
            ignored: [
                { slot: 1, item: 'iron-ore', quality: 'rare', comparator: '>=' },
                { slot: 2, item: 'coal', quality: 'quality-unknown', comparator: '=' },
            ],
        });

        // Remove behind-limit slot 12 alone -> slots 1 (>=), 2 (quality-unknown), 3 (blocked), 4 (exact), bar=10 all stay byte for byte
        const after_rm_12 = apply(before_build, editSlotFilters(1, { remove: [12] }));
        expect(recordOf(after_rm_12, 1).inventory).toEqual({
            bar: 10,
            filters: [
                { index: 1, name: 'iron-ore', quality: 'rare', comparator: '>=' },
                { index: 2, name: 'coal', quality: 'quality-unknown', comparator: '=' },
                { index: 3, name: 'no-item', quality: 'normal', comparator: '=' },
                { index: 4, name: 'iron-plate', quality: 'normal', comparator: '=' },
            ],
        });

        // Add slot 5 alone
        const after_add_5 = apply(before_build, editSlotFilters(1, { set: [{ slot: 5, item: itemRef('stone') }] }));
        expect(recordOf(after_add_5, 1).inventory?.filters).toEqual([
            ...recordOf(before_build, 1).inventory!.filters!,
            { index: 5, name: 'stone', quality: 'normal', comparator: '=' },
        ]);

        // Replace slot 1 (>=) with exact copper-plate -> sets comparator '=' while leaving slots 2,3,4,12 untouched
        const after_replace_1 = apply(before_build, editSlotFilters(1, { set: [{ slot: 1, item: itemRef('copper-plate') }] }));
        expect(recordOf(after_replace_1, 1).inventory?.filters?.[0]).toEqual({
            index: 1, name: 'copper-plate', quality: 'normal', comparator: '=',
        });
        expect(recordOf(after_replace_1, 1).inventory?.filters?.slice(1)).toEqual(
            recordOf(before_build, 1).inventory!.filters!.slice(1),
        );

        // Removing all counted filters (slots 3, 4, 12) keeps slots 1 (>=) and 2 (quality-unknown) byte for byte
        const after_clear_counted = apply(before_build, editSlotFilters(1, { remove: [3, 4, 12] }));
        expect(recordOf(after_clear_counted, 1).inventory).toEqual({
            bar: 10,
            filters: [
                { index: 1, name: 'iron-ore', quality: 'rare', comparator: '>=' },
                { index: 2, name: 'coal', quality: 'quality-unknown', comparator: '=' },
            ],
        });

        // Removing the last filter on a wagon with only one filter leaves filters: [] and keeps bar
        const single = makeBuild([{
            name: 'cargo-wagon',
            position: { x: 4.5, y: 4.5 },
            orientation: 0,
            inventory: { bar: 10, filters: [{ index: 12, name: 'copper-ore', quality: 'normal', comparator: '=' }] },
        }]);
        const after_last = apply(single, editSlotFilters(1, { remove: [12] }));
        expect(recordOf(after_last, 1).inventory).toEqual({ bar: 10, filters: [] });
    });

    it('switchToRequesterEdit preserves existing saved requests and adds only a missing inferred item in one step', () => {
        const req_build = makeBuild([{
            name: 'requester-chest',
            position: { x: 1.5, y: 1.5 },
            request_filters: {
                trash_not_requested: true,
                sections: [
                    { index: 1, group: 'saved', filters: [{ index: 1, name: 'copper-plate', quality: 'normal', comparator: '=', count: 50 }] },
                ],
            },
        }]);
        const build = apply(req_build, stateEdit([1], { prototype: 'steel-chest' }));
        const with_added = apply(build, switchToRequesterEdit(1, itemRef('iron-plate')));
        expect(recordOf(with_added, 1)).toMatchObject({
            prototype: 'requester-chest',
            request_filters: {
                trash_not_requested: true,
                sections: [
                    {
                        index: 1,
                        group: 'saved',
                        filters: [
                            { index: 1, name: 'copper-plate', quality: 'normal', comparator: '=', count: 50 },
                            { index: 2, name: 'iron-plate', quality: 'normal', comparator: '=', count: 100 },
                        ],
                    },
                ],
            },
        });
        // Switching when the inferred item is already present does not duplicate it
        const no_dup = apply(build, switchToRequesterEdit(1, itemRef('copper-plate')));
        expect(recordOf(no_dup, 1).request_filters).toEqual(recordOf(build, 1).request_filters);
    });

    it('separates undecodable infinity rows and exposes unknown stored texts without throwing', () => {
        const build = makeBuild([{
            name: 'infinity-chest',
            position: { x: 1.5, y: 1.5 },
            quality: 'mod-quality',
            infinity_settings: {
                remove_unfiltered_items: false,
                filters: [
                    { index: 1, name: 'iron-plate', quality: 'quality-unknown', count: 10, mode: 'at-least' },
                    { index: 2, name: 'copper-plate', quality: 'normal', count: 50, mode: 'at-least' },
                ],
            },
        }]);
        expect(chestInfinityRowsOf(build, 1)).toEqual({
            rows: [{ row: 1, item: itemRef('copper-plate'), count: 50 }],
            ignored: [{ row: 0, item: 'iron-plate', quality: 'quality-unknown', count: 10 }],
            remove_unfiltered_items: false,
        });
        expect(rawRecordDisplayOf(build, 1).unknown_quality).toBe('mod-quality');
        // Editing the valid row leaves the undecodable row untouched byte for byte
        const after = apply(build, editInfinityRow(1, { kind: 'replace', row: 1, item: itemRef('stone'), count: 20 }));
        expect(recordOf(after, 1).infinity_settings?.filters).toEqual([
            { index: 1, name: 'iron-plate', quality: 'quality-unknown', count: 10, mode: 'at-least' },
            { index: 2, name: 'stone', quality: 'normal', count: 20, mode: 'at-least' },
        ]);
    });

    it('rawRecordDisplayOf reports unknown recipe_quality, ore, and contents without throwing', () => {
        const base = makeBuild([
            { name: 'rocket-silo', position: { x: 4.5, y: 4.5 }, recipe_quality: 'mod-quality' },
            { name: 'electric-mining-drill', position: { x: 14.5, y: 4.5 }, direction: 8 },
            { name: 'cargo-wagon', position: { x: 24.5, y: 4.5 }, orientation: 0 },
        ]);
        const patched = structuredClone(base) as unknown as {
            entities: Record<string, unknown>[];
        };
        patched.entities[1].ore = { name: 'iron-ore', quality: 'mod-quality' };
        patched.entities[2].contents = [{ slot: 1, item: { name: 'iron-plate', quality: 'quality-unknown' }, count: 5 }];
        const build = patched as unknown as LayoutBuild;

        expect(rawRecordDisplayOf(build, 1).unknown_recipe_quality).toBe('mod-quality');
        expect(rawRecordDisplayOf(build, 2).unknown_ore).toEqual({ name: 'iron-ore', quality: 'mod-quality' });
        expect(rawRecordDisplayOf(build, 3).unknown_contents).toEqual([{ slot: 1, name: 'iron-plate', quality: 'quality-unknown', count: 5 }]);
    });
});
