import { describe, expect, it } from 'vitest';
import * as engine from 'clock-generator/browser';
import { EnableControlMode, itemRef, placeEntities } from 'clock-generator/light';
import { cableLayout, withCircuits } from '@/test/layoutBuild';
import { emptyLayoutForm } from '@/utils/configForm/layoutForm';
import { editorEntitiesOf, type EditorEntity } from '../model/entities';
import type { BuildFacts } from '../model/facts';
import { stateEdit } from '../model/statements';
import {
    activeFilterModeOf,
    calculatedHandSizeOf,
    editInserterFilters,
    effectiveMovedItemsOf,
    effectiveRuleOf,
    frontPickupEntitiesOf,
    inserterRowOf,
    isStatedNoFilters,
    parseHandSizeText,
    ruleCopySourcesOf,
    selectionInserterSummary,
    sharedFilters,
    sharedValue,
    unusedInserterFieldsOf,
    type InserterEntity,
} from './inserterState';

function inserter(entity_number: number, overrides: Partial<InserterEntity> = {}): InserterEntity {
    return {
        entity_number,
        key: `entity:${entity_number}`,
        kind: 'inserter',
        id: entity_number,
        label: `Inserter ${entity_number}`,
        prototype: 'stack-inserter',
        placed: { entity_number, name: 'stack-inserter', position: { x: 0.5, y: 0.5 }, direction: 0 },
        row: null,
        stated: {},
        ...overrides,
    };
}

const emptyFacts = (overrides: Partial<BuildFacts> = {}): BuildFacts => ({
    questions: [],
    notes: [],
    ignored: [],
    note_context: null,
    shared_lanes: [],
    single_item_lanes: [],
    research_bonuses: null,
    read_state: 'current',
    read_error: null,
    blockers: { missing_circuit_recipes: [], requester_blockers: [], silo_blockers: [], paste_causes: [], stated_contradictions: [] },
    circuit_recipes: new Map(),
    circuit_filters: new Map(),
    circuit_requests: new Set(),
    ground_inserters: new Map(),
    unsupplied_chests: new Set(),
    loader_fed_chests: new Set(),
    whole_rows: null,
    held_back_belts: new Map(),
    unused: [],
    groups: [],
    sections: [],
    products: [],
    chosen: null,
    has_section: false,
    reaches: new Map(),
    reached_by: new Map(),
    speedPartsOf: () => null,
    beltOf: () => null,
    calculatedBeltOf: () => null,
    unpaired_output_entrances: new Set(),
    ...overrides,
});

