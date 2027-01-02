import type { ImportSelections, ImportList } from 'clock-generator/light';
import { itemRef as fixtureItem, type ItemRef } from "clock-generator/light";
import { describe, expect, it } from 'vitest';
import { sideLoadedDrops } from 'clock-generator/browser';
import { Option } from 'clock-generator/light';
import { belt, bufferChest, drill as formDrill, infinityChest, inserter as formInserter, machine as formMachine } from '../test/fixtures';
import type { PastedEntities } from '../worker/types';
import { buildValidationIssues } from './buildValidation';
import { formDataToConfig } from './configForm/configMapping';
import { createDefaultConfig, type ConfigFormData } from './configForm/formData';
import { applyPaste, pastePreview } from './pastePreview';
import { pasteBlockers, type PasteState } from './pasteBlockers';
import { maximumTargetNote, NO_TARGET_NOTE, replacesTargetNote, targetRowCaption, targetRowLabel, targetToFill } from './pasteTarget';

const none: ImportSelections = { target: false, machines: false, drills: false, inserters: false, belts: false, chests: false };
const all: ImportSelections = { target: true, machines: true, drills: true, inserters: true, belts: true, chests: true };
const empty = (): PastedEntities => ({ machines: [], drills: [], inserters: [], belts: [], chests: [], guidance: Option.none, suggested_target: Option.none });
const current = (): ConfigFormData => ({ ...createDefaultConfig(), machines: [], inserters: [], chests: [], belts: [] });
// pasted rows, which have no `_uuid` yet
const machine = (id: number) => ({ id, recipe: fixtureItem('iron-gear-wheel'), productivity: 0, crafting_speed: 1 });
const inserter = (id: number, type: 'machine' | 'belt' | 'chest', source = 1, sink = 1) => ({ id, source: { type, id: source }, sink: { type, id: sink } });
const drill = (id: number, target = 1) => ({ id, type: 'electric-mining-drill' as const, mined_item_name: fixtureItem("iron-ore"), speed_bonus: 0, productivity: 0, target: { type: 'machine' as const, id: target } });

/** Per endpoint type: its category and its row 1, in the form or in a paste (whose `_uuid` the preview never reads) */
const endpoints = [['machine', 'machines', formMachine(1, { recipe: null })], ['belt', 'belts', belt(1)], ['chest', 'chests', bufferChest(1)]] as const;

describe('selective Paste preview', () => {
    it('refuses to reuse imported drop geometry across a category replacement while allowing a complete related import', () => {
        const form = current(), incoming = empty();
        form.inserters = [formInserter(3, { sink: { type: 'belt', id: 1, drop: { lane: 1, position: 0.5 } } })];
        incoming.belts = [{ id: 1, type: 'fast-transport-belt', lanes: [{ ingredient: fixtureItem("iron-plate"), stack_size: 4 }, { ingredient: null, stack_size: 4 }] }];
        expect(pastePreview(form, incoming, { ...none, belts: true }).geometry_problem).toContain('Inserter 3');
        expect(pastePreview(form, incoming, none).geometry_problem).toBeNull();
        incoming.inserters = [{ id: 3, source: { type: 'machine', id: 1 }, sink: { type: 'belt', id: 1, drop: { lane: 1, position: 0.75 } } }];
        incoming.machines = [machine(1)];
        expect(pastePreview(form, incoming, { ...none, machines: true, inserters: true, belts: true }).geometry_problem).toBeNull();
    });
    it('counts the incomplete raw destination and actual result independently of exportability', () => {
        const form = current(), incoming = empty();
        form.machines = [1, 2, 3, 4].map(id => formMachine(id, { recipe: null })); incoming.machines = [machine(1), machine(2)];
        const result = pastePreview(form, incoming, { ...none, machines: true });
        expect(result.counts.map(row => row.category)).toEqual(['machines', 'drills', 'inserters', 'belts', 'chests']);
        expect(result.counts[0]).toEqual({ category: 'machines', current: 4, incoming: 2, result: 2, replacing: true });
        expect(form.setpoint.item).toBe(null);
        expect(pastePreview(form, incoming, none).counts[0]).toMatchObject({ current: 4, incoming: 2, result: 4, replacing: false });
    });
    it('empties a selected category the paste has no rows of, and leaves one that neither build has', () => {
        const form = current(); form.inserters = [formInserter(1)];
        const preview = pastePreview(form, empty(), all);
        expect(preview.counts.find(row => row.category === 'inserters')).toMatchObject({ replacing: true, result: 0 });
        expect(preview.counts.find(row => row.category === 'drills')).toMatchObject({ current: 0, result: 0, replacing: false });
        expect(preview.crossings).toEqual([]);
    });
    it('checks crossings for replacements, retained categories and drill destinations', () => {
        for (const [type, category, row] of endpoints) {
            const form = { ...current(), [category]: [row] }, incoming = { ...empty(), inserters: [inserter(2, type, 1, 99)] };
            expect(pastePreview(form, incoming, { ...none, inserters: true }).crossings).toEqual([
                { owner_type: 'inserter', owner_id: 2, slot: 'source', endpoint_type: type, endpoint_id: 1, direction: 'incoming-to-retained', destination_exists: true },
                { owner_type: 'inserter', owner_id: 2, slot: 'sink', endpoint_type: type, endpoint_id: 99, direction: 'incoming-to-retained', destination_exists: false },
            ]);
        }

        for (const [type, category, row] of endpoints) {
            const form = { ...current(), inserters: [formInserter(1, { source: { type, id: 1 }, sink: { type, id: 99 } })] }, incoming = { ...empty(), [category]: [row] };
            const warnings = pastePreview(form, incoming, { ...none, [category]: true }).crossings;
            expect(warnings.map(warning => warning.direction)).toEqual(['retained-to-replaced', 'retained-to-replaced']);
            expect(warnings.map(warning => warning.destination_exists)).toEqual([true, false]);
        }

        const form = current(), incoming = empty(); incoming.drills = [drill(2), drill(1, 0)];
        expect(pastePreview(form, incoming, { ...none, drills: true }).crossings).toEqual([
            { owner_type: 'drill', owner_id: 2, slot: 'target', endpoint_type: 'machine', endpoint_id: 1, direction: 'incoming-to-retained', destination_exists: false },
        ]);
        form.drills = { configs: [formDrill(1)] }; incoming.machines = [machine(1)];
        expect(pastePreview(form, incoming, { ...none, machines: true }).crossings[0]).toMatchObject({ owner_type: 'drill', direction: 'retained-to-replaced', destination_exists: true });
    });
    it('uses the existing import adapter’s index fallback for an incoming inserter without an id', () => {
        const incoming = empty(), form = current();
        incoming.inserters = [{ source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 0 } }];
        expect(pastePreview(form, incoming, { ...none, inserters: true }).crossings[0]).toMatchObject({ owner_id: 1, slot: 'source' });
    });
    it('orders by dialog owner category, id and source before sink, without mutating inputs', () => {
        const form = current(), incoming = empty(); incoming.inserters = [inserter(3, 'machine'), inserter(1, 'machine')]; incoming.drills = [drill(2), drill(1)];
        const before = structuredClone({ form, incoming });
        const warnings = pastePreview(form, incoming, { ...none, inserters: true, drills: true }).crossings;
        expect(warnings.map(warning => `${warning.owner_type}:${warning.owner_id}:${warning.slot}`)).toEqual(['drill:1:target', 'drill:2:target', 'inserter:1:source', 'inserter:1:sink', 'inserter:3:source', 'inserter:3:sink']);
        expect({ form, incoming }).toEqual(before);
    });
    it('has no crossings when all related categories replace or all are retained', () => {
        const form = current(), incoming = empty(); incoming.machines = [machine(1)]; incoming.inserters = [inserter(1, 'machine')]; incoming.drills = [drill(1)];
        expect(pastePreview(form, incoming, { ...none, machines: true, inserters: true, drills: true }).crossings).toEqual([]);
        expect(pastePreview(form, incoming, none).crossings).toEqual([]);
    });
});

