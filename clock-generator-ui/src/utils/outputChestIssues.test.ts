import { describe, expect, it } from 'vitest';
import { ChestType, itemRef as fixtureItem } from 'clock-generator/light';
import { outputChestIssues, coverageHandledByChestIssue } from './outputChestIssues';
import type { InserterCoverageIssue } from 'clock-generator/browser';
import { createDefaultConfig, type BeltFormData, type ChestFormData, type InserterFormData } from './configForm/formData';
import { addChest, switchChestType } from './configForm/edits';
import { formDataToConfig } from './configForm/configMapping';
import { buildValidationIssues } from './buildValidation';

const chest = (id: number): ChestFormData => ({ id, _uuid: `chest-${id}`, type: ChestType.BUFFER_CHEST, storage_size: 48, item_filter: { name: "iron-gear-wheel", quality: "normal" } });
const route = (id: number, from: number | null, to: number | null): InserterFormData => ({
    id, _uuid: `inserter-${id}`, stack_size: 16,
    source: from === null ? { type: 'machine', id: 1 } : { type: 'chest', id: from },
    sink: to === null ? { type: 'machine', id: 2 } : { type: 'chest', id: to },
});

it('warns for every finite terminal sink, including legacy chests, using the current row index', () => {
    const chests: ChestFormData[] = [
        { id: 4, _uuid: 'infinite', type: ChestType.INFINITY_CHEST, item_filter: [{ item_name: { name: "iron-gear-wheel", quality: "normal" }, request_count: 1 }] },
        chest(9), { ...chest(7), type: undefined } as unknown as ChestFormData,
    ];
    const matches = outputChestIssues(chests, [route(1, null, 4), route(2, null, 9), route(3, null, 7), route(4, null, 9)], []);
    expect(matches.map(({ chest, index }) => [chest.id, index])).toEqual([[9, 1], [7, 2]]);
});

it('leaves isolated chests, input sources and buffers with a downstream inserter alone', () => {
    expect(outputChestIssues([chest(1), chest(2), chest(3)], [route(1, 2, null), route(2, null, 3), route(3, 3, null)], [])).toEqual([]);
    expect(outputChestIssues([], [], [])).toEqual([]);
});

it('offers the same warning for a terminal chest reached through other containers', () => {
    expect(outputChestIssues([chest(1), chest(2)], [route(1, null, 1), route(2, 1, 2)], []).map(({ chest }) => chest.id)).toEqual([2]);
});

it('the output repair creates a disposal chest while retaining identity, routes and saved buffer settings', () => {
    const before = { ...createDefaultConfig(), chests: [chest(9)], inserters: [route(1, null, 9)] };
    const [{ index }] = outputChestIssues(before.chests, before.inserters, []);
    const after = switchChestType(before, index, ChestType.INFINITY_CHEST, true);
    expect(outputChestIssues(after.chests, after.inserters, [])).toEqual([]);
    expect(after.chests[0]).toMatchObject({ id: 9, _uuid: 'chest-9', item_filter: [], remove_unfiltered_items: true, _chest_settings: { storage_size: 48, buffer_filter: { name: "iron-gear-wheel", quality: "normal" } } });
    expect(switchChestType(after, index, ChestType.BUFFER_CHEST).chests[0]).toMatchObject({ item_filter: { name: "iron-gear-wheel", quality: "normal" }, storage_size: 48 });
    expect(after.inserters).toBe(before.inserters);
    expect(before.chests[0].type).toBe(ChestType.BUFFER_CHEST);
});

