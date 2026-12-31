import { describe, expect, it } from 'vitest';
import * as engine from 'clock-generator/browser';
import type { FactorioData } from 'clock-generator/browser';
import { itemRef } from 'clock-generator/light';
import dataJson from 'clock-generator/resources/data-filtered.json?raw';
import type { BuildFacts } from '../model/facts';
import { hasSameFootprintParity } from '../model/prototypeParity';
import {
    canSwitchToInfinity,
    canSwitchToRequester,
    containerCategoryOf,
    nextAvailableVehicleSlot,
    nonCountedSlotFiltersOf,
    parseDecimalNumber,
    parseWholeNumber,
    prototypeSlotCountOf,
    switchableChestTypesOf,
    SWITCHABLE_CHEST_PROTOTYPES,
    unusedChestFieldsOf,
    vehicleContentProblem,
    type ChestEntity,
    type VehicleContentContext,
} from './containerState';

const factorio_data = JSON.parse(dataJson) as FactorioData;
const edit_data = engine.editDataOf(factorio_data);

function makeChest(overrides: Partial<ChestEntity> = {}): ChestEntity {
    return {
        entity_number: 1,
        key: 'e:1',
        kind: 'chest',
        label: 'Chest 1',
        id: 1,
        prototype: 'steel-chest',
        placed: { entity_number: 1, name: 'steel-chest', position: { x: 0.5, y: 0.5 } },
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
        blockers: { missing_circuit_recipes: [], requester_blockers: [], silo_blockers: [], paste_causes: [], stated_contradictions: [] },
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
        unpaired_output_entrances: new Set(),
        ...overrides,
    };
}

describe('prototypeSlotCountOf', () => {
    it('reads exact slot counts from engine edit_data, including cargo-wagon quality scaling', () => {
        expect(prototypeSlotCountOf('wooden-chest', undefined, edit_data)).toBe(16);
        expect(prototypeSlotCountOf('iron-chest', undefined, edit_data)).toBe(32);
        expect(prototypeSlotCountOf('steel-chest', undefined, edit_data)).toBe(48);
        expect(prototypeSlotCountOf('car', undefined, edit_data)).toBe(80);
        expect(prototypeSlotCountOf('tank', undefined, edit_data)).toBe(80);
        expect(prototypeSlotCountOf('cargo-wagon', 'normal', edit_data)).toBe(40);
        expect(prototypeSlotCountOf('cargo-wagon', 'uncommon', edit_data)).toBe(50);
        expect(prototypeSlotCountOf('cargo-wagon', 'rare', edit_data)).toBe(60);
        expect(prototypeSlotCountOf('cargo-wagon', 'epic', edit_data)).toBe(70);
        expect(prototypeSlotCountOf('cargo-wagon', 'legendary', edit_data)).toBe(100);
        expect(prototypeSlotCountOf('rocket-silo', undefined, edit_data)).toBeNull();
    });
});