describe('atomic selective Paste', () => {
    it('replaces selected lists by none where the paste has no rows, preserving unselected raw rows', () => {
        const form = { ...current(), machines: [formMachine(1)], inserters: [formInserter(1)], belts: [belt(4)],
            chests: [bufferChest(75)], drills: { configs: [formDrill(1)] } };
        const selections = { ...all, belts: false, target: false };
        const preview = pastePreview(form, empty(), selections);
        expect(preview.counts.filter(row => row.replacing).map(row => [row.category, row.result])).toEqual([
            ['machines', 0], ['drills', 0], ['inserters', 0], ['chests', 0],
        ]);
        const next = applyPaste(form, empty(), selections);
        expect(next.machines).toEqual([]); expect(next.inserters).toEqual([]); expect(next.chests).toEqual([]);
        expect(next.drills?.configs).toEqual([]);
        expect(next.belts).toBe(form.belts); expect(next.setpoint).toBe(form.setpoint);
        expect(form.chests[0].id).toBe(75);
    });

    const categories: ImportList[] = ['machines', 'drills', 'inserters', 'belts', 'chests'];
    const populated = (): PastedEntities => ({
        ...empty(),
        machines: [{ ...machine(7), fuel: fixtureItem("coal") }],
        drills: [drill(8, 7)],
        inserters: [{ source: { type: 'machine', id: 7 }, sink: { type: 'belt', id: 9, drop: { lane: 2, position: 0.75 } },
            prototype: 'bulk-inserter', quality: 'rare', filters: [fixtureItem("iron-plate")] }, inserter(12, 'machine')],
        belts: [{ id: 9, type: 'fast-transport-belt', strategy: 'export', lanes: [{ ingredient: fixtureItem("iron-plate"), stack_size: 4, consumption_per_second: 2 }, { ingredient: fixtureItem("iron-plate"), stack_size: 4 }] }],
        chests: [{ id: 10, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true }],
    });
    const rows = (form: ConfigFormData, category: ImportList) => category === 'drills' ? form.drills?.configs ?? [] : form[category];

    it('matches the preview replacement policy for every category selection without mutating the raw destination', () => {
        const incoming = populated(), form: ConfigFormData = {
            ...current(), machines: [formMachine(1, { recipe: null })], inserters: [formInserter(2, { overrides: { enable_control: { mode: 'ALWAYS' } } })],
            belts: [belt(4, { lanes: [{ ingredient: null, stack_size: 1 }, { ingredient: null, stack_size: 1 }] })], drills: { configs: [formDrill(3)] },
            chests: [infinityChest(5, { _chest_settings: { buffer_filter: fixtureItem("coal"), storage_size: 2 } })],
            setpoint: { item: null, copies: 0, items_per_second: 0 }, overrides: { kick_start_items: 3 },
        };
        const before = structuredClone({ form, incoming });
        for (let mask = 0; mask < 32; mask++) {
            const selections = { ...none };
            categories.forEach((category, index) => { selections[category] = (mask & (1 << index)) !== 0; });
            const next = applyPaste(form, incoming, selections);
            for (const count of pastePreview(form, incoming, selections).counts) {
                expect(rows(next, count.category)).toHaveLength(count.result);
                if (count.replacing) expect(rows(next, count.category)).not.toBe(rows(form, count.category));
                else expect(rows(next, count.category)).toBe(rows(form, count.category));
            }
            expect(next.setpoint).toBe(form.setpoint);
            expect(next.overrides).toBe(form.overrides);
        }
        expect({ form, incoming }).toEqual(before);
    });

    it('assigns fresh unique UUIDs and fallback inserter IDs while preserving imported settings and geometry', () => {
        const incoming = populated();
        const selections = { ...all, target: false };
        const next = applyPaste(current(), incoming, selections);
        const uuids = categories.flatMap(category => rows(next, category).map(row => row._uuid));
        expect(uuids.every(uuid => typeof uuid === 'string' && uuid.length > 0)).toBe(true);
        expect(new Set(uuids).size).toBe(uuids.length);
        expect(next.inserters.map(row => row.id)).toEqual([1, 12]);
        expect(next.inserters[0]).toMatchObject(incoming.inserters[0]);
        expect(next.machines[0]).toMatchObject(incoming.machines[0]);
        expect(next.belts[0]).toMatchObject(incoming.belts[0]);
        expect(next.chests[0]).toMatchObject(incoming.chests[0]);
        expect(next.drills!.configs[0]).toMatchObject(incoming.drills[0]);
        const again = applyPaste(current(), incoming, selections);
        expect(again.inserters[0]._uuid).not.toBe(next.inserters[0]._uuid);
    });

    it('empties selected categories the paste has no rows of, and does not create absent drills', () => {
        const form = { ...current(), inserters: [formInserter(1)], chests: [bufferChest(1)] };
        const next = applyPaste(form, empty(), all);
        for (const category of categories) {
            if (category !== 'drills') expect(next[category]).toEqual([]);
        }
        expect(next).not.toHaveProperty('drills');
        expect(next.setpoint).toBe(form.setpoint);
    });

    it('replaces Target Output only when both selected and supplied', () => {
        const form = current(), target = { item: fixtureItem("iron-plate"), copies: 2, items_per_second: 10 };
        expect(applyPaste(form, empty(), none, target).setpoint).toBe(form.setpoint);
        expect(applyPaste(form, empty(), { ...none, target: true }).setpoint).toBe(form.setpoint);
        expect(applyPaste(form, empty(), { ...none, target: true }, target).setpoint).toBe(target);
    });

    it("takes each imported drill's own productivity, and keeps the drills when they are not replaced", () => {
        const form = current(), incoming = populated();
        incoming.drills = [{ ...drill(8, 7), productivity: 490 }];
        form.drills = { configs: [formDrill(1, { productivity: 120 })] };
        expect(applyPaste(form, incoming, { ...none, drills: true }).drills?.configs.map(row => row.productivity)).toEqual([490]);
        expect(applyPaste(form, incoming, none).drills).toBe(form.drills);
        expect(applyPaste(form, empty(), { ...none, drills: true }).drills).toEqual({ configs: [] });
    });
});

