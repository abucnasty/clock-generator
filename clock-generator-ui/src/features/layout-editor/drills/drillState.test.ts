import { describe, expect, it } from 'vitest';
import { EnableControlMode, itemRef } from 'clock-generator/light';
import type { BuildFacts } from '../model/facts';
import {
    drillRowOf,
    effectiveDrillRuleOf,
    hasDrillRuleOverride,
    parseDrillProductivity,
    parseDrillSpeedPercent,
    unusedDrillFieldsOf,
    type DrillEntity,
} from './drillState';

function makeDrill(overrides: Partial<DrillEntity> = {}): DrillEntity {
    return {
        entity_number: 5,
        key: 'e:5',
        kind: 'drill',
        label: 'Drill 1',
        id: 1,
        prototype: 'electric-mining-drill',
        placed: { entity_number: 5, name: 'electric-mining-drill', position: { x: 1.5, y: 1.5 } },
        row: null,
        stated: {},
        ...overrides,
    };
}

function emptyFacts(overrides: Partial<BuildFacts> = {}): BuildFacts {
    return {
        questions: [],
        notes: [],
        ignored: [],
        note_context: null,
        shared_lanes: [],
        single_item_lanes: [],
        research_bonuses: null,
        read_state: 'current',
        read_error: null,
        blockers: { missing_circuit_recipes: [], requester_blockers: [], silo_blockers: [], unsourced_chests: [], paste_causes: [], stated_contradictions: [] },
        circuit_recipes: new Map(),
        circuit_filters: new Map(),
        circuit_requests: new Set(),
        ground_inserters: new Map(),
        unsupplied_chests: new Set(),
        loader_fed_chests: new Set(),
        whole_rows: null,
        whole_row_index: null,
        held_back_rows: null,
        held_back_belts: new Map(),
        stated_map: new Map(),
        belt_line_of: new Map(),
        inserter_hands: new Map(),
        read_entity_type_of: new Map(),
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
        unpaired_output_entrances: new Set(), drop_lanes: [],
        ...overrides,
    };
}

describe('drill number parsers', () => {
    it('parses mining speed bonus percent down to -80% into decimal speed_bonus', () => {
        expect(parseDrillSpeedPercent('')).toEqual({ kind: 'empty' });
        expect(parseDrillSpeedPercent('-80')).toEqual({ kind: 'valid', value: -0.8 });
        expect(parseDrillSpeedPercent('0')).toEqual({ kind: 'valid', value: 0 });
        expect(parseDrillSpeedPercent('50')).toEqual({ kind: 'valid', value: 0.5 });
        expect(parseDrillSpeedPercent('-81')).toMatchObject({ kind: 'invalid' });
        expect(parseDrillSpeedPercent('-')).toMatchObject({ kind: 'invalid' });
    });

    it('parses mining productivity percent at 0% or more', () => {
        expect(parseDrillProductivity('')).toEqual({ kind: 'empty' });
        expect(parseDrillProductivity('0')).toEqual({ kind: 'valid', value: 0 });
        expect(parseDrillProductivity('120.5')).toEqual({ kind: 'valid', value: 120.5 });
        expect(parseDrillProductivity('-5')).toMatchObject({ kind: 'invalid' });
    });
});

describe('drill rule, row fallback, and unused flags', () => {
    it('treats AUTO as unset and non-AUTO rules as overrides', () => {
        expect(hasDrillRuleOverride(makeDrill())).toBe(false);
        expect(hasDrillRuleOverride(makeDrill({ stated: { enable_control: { mode: EnableControlMode.AUTO } } }))).toBe(false);
        const always = makeDrill({ stated: { enable_control: { mode: EnableControlMode.ALWAYS } } });
        expect(hasDrillRuleOverride(always)).toBe(true);
        expect(effectiveDrillRuleOf(always)).toEqual({ mode: EnableControlMode.ALWAYS });
    });

    it('falls back to whole_rows when a drill is excluded by a chosen section', () => {
        const whole_row = {
            id: 1,
            _uuid: 'd1',
            type: 'electric-mining-drill' as const,
            mined_item_name: itemRef('iron-ore'),
            speed_bonus: 0,
            productivity: 30,
            target: { type: 'chest' as const, id: 1 },
        };
        const facts = emptyFacts({
            whole_rows: { machines: [], drills: [whole_row], inserters: [], belts: [], chests: [] },
            whole_row_index: { machines: new Map(), drills: new Map([[1, whole_row]]), inserters: new Map(), belts: new Map(), chests: new Map() },
        });
        expect(drillRowOf(makeDrill({ row: null }), facts)).toBe(whole_row);
    });

    it('reports engine-flagged unused drill statements', () => {
        const drill = makeDrill({
            stated: { ore: itemRef('iron-ore'), speed_bonus: 0.5, productivity: 20, enable_control: { mode: EnableControlMode.ALWAYS } },
        });
        const facts = emptyFacts({
            stated_map: new Map([
                ['entity:5:ore', { entity_number: 5, field: 'ore', value: itemRef('iron-ore'), state: 'unused', calculated: { kind: 'none' } }],
                ['entity:5:speed_bonus', { entity_number: 5, field: 'speed_bonus', value: 0.5, state: 'unused', calculated: { kind: 'none' } }],
                ['entity:5:productivity', { entity_number: 5, field: 'productivity', value: 20, state: 'unused', calculated: { kind: 'none' } }],
                ['entity:5:enable_control', { entity_number: 5, field: 'enable_control', value: { mode: EnableControlMode.ALWAYS }, state: 'unused', calculated: { kind: 'none' } }],
            ]),
        });
        expect(unusedDrillFieldsOf(drill, facts)).toEqual({
            ore: true,
            speed_bonus: true,
            productivity: true,
            enable_control: true,
        });
    });
});