describe('vehicleContentProblem', () => {
    const IRON = itemRef('iron-plate');
    const COPPER = itemRef('copper-plate');
    const ctx: VehicleContentContext = {
        max_slots: 40,
        red_bar: 10,
        slot_filters: [
            { slot: 2, item: IRON },
            { slot: 3, item: itemRef('no-item') },
            { slot: 4, item: itemRef('deconstruction-planner') },
        ],
        stack_sizes: { 'iron-plate': 100, 'copper-plate': 100 },
        itemLabel: item => item.name.replaceAll('-', ' '),
    };

    it('accepts a valid slot, matching filter, and stack-sized count', () => {
        expect(vehicleContentProblem({ slot: 1, item: IRON, count: 100 }, [], ctx)).toBeNull();
        expect(vehicleContentProblem({ slot: 2, item: IRON, count: 50 }, [], ctx)).toBeNull();
    });

    it('refuses slot out of range, behind red bar, duplicate, over-stack, blocked, or wrong filter', () => {
        expect(vehicleContentProblem({ slot: 0, item: IRON, count: 1 }, [], ctx)).toMatch(/1 or more/);
        expect(vehicleContentProblem({ slot: 41, item: IRON, count: 1 }, [], ctx)).toMatch(/past this container's 40 slots/);
        expect(vehicleContentProblem({ slot: 11, item: IRON, count: 1 }, [], ctx)).toMatch(/behind the slot limit \(10\)/);
        expect(vehicleContentProblem({ slot: 1, item: IRON, count: 1 }, [{ slot: 1, item: COPPER, count: 5 }], ctx)).toMatch(/already has starting contents/);
        expect(vehicleContentProblem({ slot: 1, item: null, count: 1 }, [], ctx)).toMatch(/Choose an item/);
        expect(vehicleContentProblem({ slot: 1, item: IRON, count: 101 }, [], ctx)).toMatch(/At most 100 fit/);
        expect(vehicleContentProblem({ slot: 3, item: IRON, count: 1 }, [], ctx)).toMatch(/blocked/);
        expect(vehicleContentProblem({ slot: 4, item: IRON, count: 1 }, [], ctx)).toMatch(/blocked/);
        expect(vehicleContentProblem({ slot: 2, item: COPPER, count: 1 }, [], ctx)).toMatch(/filtered to iron plate/);
    });
});

describe('nextAvailableVehicleSlot and nonCountedSlotFiltersOf', () => {
    it('picks the first unblocked, unoccupied slot within the red bar', () => {
        const slot = nextAvailableVehicleSlot(
            [{ slot: 1, item: itemRef('coal'), count: 5 }],
            { max_slots: 40, red_bar: 10, slot_filters: [{ slot: 2, item: itemRef('no-item') }] },
        );
        expect(slot).toBe(3);
    });

    it('flags wagon slot filters behind the red bar or outside max slots', () => {
        const wagon = makeChest({
            prototype: 'cargo-wagon',
            stated: {
                slot_limit: 10,
                slot_filters: [
                    { slot: 5, item: itemRef('iron-plate') },
                    { slot: 12, item: itemRef('copper-plate') },
                    { slot: 45, item: itemRef('coal') },
                ],
            },
        });
        const { outside, behind_limit } = nonCountedSlotFiltersOf(wagon, 40);
        expect(outside.map(f => f.slot)).toEqual([45]);
        expect(behind_limit.map(f => f.slot)).toEqual([12]);
    });
});

describe('unusedChestFieldsOf and number parsers', () => {
    it('identifies unused prototype-mismatched fields and engine-flagged unused additions', () => {
        expect(containerCategoryOf('buffer-chest')).toBe('plain');
        const buffer_with_requests = makeChest({
            prototype: 'buffer-chest',
            stated: { requests: [itemRef('iron-plate')], infinity: { stock: [], remove_unfiltered_items: true } },
        });
        expect(unusedChestFieldsOf(buffer_with_requests, emptyFacts())).toMatchObject({
            requests: true,
            infinity: true,
            slot_limit: false,
        });
        const car_with_bar = makeChest({
            prototype: 'car',
            stated: { slot_limit: 10, contents: [] },
        });
        expect(unusedChestFieldsOf(car_with_bar, emptyFacts({
            stated_map: new Map([['entity:1:contents', { entity_number: 1, field: 'contents', value: [], state: 'unused', calculated: { kind: 'none' } }]]),
        }))).toMatchObject({
            slot_limit: true,
            contents: true,
        });
    });

    it('parses whole and decimal numbers cleanly', () => {
        expect(parseWholeNumber('', 0, 48)).toEqual({ kind: 'empty' });
        expect(parseWholeNumber('12', 0, 48)).toEqual({ kind: 'valid', value: 12 });
        expect(parseWholeNumber('49', 0, 48)).toMatchObject({ kind: 'invalid' });
        expect(parseWholeNumber('2.5', 0, 48)).toMatchObject({ kind: 'invalid' });
        expect(parseDecimalNumber('0', 0, true)).toMatchObject({ kind: 'invalid' });
        expect(parseDecimalNumber('0', 0, false)).toEqual({ kind: 'valid', value: 0 });
        expect(parseDecimalNumber('1.5', 0, true)).toEqual({ kind: 'valid', value: 1.5 });
    });
});

describe('hasSameFootprintParity and switchableChestTypesOf', () => {
    it('matches only prototypes whose tile width and height share odd/even parity in edit_data', () => {
        expect(hasSameFootprintParity('electric-mining-drill', 'big-mining-drill', edit_data)).toBe(true);
        expect(hasSameFootprintParity('big-mining-drill', 'electric-mining-drill', edit_data)).toBe(true);
        expect(hasSameFootprintParity('burner-mining-drill', 'electric-mining-drill', edit_data)).toBe(false);
        expect(hasSameFootprintParity('burner-mining-drill', 'big-mining-drill', edit_data)).toBe(false);
        expect(hasSameFootprintParity('electric-mining-drill', 'burner-mining-drill', edit_data)).toBe(false);
        expect(hasSameFootprintParity('burner-mining-drill', 'burner-mining-drill', edit_data)).toBe(true);
        expect(hasSameFootprintParity('electric-mining-drill', 'big-mining-drill', null)).toBe(false);
        expect(hasSameFootprintParity('mod-drill', 'electric-mining-drill', edit_data)).toBe(false);
    });

    it('offers all 1x1 chests for 1x1/3x3 chests and none for even-sized or mixed-parity chests', () => {
        expect(switchableChestTypesOf('steel-chest', edit_data)).toEqual(SWITCHABLE_CHEST_PROTOTYPES);
        expect(switchableChestTypesOf('crash-site-spaceship-wreck-big-2', edit_data)).toEqual([
            'crash-site-spaceship-wreck-big-2',
            ...SWITCHABLE_CHEST_PROTOTYPES,
        ]);
        expect(switchableChestTypesOf('crash-site-spaceship', edit_data)).toBeNull();
        expect(switchableChestTypesOf('crash-site-spaceship-wreck-big-1', edit_data)).toBeNull();
        expect(switchableChestTypesOf('mod-chest', edit_data)).toBeNull();
        expect(canSwitchToRequester('steel-chest', edit_data)).toBe(true);
        expect(canSwitchToRequester('crash-site-spaceship', edit_data)).toBe(false);
        expect(canSwitchToInfinity('steel-chest', edit_data)).toBe(true);
        expect(canSwitchToInfinity('cargo-wagon', edit_data)).toBe(false);
        expect(canSwitchToInfinity('crash-site-spaceship', edit_data)).toBe(false);
    });
});