it('retains an exact rate unless the suggested numeric setpoint is selected', () => {
    const form = current();
    form.setpoint = { item: fixtureItem("iron-gear-wheel"), items_per_second: { numerator: 16, denominator: 7 }, copies: 2.25 };
    const suggested = { item: fixtureItem("iron-gear-wheel"), items_per_second: 2.5, copies: 1 };
    expect(applyPaste(form, empty(), none, suggested).setpoint).toEqual(form.setpoint);
    expect(applyPaste(form, empty(), { ...none, target: true }, suggested).setpoint).toEqual(suggested);
});

const bonuses = { mining_drill_productivity_bonus: 100, inserter_stack_size_bonus: 3, bulk_inserter_capacity_bonus: 11, belt_stack_size_bonus: 3, recipes: {} };
const research = {
    profile: 'Mine', template: null, bonuses,
    base: { machines: [{ id: 1, recipe: '', productivity: 0 }, { id: 2, recipe: '', productivity: 0 }], drills: [{ id: 1, productivity: 0 }],
        silos: [], inserters: [{ id: 1 }, { id: 2, stack_size: 3 }], belts: [{ id: 1 }] },
};

describe('a pasted blueprint', () => {
    const pasted = (): PastedEntities => ({ ...empty(), machines: [machine(1), machine(2)], drills: [drill(1)], inserters: [inserter(1, 'machine'), inserter(2, 'machine')],
        belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: fixtureItem("iron-plate"), stack_size: 4 }, { ingredient: null, stack_size: 4 }] }] });

    it('writes its research block, the step between copies and the machines as the blueprint\'s', () => {
        const next = applyPaste(current(), pasted(), all, { item: fixtureItem("iron-gear-wheel"), items_per_second: 2, copies: 3 }, { research, copy_offset: { x: 0, y: 7 } });
        expect(next.research).toEqual(research);
        expect(next.setpoint).toEqual({ item: fixtureItem("iron-gear-wheel"), items_per_second: 2, copies: 3, copy_offset: { x: 0, y: 7 } });
        expect(next.machines.map(row => row._prototype_source)).toEqual([undefined, undefined]);
        const named = applyPaste(current(), { ...pasted(), machines: [{ ...machine(1), prototype: 'assembling-machine-3' }] }, all, undefined, { research, copy_offset: null });
        expect(named.machines[0]._prototype_source).toBe('blueprint');
        expect(named.setpoint).toEqual(current().setpoint);
    });

    it('names in the base only the rows it writes, so a later profile leaves the rows the user kept as they are', () => {
        const form = current();
        form.inserters = [formInserter(1), formInserter(2)];
        const next = applyPaste(form, pasted(), { ...all, inserters: false }, undefined, { research, copy_offset: null });
        expect(next.inserters).toBe(form.inserters);
        expect(next.research!.base).toEqual({ ...research.base, inserters: [] });
        // rows a simplification took out are not named
        const fewer = applyPaste(current(), { ...pasted(), machines: [machine(2)] }, all, undefined, { research, copy_offset: null });
        expect(fewer.research!.base.machines).toEqual([{ id: 2, recipe: '', productivity: 0 }]);
    });

    it('writes no block where it writes none of the rows research gives a value', () => {
        const form = { ...current(), research };
        const next = applyPaste(form, pasted(), { ...none, target: true }, { item: fixtureItem("iron-gear-wheel"), items_per_second: 2, copies: 1 }, { research: { ...research, profile: 'Other' }, copy_offset: null });
        expect(next.research).toBe(research);
    });

    it('writes no block for a paste of the Sidecar mod', () => {
        expect(applyPaste(current(), pasted(), all)).not.toHaveProperty('research');
    });

    it('takes the block off a build made from a blueprint when the paste of the Sidecar mod replaces its rows', () => {
        const form = { ...current(), research };
        expect(applyPaste(form, pasted(), all)).not.toHaveProperty('research');
        expect(applyPaste(form, pasted(), { ...none, inserters: true })).not.toHaveProperty('research');
        // a paste that replaces none of the rows leaves the rows, and the block that describes them
        expect(applyPaste(form, pasted(), { ...none, target: true }, { item: fixtureItem("iron-gear-wheel"), items_per_second: 2, copies: 1 }).research).toBe(research);
        expect(applyPaste(form, empty(), all).research).toBe(research);
    });

    it('leaves no step between copies of the build it replaces when the blueprint has one copy', () => {
        const form = current();
        form.setpoint = { item: fixtureItem("iron-gear-wheel"), items_per_second: 2, copies: 3, copy_offset: { x: 0, y: 7 } };
        // the setpoint is kept (not selected), and the blueprint gives no step
        const single = applyPaste(form, pasted(), { ...all, target: false }, undefined, { research, copy_offset: null });
        expect(single.setpoint).toEqual({ item: fixtureItem("iron-gear-wheel"), items_per_second: 2, copies: 3 });
        expect(form.setpoint.copy_offset).toEqual({ x: 0, y: 7 });
        // a blueprint with a step gives its own
        const several = applyPaste(form, pasted(), { ...all, target: false }, undefined, { research, copy_offset: { x: 4, y: 0 } });
        expect(several.setpoint.copy_offset).toEqual({ x: 4, y: 0 });
        // the paste of the Sidecar mod keeps the setpoint as it is
        expect(applyPaste(form, pasted(), { ...all, target: false }).setpoint).toBe(form.setpoint);
    });
});