it('diagnoses an empty infinity destination without flagging valid stock filters or isolated chests', () => {
    const empty: ChestFormData = { id: 4, _uuid: 'chest-4', type: ChestType.INFINITY_CHEST, item_filter: [], remove_unfiltered_items: false };
    const routes = [route(1, null, 4)];
    expect(outputChestIssues([empty], routes, [])).toEqual([{ kind: 'removal-disabled', chest: empty, index: 0 }]);
    expect(outputChestIssues([{ ...empty, item_filter: [{ item_name: null, request_count: 1 }] }], routes, [])[0].kind).toBe('removal-disabled');
    expect(outputChestIssues([{ ...empty, remove_unfiltered_items: true }], routes, [])).toEqual([]);
    expect(outputChestIssues([{ ...empty, item_filter: [{ item_name: { name: "iron-gear-wheel", quality: "normal" }, request_count: 100 }] }], routes, [])).toEqual([]);
    expect(outputChestIssues([empty], [], [])).toEqual([]);
});

it('replaces only coverage errors that enabling removal on the existing route fixes', () => {
    const empty: ChestFormData = { id: 4, _uuid: 'chest-4', type: ChestType.INFINITY_CHEST, item_filter: [] };
    const routes = [route(1, null, 4)];
    const warnings = outputChestIssues([empty], routes, []);
    const issue: InserterCoverageIssue = { kind: 'missing_output_inserter', machine_id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, item_name: { name: "iron-gear-wheel", quality: "normal" }, fix_options: [] };
    expect(coverageHandledByChestIssue(issue, warnings, routes)).toBe(true);
    expect(coverageHandledByChestIssue({ ...issue, machine_id: 2 }, warnings, routes)).toBe(false);
    expect(coverageHandledByChestIssue({ ...issue, kind: 'missing_input_inserter' }, warnings, routes)).toBe(false);
    expect(coverageHandledByChestIssue(issue, warnings, [{ ...routes[0], filters: [{ name: "copper-plate", quality: "normal" }] }])).toBe(false);
    expect(coverageHandledByChestIssue(issue, outputChestIssues([chest(4)], routes, []), routes)).toBe(false);
});