describe('inserterState', () => {
    it('treats unset and AUTO enable rules as no override, keeping ALWAYS and CLOCKED', () => {
        expect(effectiveRuleOf(inserter(1))).toBeUndefined();
        expect(effectiveRuleOf(inserter(1, { stated: { enable_control: { mode: EnableControlMode.AUTO } } }))).toBeUndefined();
        expect(effectiveRuleOf(inserter(1, { stated: { enable_control: { mode: EnableControlMode.ALWAYS } } }))).toEqual({ mode: EnableControlMode.ALWAYS });
        const clocked = { mode: EnableControlMode.CLOCKED, ranges: [{ start: 1, end: 10 }] };
        expect(effectiveRuleOf(inserter(1, { stated: { enable_control: clocked } }))).toEqual(clocked);
    });

    it('detects equal vs differing values including undefined', () => {
        const a = inserter(1, { stated: { override_stack_size: 8 } });
        const b = inserter(2, { stated: { override_stack_size: 8 } });
        const c = inserter(3, { stated: {} });
        expect(sharedValue([a, b], e => e.stated.override_stack_size)).toEqual({ kind: 'same', value: 8 });
        expect(sharedValue([c, inserter(4)], e => e.stated.override_stack_size)).toEqual({ kind: 'same', value: undefined });
        expect(sharedValue([a, c], e => e.stated.override_stack_size)).toEqual({ kind: 'mixed' });
    });

    it('parses hand size text strictly into empty, valid positive integer, or invalid', () => {
        expect(parseHandSizeText('')).toEqual({ kind: 'empty' });
        expect(parseHandSizeText('   ')).toEqual({ kind: 'empty' });
        expect(parseHandSizeText('1')).toEqual({ kind: 'valid', value: 1 });
        expect(parseHandSizeText(' 16 ')).toEqual({ kind: 'valid', value: 16 });
        expect(parseHandSizeText('0')).toMatchObject({ kind: 'invalid' });
        expect(parseHandSizeText('-4')).toMatchObject({ kind: 'invalid' });
        expect(parseHandSizeText('2.5')).toMatchObject({ kind: 'invalid' });
        expect(parseHandSizeText('abc')).toMatchObject({ kind: 'invalid' });
    });

    it('keeps unset filters, stated empty filters, and stated items distinct across inserters', () => {
        const iron = itemRef('iron-plate');
        const unset = inserter(1);
        const empty = inserter(2, { stated: { filters: [] } });
        const explicit = inserter(3, { stated: { filters: [iron] } });
        expect(isStatedNoFilters(unset)).toBe(false);
        expect(isStatedNoFilters(empty)).toBe(true);
        expect(isStatedNoFilters(explicit)).toBe(false);
        expect(sharedFilters([unset, inserter(4)])).toEqual({ kind: 'same', value: undefined });
        expect(sharedFilters([empty, inserter(5, { stated: { filters: [] } })])).toEqual({ kind: 'same', value: [] });
        expect(sharedFilters([unset, empty])).toEqual({ kind: 'mixed' });
        expect(sharedFilters([empty, explicit])).toEqual({ kind: 'mixed' });
        const iron_copper = inserter(6, { stated: { filters: [itemRef('iron-plate'), itemRef('copper-plate')] } });
        const copper_iron = inserter(7, { stated: { filters: [itemRef('copper-plate'), itemRef('iron-plate')] } });
        const dup_iron = inserter(8, { stated: { filters: [itemRef('iron-plate'), itemRef('iron-plate'), itemRef('copper-plate')] } });
        expect(sharedFilters([iron_copper, copper_iron])).toEqual({ kind: 'same', value: [itemRef('iron-plate'), itemRef('copper-plate')] });
        expect(sharedFilters([iron_copper, dup_iron])).toEqual({ kind: 'mixed' });
    });

    it('calculates researched hand sizes when no row is available and returns null for burner inserter', () => {
        const bonuses = { mining_drill_productivity_bonus: 0, inserter_stack_size_bonus: 3, bulk_inserter_capacity_bonus: 11, belt_stack_size_bonus: 3, recipes: {} };
        expect(calculatedHandSizeOf(inserter(1, { prototype: 'stack-inserter' }), null, bonuses)).toBe(16);
        expect(calculatedHandSizeOf(inserter(2, { prototype: 'bulk-inserter' }), null, bonuses)).toBe(12);
        expect(calculatedHandSizeOf(inserter(3, { prototype: 'fast-inserter' }), null, bonuses)).toBe(4);
        expect(calculatedHandSizeOf(inserter(4, { prototype: 'burner-inserter' }), null, bonuses)).toBeNull();
    });

    it('identifies unused stated fields without false positives while a read is in flight', () => {
        const side = inserter(1, {
            stated: { front_end_supply: 'moving', filter_mode: 'blacklist', enable_control: { mode: EnableControlMode.ALWAYS } },
            row: { id: 1, _uuid: 'i-1', source: { type: 'belt', id: 1, pickup_layout: 'side-straight' }, sink: { type: 'machine', id: 1 } },
        });
        expect(unusedInserterFieldsOf(side, emptyFacts({ read_state: 'current' }))).toEqual({
            front_end_supply: true,
            filter_mode: true,
            enable_control: false,
        });
        expect(unusedInserterFieldsOf(side, emptyFacts({ read_state: 'reading' }))).toEqual({
            front_end_supply: false,
            filter_mode: true,
            enable_control: false,
        });
        expect(unusedInserterFieldsOf(side, emptyFacts({ unused: [{ entity_number: 1, field: 'enable_control' }] })).enable_control).toBe(true);

        const front = inserter(2, {
            stated: { front_end_supply: 'kept_fed' },
            row: { id: 2, _uuid: 'i-2', source: { type: 'belt', id: 1, pickup_layout: 'front-straight-end' }, sink: { type: 'machine', id: 1 } },
        });
        expect(frontPickupEntitiesOf([side, front], emptyFacts()).map(e => e.entity_number)).toEqual([2]);
        expect(unusedInserterFieldsOf(front, emptyFacts({ read_state: 'current' })).front_end_supply).toBe(false);

        const excluded_front = inserter(3, { stated: { front_end_supply: 'moving' }, row: null });
        const with_whole = emptyFacts({
            read_state: 'current',
            whole_rows: {
                machines: [],
                drills: [],
                belts: [],
                chests: [],
                inserters: [{ id: 3, _uuid: 'i-3', source: { type: 'belt', id: 1, pickup_layout: 'front-straight-end' }, sink: { type: 'machine', id: 1 } }],
            },
        });
        expect(inserterRowOf(excluded_front, with_whole)?.id).toBe(3);
        expect(frontPickupEntitiesOf([side, excluded_front], with_whole).map(e => e.entity_number)).toEqual([3]);
        expect(unusedInserterFieldsOf(excluded_front, with_whole).front_end_supply).toBe(false);
    });

    it('summarizes mixed selections collapsing multi-tile belts to one entity', () => {
        const belt1 = { entity_number: 10, key: 'entity:10', kind: 'belt', id: 1, label: 'Belt 1', prototype: 'turbo-transport-belt', placed: { entity_number: 10, name: 'turbo-transport-belt', position: { x: 0.5, y: 0.5 } }, row: null, stated: {} } as EditorEntity;
        const belt2 = { ...belt1, entity_number: 11, key: 'entity:11' } as EditorEntity;
        const ins1 = inserter(1);
        const ins2 = inserter(2);
        const mixed = selectionInserterSummary([belt1, belt2, ins1, ins2], new Set([10, 11, 1, 2]));
        expect(mixed.total_selected).toBe(3);
        expect(mixed.inserters.map(e => e.entity_number)).toEqual([1, 2]);
        expect(mixed.is_mixed).toBe(true);

        const all_inserters = selectionInserterSummary([belt1, ins1, ins2], new Set([1, 2]));
        expect(all_inserters.is_mixed).toBe(false);
        expect(all_inserters.total_selected).toBe(2);
    });

    it('collects copy-from rule sources from live entities excluding selected and AUTO inserters', () => {
        const a = inserter(1, { stated: { enable_control: { mode: EnableControlMode.ALWAYS } } });
        const b = inserter(2, { stated: { enable_control: { mode: EnableControlMode.AUTO } } });
        const c = inserter(3, { stated: { enable_control: { mode: EnableControlMode.CLOCKED, ranges: [{ start: 2, end: 8 }] } } });
        const sources = ruleCopySourcesOf([a, b, c], new Set([1]), e => e.label ?? e.prototype);
        expect(sources).toEqual([{ label: 'Inserter 3', override: { mode: EnableControlMode.CLOCKED, ranges: [{ start: 2, end: 8 }] } }]);
    });

    it('computes active filter mode and effective moved items for whitelist and blacklist', () => {
        const iron = itemRef('iron-plate');
        const copper = itemRef('copper-plate');
        expect(activeFilterModeOf(inserter(1))).toBeNull();
        expect(activeFilterModeOf(inserter(1, { stated: { filters: [iron] } }))).toBe('whitelist');
        expect(activeFilterModeOf(inserter(1, { stated: { filters: [iron], filter_mode: 'blacklist' } }))).toBe('blacklist');
        expect(effectiveMovedItemsOf([iron], undefined, [iron, copper])).toEqual([iron]);
        expect(effectiveMovedItemsOf([iron], 'blacklist', [iron, copper])).toEqual([copper]);
    });

    it('applies editInserterFilters preserving filter_mode on item edits and wired clears while clearing ordinary inserters to automatic', () => {
        const { edit_data, inputs } = cableLayout(engine);
        let build = emptyLayoutForm(inputs.research)._layout!.build;
        const apply = (edit: ReturnType<typeof editInserterFilters> | ReturnType<typeof placeEntities> | ReturnType<typeof stateEdit>) => {
            const outcome = edit(build, edit_data);
            if (outcome.kind !== 'edited') throw new Error(outcome.reason);
            build = outcome.build;
        };
        apply(placeEntities([
            { name: 'stack-inserter', position: { x: 0.5, y: 0.5 }, direction: 0 },
            { name: 'stack-inserter', position: { x: 2.5, y: 0.5 }, direction: 0 },
        ]));
        apply(stateEdit([1, 2], { filters: [itemRef('stone')], filter_mode: 'blacklist' }));
        build = withCircuits(build, 2, ['filters']);
        const ord = inserter(1, { stated: { filters: [itemRef('stone')], filter_mode: 'blacklist' } });
        const wired = inserter(2, { stated: { filters: [itemRef('stone')], filter_mode: 'blacklist' } });
        const facts = emptyFacts({ circuit_filters: new Map([[2, false]]) });

        const empty_rows = { machines: [], inserters: [], belts: [], chests: [] };
        const statedOf = (num: number) => {
            const entity = editorEntitiesOf(build, empty_rows).find(e => e.entity_number === num);
            if (entity?.kind !== 'inserter') throw new Error(`expected inserter ${num}`);
            return entity.stated;
        };

        // Non-empty item edit writes only filters, keeping blacklist on both ordinary and wired inserters
        apply(editInserterFilters([ord, wired], facts, [itemRef('copper-plate')]));
        expect(statedOf(1)).toMatchObject({ filter_mode: 'blacklist', filters: [itemRef('copper-plate')] });
        expect(statedOf(2)).toMatchObject({ filter_mode: 'blacklist', filters: [itemRef('copper-plate')] });

        // Clearing both in one step clears ordinary to automatic (no filter_mode) while wired states [] and keeps blacklist
        apply(editInserterFilters([ord, wired], facts, undefined));
        expect(statedOf(1)).not.toHaveProperty('filters');
        expect(statedOf(1)).not.toHaveProperty('filter_mode');
        expect(statedOf(2)).toMatchObject({ filter_mode: 'blacklist', filters: [] });
    });
});