describe('the output lines on Apply', () => {
    // a graph of one drop onto one line that ends in a loader: config belt 1, lane 1
    const graph = () => ({
        lines: [{ id: '1/2', length: 256, end: 'loader' as const, entity: 1, line: 2 }],
        side_loads: [], splitters: [],
        drops: [{ inserter: 1, copy: 1, entity: 8, line: '1/2', spot: 128 }],
        terminal_lanes: [{ line: '1/2', belt: 1, lane: 1, physical: 2 as const }],
        copies: 1, fallbacks: [],
    });
    const iron_belt: PastedEntities['belts'][number] = { id: 1, type: 'turbo-transport-belt', strategy: 'export', lanes: [{ ingredient: fixtureItem("iron-plate"), stack_size: 4 }, { ingredient: null, stack_size: 4 }] };
    const pasted = (): PastedEntities => ({ ...empty(), inserters: [inserter(1, 'chest')], belts: [iron_belt], output_lines: graph(), output_lines_item: fixtureItem("iron-plate") });
    const iron = { item: fixtureItem("iron-plate"), items_per_second: 15, copies: 1 };
    const hand_section = { side_belts: [] } as unknown as ConfigFormData['output_belt'];
    const formWith = (lines?: ConfigFormData['output_lines']): ConfigFormData => ({
        ...current(), setpoint: { ...current().setpoint, ...iron }, inserters: [formInserter(1)], belts: [belt(1, { lanes: [{ ingredient: fixtureItem("iron-plate"), stack_size: 4 }, { ingredient: null, stack_size: 4 }] })],
        ...(lines !== undefined && { output_lines: lines }), output_belt: hand_section,
    });

    it('replacing inserters and belts clears both old sections and attaches the incoming graph at its item and copies', () => {
        const next = applyPaste(formWith({ fallbacks: [{ inserter: 9, copy: 1, entity: null, rule: 'drop-no-rule', reason: 'old' }] }), pasted(), { ...none, inserters: true, belts: true });
        expect(next.output_lines).toEqual(graph());
        expect(next.output_belt).toBeUndefined();
    });

    it('refuses the incoming graph where its item is not the setpoint item: its drops are fallbacks with the reason', () => {
        const next = applyPaste(formWith(), pasted(), { ...all }, { ...iron, item: fixtureItem("copper-plate") });
        expect(next.output_lines).toEqual({ fallbacks: [{ inserter: 1, copy: 1, entity: 8, rule: 'graph-refused',
            cause: 'item-mismatch', reason: 'The output lines are not applied: the output lines carry iron-plate, and the setpoint item is copper-plate.' }] });
    });

    it('refuses the incoming graph at copies other than the import\'s', () => {
        const next = applyPaste(formWith(), pasted(), { ...all }, { ...iron, copies: 3 });
        expect(next.output_lines).toMatchObject({ fallbacks: [{ inserter: 1, rule: 'graph-refused', cause: 'copies-mismatch', reason: expect.stringMatching(/hold 1 copy .*asks for 3/) }] });
    });

    it('refuses the incoming graph where Apply keeps the current belts, and attaches none where it keeps the inserters', () => {
        expect(applyPaste(formWith(), pasted(), { ...none, inserters: true }).output_lines).toMatchObject({ fallbacks: [{ rule: 'graph-refused' }] });
        const belts_only = applyPaste(formWith(graph()), pasted(), { ...none, belts: true });
        expect(belts_only.output_lines).toBeUndefined();
        expect(belts_only.output_belt).toBeUndefined();
    });

    it('keeps the old sections where Apply keeps inserters and belts', () => {
        const next = applyPaste(formWith(graph()), pasted(), { ...none, machines: true });
        expect(next.output_lines).toEqual(graph());
        expect(next.output_belt).toBe(hand_section);
        expect(applyPaste(formWith(), pasted(), { ...none, machines: true }).output_belt).toBe(hand_section);
    });

    it('a target-only Apply to another item removes the saved graph with its reason, and to the same item keeps it', () => {
        const other = applyPaste(formWith(graph()), empty(), { ...none, target: true }, { ...iron, item: fixtureItem("copper-plate") });
        expect(other.output_lines).toEqual({ fallbacks: [{ inserter: 1, copy: 1, entity: 8, rule: 'graph-refused',
            cause: 'item-mismatch', reason: 'The output lines are not applied: the output lines carry iron-plate, and the setpoint item is copper-plate.' }] });
        expect(applyPaste(formWith(graph()), empty(), { ...none, target: true }, { ...iron, items_per_second: 30 }).output_lines).toEqual(graph());
        const fallbacks = { fallbacks: [{ inserter: 1, copy: 1, entity: 8, rule: 'drop-no-rule' as const, reason: 'kept' }] };
        expect(applyPaste(formWith(fallbacks), empty(), { ...none, target: true }, { ...iron, item: fixtureItem("copper-plate") }).output_lines).toEqual(fallbacks);
    });


    const markedDrop = (id: number): PastedEntities['inserters'][number] => ({ id, source: { type: 'chest', id: 1 },
        sink: { type: 'belt', id: 1, drop_capture: { status: 'side-loaded', tiles: 2 } } });
    const markedRow = (id: number) => formInserter(id, { sink: markedDrop(id).sink });

    const dropWarning = (form: ConfigFormData) => buildValidationIssues({
        field_problems: [], coverage: [], chests: [], inserters: [], machines: [], chest_issues: [], coverageText: () => '',
        side_loaded_drops: sideLoadedDrops(formDataToConfig(form)),
    }).find(issue => issue.id === 'side-loaded-drop');
    const legacy_warning = { text: 'Drops onto a belt that side-loads', severity: 'warning' };

    it.each<['target' | 'machines', string, PastedEntities]>([
        ['target', 'empty', empty()],
        ['machines', 'empty', { ...empty(), machines: [machine(1)] }],
        ['target', 'blueprint', pasted()],
        ['machines', 'blueprint', { ...pasted(), machines: [machine(1)] }],
    ])('keeps the hand-config side-drop warning when Apply replaces %s from %s', (category, _source, incoming) => {
        const next = applyPaste({ ...formWith(), inserters: [markedRow(1)] },
            incoming, { ...none, [category]: true }, { ...iron, items_per_second: 30 });
        expect({ outputBelt: next.output_belt, outputLines: next.output_lines, warning: dropWarning(next) }).toEqual({
            outputBelt: hand_section, outputLines: undefined, warning: expect.objectContaining(legacy_warning),
        });
        expect(next.output_belt).toBe(hand_section);
    });

    it.each([
        ['a form without output lines', undefined],
        ['a form with a saved graph', graph()],
    ] as const)('keeps the Sidecar side-drop warning when importing into %s', (_name, lines) => {
        const next = applyPaste(formWith(lines), { ...empty(), inserters: [markedDrop(2)], belts: [iron_belt] }, all);
        expect({ outputLines: next.output_lines, warning: dropWarning(next) }).toEqual({
            outputLines: undefined, warning: expect.objectContaining(legacy_warning),
        });
    });

    it.each(['side-load first', 'output lines first'])('shows the side-load warning for a blueprint with %s', order => {
        const blueprint = { research, copy_offset: null };
        const side_load = { ...empty(), inserters: [markedDrop(1)], belts: [iron_belt] };
        const applyBlueprint = (form: ConfigFormData, part: PastedEntities) => applyPaste(form, part, all, iron, blueprint);
        let form = formWith();
        if (order === 'output lines first') form = applyBlueprint(form, pasted());
        form = applyBlueprint(form, side_load);
        expect(form.output_lines).toBeUndefined();
        expect(dropWarning(form)).toMatchObject(legacy_warning);
        if (order === 'side-load first') {
            form = applyBlueprint(form, pasted());
            expect(form.output_lines).toEqual(graph());
            expect(dropWarning(form)).toBeUndefined();
        }
    });

    it.each(['belts', 'target', 'machines'] as const)('writes fallbacks for all final marks when a partial Apply replaces %s', category => {
        const next = applyPaste({ ...formWith(graph()), inserters: [markedRow(1), markedRow(2)] },
            { ...pasted(), machines: [machine(1)] }, { ...none, [category]: true }, { ...iron, item: fixtureItem("copper-plate") });
        expect(next.output_lines?.fallbacks).toEqual((category === 'machines' ? [2] : [1, 2]).map(id => expect.objectContaining({ inserter: id, copy: 1,
            rule: 'graph-refused', cause: { belts: 'belts-replaced', target: 'item-mismatch', machines: 'unmapped-drop' }[category] })));
    });

    it('keeps the replacement graph and states a fallback for a mark the graph does not name', () => {
        const next = applyPaste(formWith(), { ...pasted(), inserters: [...pasted().inserters, markedDrop(2)] }, { ...all });
        expect(next.output_lines).toMatchObject({ drops: graph().drops, fallbacks: [{ inserter: 2, copy: 1, rule: 'graph-refused', cause: 'unmapped-drop' }] });
    });

    it('never removes or restores a mark on the rows', () => {
        const marked = { id: 1, source: { type: 'chest' as const, id: 1 }, sink: { type: 'belt' as const, id: 1, drop_capture: { status: 'side-loaded' as const, tiles: 2 } } };
        const next = applyPaste(formWith(), { ...pasted(), inserters: [marked] }, { ...all }, { ...iron, item: fixtureItem("copper-plate") });
        expect(next.inserters[0].sink).toMatchObject({ drop_capture: { status: 'side-loaded', tiles: 2 } });
    });
});