describe('an empty infinity chest that a belt pickup fills', () => {
    const belt = (id: number, item: string): BeltFormData => ({ id, _uuid: `belt-${id}`, type: 'turbo-transport-belt',
        lanes: [{ ingredient: item ? fixtureItem(item) : null, stack_size: 4 }, { ingredient: item ? fixtureItem(item) : null, stack_size: 4 }] });
    const beltArm = (id: number, from: number, to: number): InserterFormData => ({ id, _uuid: `inserter-${id}`, stack_size: 16,
        source: { type: 'belt', id: from }, sink: { type: 'chest', id: to } });
    const keeps: ChestFormData = { id: 4, _uuid: 'chest-4', type: ChestType.INFINITY_CHEST, item_filter: [], remove_unfiltered_items: false };
    const belts = [belt(1, 'iron-plate'), belt(2, '')];

    it('asks for no removal when a carrying arm fills it and a taker empties it', () => {
        expect(outputChestIssues([keeps], [beltArm(1, 1, 4), route(2, 4, null)], belts)).toEqual([]);
    });

    it('warns that it fills up when nothing takes from it, and asks for no removal', () => {
        expect(outputChestIssues([keeps], [beltArm(1, 1, 4)], belts)).toEqual([{ kind: 'finite', chest: keeps, index: 0 }]);
    });

    it('still asks for removal when only an idle arm or a machine fills it', () => {
        expect(outputChestIssues([keeps], [beltArm(1, 2, 4), route(2, 4, null)], belts)[0]?.kind).toBe('removal-disabled');
        expect(outputChestIssues([keeps], [route(1, null, 4), route(2, 4, null)], belts)[0]?.kind).toBe('removal-disabled');
    });

    it('asks for no removal when the arm\'s filters name only items its belt does not carry: the scope refusal is the one issue', () => {
        const named = { ...beltArm(1, 1, 4), filters: [fixtureItem('copper-plate'), fixtureItem('stone')] };
        const chest_issues = outputChestIssues([keeps], [named, route(2, 4, null)], belts);
        expect(chest_issues.filter(issue => issue.kind === 'removal-disabled')).toEqual([]);
        const says = 'Inserter 1 takes from Belt 1 and drops into Chest 4, which gets no item: the filters of Inserter 1 name copper plate '
            + 'and stone, and Belt 1 carries iron plate. A belt pickup into a chest moves one item, so this build cannot be clocked. '
            + 'Set the filters of Inserter 1 to iron plate only.';
        const blocking = buildValidationIssues({ field_problems: [], coverage: [], chests: [keeps], inserters: [named, route(2, 4, null)],
            machines: [{ id: 1 }], chest_issues, coverageText: () => '', scope_refusal: says, scope_refusal_inserters: [1] })
            .filter(issue => issue.blocks_generation);
        expect(blocking).toHaveLength(1);
        expect(blocking[0]).toMatchObject({ id: 'inserter-scope', text: says });
    });

    it('asks for nothing once the refusal of an arm whose filters give it no item, beside an idle arm, is followed', () => {
        // Inserter 7 whitelists copper plate off empty Belt 2, Inserter 6 has no filters off empty Belt 3, and Inserter 2 takes from the chest
        const idle = [belt(2, ''), belt(3, '')];
        const named = { ...beltArm(7, 2, 4), filters: [fixtureItem('copper-plate')] };
        const arms = [named, beltArm(6, 3, 4), route(2, 4, null)];
        expect(outputChestIssues([keeps], arms, idle)).toEqual([]);
        // the text: Put copper plate on Belt 2, or remove Inserters 6 and 7
        expect(outputChestIssues([keeps], arms, [belt(2, 'copper-plate'), belt(3, '')])).toEqual([]);
        expect(outputChestIssues([keeps], arms.filter(arm => arm.id !== 7 && arm.id !== 6), idle)).toEqual([]);
        // Inserter 7 removed alone, as the text before asked: the panel asks for removal
        expect(outputChestIssues([keeps], arms.filter(arm => arm.id !== 7), idle).map(issue => issue.kind)).toEqual(['removal-disabled']);
    });

    it('treats a chest added in the form, with removal off, as such a chest, and drops its blank row', () => {
        const added = addChest({ ...createDefaultConfig(), chests: [], belts }, ChestType.INFINITY_CHEST);
        const chest = { ...added.chests[0], remove_unfiltered_items: false } as ChestFormData;
        const form = { ...added, chests: [chest], inserters: [beltArm(1, 1, chest.id), route(2, chest.id, null)] };
        expect(outputChestIssues(form.chests, form.inserters, form.belts)).toEqual([]);
        expect(formDataToConfig(form).chests![0]).toMatchObject({ type: ChestType.INFINITY_CHEST, item_filter: [] });
    });
});

describe('an infinity chest that a belt pickup fills and the scope check refuses', () => {
    const lanes = (a: string, b: string): BeltFormData => ({ id: 1, _uuid: 'belt-1', type: 'turbo-transport-belt',
        lanes: [{ ingredient: a ? fixtureItem(a) : null, stack_size: 4 }, { ingredient: b ? fixtureItem(b) : null, stack_size: 4 }] });
    const arm: InserterFormData = { id: 1, _uuid: 'inserter-1', stack_size: 16, source: { type: 'belt', id: 1 }, sink: { type: 'chest', id: 4 } };

    it('gets no fill-up warning with a filter row of zero stock', () => {
        const zero: ChestFormData = { id: 4, _uuid: 'chest-4', type: ChestType.INFINITY_CHEST, item_filter: [{ item_name: { name: "copper-plate", quality: "normal" }, request_count: 0 }], remove_unfiltered_items: false };
        expect(outputChestIssues([zero], [arm], [lanes('iron-plate', 'iron-plate')])).toEqual([]);
    });

    it('gets no fill-up warning, and no removal warning, when two items reach it', () => {
        const empty: ChestFormData = { id: 4, _uuid: 'chest-4', type: ChestType.INFINITY_CHEST, item_filter: [], remove_unfiltered_items: false };
        expect(outputChestIssues([empty], [arm], [lanes('iron-plate', 'copper-plate')])).toEqual([]);
    });
});