const crossing = { owner_type: 'inserter', owner_id: 1, slot: 'source', endpoint_type: 'machine', endpoint_id: 1, direction: 'incoming-to-retained', destination_exists: false };
const state = (more: Partial<PasteState> = {}): PasteState => ({
    preview: { counts: [{ replacing: true, incoming: 1 }], crossings: [], geometry_problem: null }, writes_setpoint: false, blueprint: { questions: 0, failed: false, asking: false }, acknowledged: false, ...more,
});

describe('the causes that keep Import off', () => {
    it('gives the crossing of a split\'s candidate where the paste\'s own preview has none', () => {
        const candidate = { counts: [{ replacing: true, incoming: 1 }], crossings: [crossing], geometry_problem: null };
        expect(pasteBlockers(state()).map(cause => cause.code)).toEqual([]);
        expect(pasteBlockers(state({ preview: candidate })).map(cause => cause.code)).toEqual(['crossings']);
        expect(pasteBlockers(state({ preview: candidate, acknowledged: true }))).toEqual([]);
    });

    it('names each entity by its number in the picture and links to it by its number in the blueprint', () => {
        const causes = pasteBlockers(state({ blueprint: { questions: 0, failed: false, asking: false, pictureNumber: number => number - 70,
            missing_circuit_recipes: [71], requester_blockers: [{ entity_number: 72, reason: 'incoming' }],
            paste_causes: [{ code: 'unknown-recipe', recipe: 'modded-plate', entity_number: 73, dependencies: [], unresolved: [] },
                { code: 'mixed-quality-lane', entity_number: 74, lane: 2, items: [fixtureItem('iron-plate'), fixtureItem('iron-plate', 'uncommon')], pieces: [74] }] } }));
        expect(causes.map(cause => cause.text.split(/ (?:gets|cannot|uses|carries) /)[0])).toEqual(['Machine 1', 'Requester chest 2', 'Machine 3', 'Belt 4, lane 2']);
        expect(causes.flatMap(cause => cause.names ?? [])).toEqual([{ name: 'Machine 1', entity: { entity_number: 71 } },
            { name: 'Machine 3', entity: { entity_number: 73 } }, { name: 'Belt 4, lane 2', entity: { entity_number: 74 } }]);
    });

    it('names a rocket silo set to automatic requests, in the words of the setting', () => {
        const [cause, ...others] = pasteBlockers(state({ blueprint: { questions: 0, failed: false, asking: false, pictureNumber: number => number - 70,
            silo_blockers: [{ entity_number: 72, inserters: [1, 2], drills: [1] }] } }));
        expect(others).toEqual([]);
        expect(cause).toEqual({ code: 'silo', progress: false, names: [{ name: 'Rocket silo 2', entity: { entity_number: 72 } }],
            text: 'Rocket silo 2 is set to "Automatic requests from space platforms", so inserters and mining drills cannot load its cargo. Switch the setting off in Factorio, then copy the blueprint again.' });
    });

    it('lists every condition in order, the ask still out as progress', () => {
        const all = state({ preview: { counts: [{ replacing: false, incoming: 1 }], crossings: [crossing], geometry_problem: 'Inserter 1 has an imported drop position.' },
            blueprint: { questions: 2, failed: true, asking: true } });
        expect(pasteBlockers(all).map(cause => [cause.code, cause.progress])).toEqual([
            ['failed', false], ['questions', false], ['asking', true], ['geometry', false], ['crossings', false], ['nothing', false],
        ]);
        expect(pasteBlockers(all)[1].text).toBe('Answer the 2 open questions.');
    });

    it('has no blueprint causes for a paste that is not a blueprint, and counts a setpoint as work', () => {
        expect(pasteBlockers(state({ blueprint: null, preview: { counts: [{ replacing: false, incoming: 1 }], crossings: [], geometry_problem: null }, writes_setpoint: true }))).toEqual([]);
    });

    it('counts a pasted row that is written as work, never a list that is only emptied', () => {
        const preview = (incoming: number) => ({ counts: [{ replacing: true, incoming: 0 }, { replacing: true, incoming }], crossings: [], geometry_problem: null });
        expect(pasteBlockers(state({ preview: preview(0) })).map(cause => cause.code)).toEqual(['nothing']);
        expect(pasteBlockers(state({ preview: preview(1) }))).toEqual([]);
    });

    it("says the written setpoint's precision problem, only where Import writes the setpoint", () => {
        const setpoint_precision = 'This rate exceeds the supported precision. Change the rate or Copies.';
        expect(pasteBlockers(state({ writes_setpoint: true, setpoint_precision })).map(cause => cause.text)).toEqual([setpoint_precision]);
        expect(pasteBlockers(state({ writes_setpoint: false, setpoint_precision }))).toEqual([]);
    });

    it('keeps the product choice and open questions even after crossings are acknowledged', () => {
        const preview = { counts: [{ replacing: true, incoming: 1 }], crossings: [crossing], geometry_problem: null };
        const blueprint = { questions: 1, failed: false, asking: false, choosing_product: 'blueprint' as const };
        expect(pasteBlockers(state({ preview, blueprint, acknowledged: true, writes_setpoint: true })).map(cause => cause.code))
            .toEqual(['questions', 'product']);
    });
});

const suggestion = (items_per_second: number, source: 'mod' | 'inferred' = 'inferred') => ({
    target: { item: fixtureItem("logistic-science-pack"), items_per_second, copies: 1 },
    source,
});

describe('targetToFill', () => {
    it('rounds the ceiling by the rule of the highest rounded setpoint, and keeps an exact boundary', () => {
        for (const [most, filled] of [[121.333, 121], [22.96875, 22], [240, 240], [1.8000000000000003, 1.8], [2.0749999999999997, 2], [0.29, 0.29], [0.001239, 0.0012]]) {
            expect(targetToFill(suggestion(most)).items_per_second).toBe(filled);
        }
        // a billionth under a round value is that value, as the check of the target allows it; more is not
        expect(targetToFill(suggestion(23 * (1 - 0.9e-9))).items_per_second).toBe(23);
        expect(targetToFill(suggestion(23 * (1 - 1.1e-9))).items_per_second).toBe(22);
    });

    it('rounds the total of several copies as it is', () => {
        const { target, source } = suggestion(121.333);
        expect(targetToFill({ target: { ...target, copies: 3 }, source })).toMatchObject({ items_per_second: 121, copies: 3 });
    });

    it('keeps the target recipe, copy count and any export spacing', () => {
        expect(targetToFill({ target: { item: fixtureItem("iron-gear-wheel"), items_per_second: 2, copies: 3 }, source: 'mod' }))
            .toEqual({ item: fixtureItem("iron-gear-wheel"), items_per_second: 2, copies: 3 });

        expect(targetToFill({ target: { item: fixtureItem("iron-gear-wheel"), items_per_second: 2, copies: 1, copy_offset: { x: 0, y: -7 } }, source: 'mod' }))
            .toEqual({ item: fixtureItem("iron-gear-wheel"), items_per_second: 2, copies: 1, copy_offset: { x: 0, y: -7 } });
    });
});

describe('the words of the Setpoint row', () => {
    const name = (item: ItemRef) => item.name === 'logistic-science-pack' ? 'Logistic science pack' : item.name;

    it('names the target as a ceiling', () => {
        expect(targetRowLabel({ item: fixtureItem("logistic-science-pack"), items_per_second: 22.968, copies: 1 }, name))
            .toBe('Setpoint: Logistic science pack, up to 22.968/s, 1 copy');
        expect(targetRowLabel({ item: fixtureItem("iron-gear-wheel"), items_per_second: 240, copies: 11 }, name))
            .toBe('Setpoint: iron-gear-wheel, up to 240/s, 11 copies');
        for (const rate of [0.0012, 0.0099, 1.23456]) {
            expect(targetRowLabel({ item: fixtureItem("iron-gear-wheel"), items_per_second: rate, copies: 1 }, name)).toBe(`Setpoint: iron-gear-wheel, up to ${rate}/s, 1 copy`);
        }
    });

    it('explains the maximum rate and that it can be lowered in Setpoint', () => {
        expect(targetRowCaption('mod')).toBe('From the Factorio export. This is the maximum output; you can lower the rate in Setpoint.');
        expect(targetRowCaption('inferred')).toBe('Estimated maximum output of the machines, rounded down. You can lower the rate in Setpoint.');
    });

    it('says when the rate is lowered to what the output belt carries, and what the machines make', () => {
        const limit = { belt_id: 2, machines_per_second: 248.00625000000002 };
        expect(targetRowCaption('mod', limit)).toBe('From the Factorio export, lowered to what Belt 2 carries. '
            + 'The machines make up to 248.006/s. You can lower the rate in Setpoint.');
        expect(targetRowCaption('inferred', limit)).toBe('Estimated from the machines, lowered to what Belt 2 carries. '
            + 'The machines make up to 248.006/s. You can lower the rate in Setpoint.');
        const lanes_limit = {
            belt_id: 2,
            machines_per_second: 248.00625000000002,
            lanes: [{ belt: 2, lane: 1 as const, capacity: 60 }, { belt: 2, lane: 2 as const, capacity: 60 }],
        };
        expect(targetRowCaption('inferred', lanes_limit)).toBe(
            'Estimated from the machines, lowered to what the output lanes carry. '
            + 'Lane 1 of belt 2 carries at most 60 a second. Lane 2 of belt 2 carries at most 60 a second. '
            + 'The machines make up to 248.006/s. You can lower the rate in Setpoint.',
        );
    });

    it('names the limit of the build that lowered the rate, in the engine\'s words', () => {
        const limit = { machines_per_second: 248.00625000000002, text: 'At most 60 a second of copper plate reaches the machines that need it.' };
        expect(targetRowCaption('mod', undefined, limit)).toBe('From the Factorio export, lowered to the most the build can hold. '
            + 'At most 60 a second of copper plate reaches the machines that need it.');
        expect(targetRowCaption('inferred', undefined, { ...limit, text: null })).toBe('Estimated from the machines, lowered to the most '
            + 'the build can hold. The machines make up to 248.006/s. You can lower the rate in Setpoint.');
    });

    it('says which target it replaces', () => {
        const held = { item: fixtureItem("logistic-science-pack"), items_per_second: 240, copies: 11 };
        expect(replacesTargetNote(held, true, name)).toBe('Replaces your current setpoint (logistic science pack at 240/s).');
        expect(replacesTargetNote(held, false, name)).toBe('Clears your current setpoint (logistic science pack at 240/s).');
    });

    it('says what to do when it could not tell', () => {
        expect(NO_TARGET_NOTE).toBe('Could not tell what the build makes. Choose an item in Setpoint.');
    });
});

describe('the note on a target at the maximum', () => {
    it('shows when the target the paste fills is the export\'s suggested maximum, and not for an estimate', () => {
        expect(maximumTargetNote('mod')).toBe('At the maximum the clock has no room to go back to its rate after a supply stop or an output blockage; lower the rate for headroom.');
        expect(maximumTargetNote('inferred')).toBeNull();
    });
});

describe('applying ground inserter notes', () => {
    const unconnected = {
        entity_number: 8, name: 'stack-inserter', end: 'drop', chained: true,
        position: { x: 2.5, y: -0.5 }, pickup: { x: 1.5, y: -0.5 }, drop: { x: 3.7, y: -0.5 },
    } as const;
    const row = { ...unconnected, connected: { list: 'machines', id: 1 } } as const;

    it('attaches them with either imported inserters or an empty selected inserter list', () => {
        for (const inserters of [[inserter(1, 'machine')], []]) {
            const incoming = { ...empty(), machines: [machine(1)], inserters, ground_inserters: [row] };
            expect(applyPaste(current(), incoming, { ...none, machines: true, inserters: true })._ground_inserters).toEqual([row]);
        }
    });

    it('drops connections to retained lists on newly applied notes', () => {
        const incoming = { ...empty(), ground_inserters: [row], inserters: [inserter(1, 'machine')] };
        expect(applyPaste(current(), incoming, { ...none, inserters: true })._ground_inserters).toEqual([unconnected]);
    });

    it('keeps existing notes but drops connections to lists replaced in a partial import', () => {
        const before = { ...current(), _ground_inserters: [row] };
        const incoming = { ...empty(), machines: [machine(1)] };
        expect(applyPaste(before, incoming, none)._ground_inserters).toEqual([row]);
        expect(applyPaste(before, incoming, { ...none, machines: true })._ground_inserters).toEqual([unconnected]);
    });

    it('clears older notes when clean inserters replace the list', () => {
        const before = { ...current(), _ground_inserters: [row] };
        expect(applyPaste(before, { ...empty(), inserters: [inserter(1, 'machine')] }, all)).not.toHaveProperty('_ground_inserters');
    });
});
