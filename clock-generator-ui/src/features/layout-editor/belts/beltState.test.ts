import { describe, expect, it } from 'vitest';
import * as engine from 'clock-generator/browser';
import { itemRef, placeEntities, type LayoutEdit, type NewEntity } from 'clock-generator/light';
import type { LayoutBuild } from 'clock-generator/browser';
import { cableLayout } from '@/test/layoutBuild';
import { emptyLayoutForm, layoutForm } from '@/utils/configForm/layoutForm';
import { stateBeltEdit } from '../model/belts';
import { editorEntitiesOf, type EntityOf } from '../model/entities';
import { factsOf } from '../model/facts';
import { stateEdit } from '../model/statements';
import {
    beltConnectionsOf,
    beltFieldEdit,
    beltOverridesOf,
    beltPieceKindOf,
    beltStrategyLabelOf,
    beltTierOf,
    beltTierOptionsOf,
    calculatedStackSizeOf,
    lineTierOf,
    parseBeltStackSize,
    rawItemDisplay,
    unusedBeltFlagsOf,
    unusedLaneReason,
} from './beltState';

const { edit_data, factorio_data, inputs } = cableLayout(engine);
engine.FactorioDataService.initialize(factorio_data);

const emptyBuild = (): LayoutBuild => emptyLayoutForm(inputs.research)._layout!.build;
const apply = (build: LayoutBuild, ...edits: LayoutEdit[]): LayoutBuild =>
    edits.reduce((open, edit) => {
        const outcome = edit(open, edit_data);
        if (outcome.kind === 'refused') throw new Error(outcome.reason);
        return outcome.build;
    }, build);
const seen = (build: LayoutBuild) => {
    const read = engine.readLayoutBuild(build, factorio_data);
    if (read.kind !== 'read') throw new Error(JSON.stringify(read));
    const form = layoutForm(build, read);
    const entities = editorEntitiesOf(form._layout!.build, form);
    const facts = factsOf(form._layout!.build, read);
    return { build: form._layout!.build, entities, facts, beltOf: (n: number) => entities.find(e => e.entity_number === n) as EntityOf<'belt'> };
};
const at = (name: string, x: number, y: number, more: Partial<NewEntity> = {}): NewEntity => ({ name, position: { x, y }, ...more });

describe('beltState', () => {
    it('keeps updates on the holding tile, writes new values and conflict resolutions to the selected tile, and clears the whole line', () => {
        const base = apply(
            emptyBuild(),
            placeEntities([
                at('turbo-transport-belt', 0.5, 0.5, { direction: 4 }),
                at('turbo-transport-belt', 1.5, 0.5, { direction: 4 }),
                at('turbo-transport-belt', 2.5, 0.5, { direction: 4 }),
            ]),
            stateBeltEdit(1, { lanes: { 1: { supply_rate: 10 } } }),
        );
        const s1 = seen(base);

        // Changing supply_rate while tile 2 is selected keeps the statement on tile 1 (resolved inside the edit from build)
        const updated = apply(s1.build, beltFieldEdit(2, 'supply_rate', 1, 15));
        const s2 = seen(updated);
        expect(s2.facts.beltOf(s2.beltOf(2))!.lanes[0].stated.supply_rate).toEqual([{ value: 15, tiles: [1] }]);
        // Untouched fields stay untouched
        expect(s2.facts.beltOf(s2.beltOf(2))!.lanes[0].stated.stack_size).toBeUndefined();

        // New statement (stack_size) goes to selected tile (tile 2)
        const with_stack = apply(s2.build, beltFieldEdit(2, 'stack_size', 1, 2));
        const s3 = seen(with_stack);
        expect(s3.facts.beltOf(s3.beltOf(2))!.lanes[0].stated.stack_size).toEqual([{ value: 2, tiles: [2] }]);

        // Conflict: two apart belts with disagreeing supply_rate are joined by placing a middle tile
        const apart = apply(
            emptyBuild(),
            placeEntities([
                at('turbo-transport-belt', 0.5, 0.5, { direction: 4 }), // 1
                at('turbo-transport-belt', 2.5, 0.5, { direction: 4 }), // 2
            ]),
            stateBeltEdit(1, { lanes: { 1: { supply_rate: 15, stack_size: 2 } } }),
            stateBeltEdit(2, { lanes: { 1: { supply_rate: 20 } } }),
        );
        const conflicted = apply(apart, placeEntities([at('turbo-transport-belt', 1.5, 0.5, { direction: 4 })])); // 3 joins 1 and 2
        const s4 = seen(conflicted);
        const c_belt = s4.facts.beltOf(s4.beltOf(3))!;
        expect(c_belt.lanes[0].stated.supply_rate).toEqual([{ value: 15, tiles: [1] }, { value: 20, tiles: [2] }]);

        const settled = apply(s4.build, beltFieldEdit(3, 'supply_rate', 1, 25));
        const s5 = seen(settled);
        expect(s5.facts.beltOf(s5.beltOf(3))!.lanes[0].stated.supply_rate).toEqual([{ value: 25, tiles: [3] }]);

        // Clearing removes from the whole line regardless of selected tile
        const cleared = apply(s5.build, beltFieldEdit(1, 'supply_rate', 1, undefined));
        const s6 = seen(cleared);
        expect(s6.facts.beltOf(s6.beltOf(1))!.lanes[0].stated.supply_rate).toBeUndefined();
        expect(s6.facts.beltOf(s6.beltOf(1))!.lanes[0].stated.stack_size).toEqual([{ value: 2, tiles: [1] }]);

        // Header override count excludes unused fields and secondary_setpoint
        expect(beltOverridesOf(s6.beltOf(1), { beltOf: s6.facts.beltOf, unused: [] }).map(o => o.label)).toEqual(['Lane 1: Stack size']);
        expect(beltOverridesOf(s6.beltOf(1), { beltOf: s6.facts.beltOf, unused: [{ entity_number: 1, field: 'stack_size', lane: 1 }] })).toEqual([]);
    });

    it('detects belt tiers and disables tiers missing a counterpart or breaking underground reach', () => {
        expect(beltPieceKindOf('transport-belt')).toBe('belt');
        expect(beltPieceKindOf('turbo-underground-belt')).toBe('underground');
        expect(beltPieceKindOf('fast-splitter')).toBe('splitter');
        expect(beltPieceKindOf('loader-1x1')).toBe('loader');

        expect(beltTierOf('fast-underground-belt', edit_data)).toBe('fast-transport-belt');
        expect(beltTierOf('ee-infinity-loader', edit_data)).toBeNull();

        // Line with loader-1x1: only Yellow is allowed; Red/Blue/Green name the loader
        const loader1x1_build = apply(emptyBuild(), placeEntities([
            at('loader-1x1', 0.5, 0.5, { direction: 4, type: 'input' }),
        ]));
        const s_loader = seen(loader1x1_build);
        const l_ent = s_loader.beltOf(1);
        const l_tier = lineTierOf(l_ent, s_loader.facts.beltOf(l_ent), s_loader.entities, edit_data);
        expect(l_tier).toBe('transport-belt');
        const l_opts = beltTierOptionsOf(
            l_ent,
            l_tier,
            s_loader.entities,
            edit_data,
            edit => edit(s_loader.build, edit_data),
            id => id,
        );
        expect(l_opts.find(o => o.value === 'transport-belt')?.disabled_reason).toBeNull();
        for (const higher of ['fast-transport-belt', 'express-transport-belt', 'turbo-transport-belt']) {
            const reason = l_opts.find(o => o.value === higher)?.disabled_reason;
            expect(reason).toMatch(/loader-1x1/i);
            expect(reason).toContain('#1');
        }

        // Turbo underground pair spanning 9 tiles: lower tiers are disabled because the pair disconnects
        const ug_build = apply(emptyBuild(), placeEntities([
            at('turbo-underground-belt', 0.5, 0.5, { direction: 4, type: 'input' }),
            at('turbo-underground-belt', 10.5, 0.5, { direction: 4, type: 'output' }),
        ]));
        const s_ug = seen(ug_build);
        const ug_ent = s_ug.beltOf(1);
        const ug_opts = beltTierOptionsOf(
            ug_ent,
            'turbo-transport-belt',
            s_ug.entities,
            edit_data,
            edit => edit(s_ug.build, edit_data),
            id => id,
        );
        expect(ug_opts.find(o => o.value === 'turbo-transport-belt')?.disabled_reason).toBeNull();
        expect(ug_opts.find(o => o.value === 'transport-belt')?.disabled_reason).toMatch(/underground/i);
        expect(ug_opts.find(o => o.value === 'fast-transport-belt')?.disabled_reason).toMatch(/underground/i);
        expect(ug_opts.find(o => o.value === 'express-transport-belt')?.disabled_reason).toMatch(/underground/i);
    });

    it('handles unknown mod items and qualities without throwing', () => {
        const label = (item: { name: string; quality: string } | string) =>
            typeof item === 'string' ? item : item.quality === 'normal' ? item.name : `${item.name}:${item.quality}`;
        expect(rawItemDisplay(null, label)).toBe('Empty');
        expect(rawItemDisplay(itemRef('iron-plate', 'rare'), label)).toBe('iron-plate:rare');
        expect(rawItemDisplay({ name: 'mod-item', quality: 'mod-quality' }, label)).toBe('mod-item (mod-quality)');
        expect(rawItemDisplay({ name: 'mod-item', quality: 'normal' }, label)).toBe('mod-item');
    });

    it('parses stack size', () => {
        expect(parseBeltStackSize('')).toEqual({ kind: 'empty' });
        expect(parseBeltStackSize('1')).toEqual({ kind: 'valid', value: 1 });
        expect(parseBeltStackSize('4')).toEqual({ kind: 'valid', value: 4 });
        expect(parseBeltStackSize('0').kind).toBe('invalid');
        expect(parseBeltStackSize('5').kind).toBe('invalid');
        expect(parseBeltStackSize('2.5').kind).toBe('invalid');
        expect(parseBeltStackSize('abc').kind).toBe('invalid');
    });

    it('derives unused flags strictly from facts.unused and explains reasons', () => {
        const belt = { line: 1, tiles: [1, 2], flow_direction: [], lanes: [{ lane: 1 as const, at: null, stated: {} }, { lane: 2 as const, at: null, stated: {} }] as const };
        const entity = { entity_number: 1 } as EntityOf<'belt'>;
        const flags = unusedBeltFlagsOf(entity, belt, {
            unused: [
                { entity_number: 2, field: 'lane_end', lane: 1 },
                { entity_number: 1, field: 'flow_direction' },
            ],
        });
        expect(flags.flow_direction).toBe(true);
        expect(flags.output_end).toBe(false);
        expect(flags.lanes[1].lane_end).toBe(true);
        expect(flags.lanes[1].sharing).toBe(false);
        expect(flags.lanes[2].lane_end).toBe(false);

        expect(unusedLaneReason('lane_end', undefined, true)).toMatch(/secondary setpoint/i);
        expect(unusedLaneReason('supply_rate', [{ value: null, tiles: [1] }], false)).toMatch(/empty/i);
        expect(unusedLaneReason('secondary_setpoint', [{ value: null, tiles: [1] }], false)).toMatch(/empty/i);
        expect(unusedLaneReason('stack_size', undefined, false)).toMatch(/not used/i);
    });

    it('computes calculated stack size from the read row and never guesses on a rowless belt', () => {
        const belt = { line: 10, tiles: [10], flow_direction: [], lanes: [{ lane: 1 as const, at: 0, stated: {} }, { lane: 2 as const, at: 1, stated: {} }] as const };
        const bonuses = { mining_drill_productivity_bonus: 0, inserter_stack_size_bonus: 0, bulk_inserter_capacity_bonus: 0, belt_stack_size_bonus: 3, recipes: {} };
        const row = { id: 1, type: 'transport-belt', lanes: [{ ingredient: null, stack_size: 2 }, { ingredient: null, stack_size: 3 }] } as unknown as Parameters<typeof calculatedStackSizeOf>[2];
        expect(calculatedStackSizeOf(belt, 1, row, 0, false, { single_item_lanes: [], research_bonuses: bonuses })).toBe(2);
        expect(calculatedStackSizeOf(belt, 2, row, 1, false, { single_item_lanes: [], research_bonuses: bonuses })).toBe(3);
        expect(calculatedStackSizeOf(belt, 1, row, 0, true, { single_item_lanes: [{ line: 10, place: 1, lane: 1, feeders: ['inserter'] }], research_bonuses: bonuses })).toBe(1);
        expect(calculatedStackSizeOf(belt, 2, row, 1, true, { single_item_lanes: [{ line: 10, place: 1, lane: 1, feeders: ['inserter'] }], research_bonuses: bonuses })).toBe(4);
        expect(calculatedStackSizeOf(belt, 2, null, null, false, { single_item_lanes: [], research_bonuses: bonuses })).toBeNull();
    });

    it('collects belt connections including whole_rows fallback outside a section', () => {
        const build = apply(
            emptyBuild(),
            placeEntities([
                at('infinity-chest', -0.5, 0.5, { infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }] } }),
                at('stack-inserter', 0.5, 0.5, { direction: 12 }), // 2: drops east onto belt 3
                at('turbo-transport-belt', 1.5, 0.5, { direction: 4 }), // 3
                at('stack-inserter', 1.5, 1.5, { direction: 0 }), // 4: picks north from belt 3 into machine 5
                at('assembling-machine-3', 1.5, 3.5), // 5
            ]),
            stateEdit([5], { recipe: { name: 'iron-gear-wheel', quality: 'normal' } }),
            stateBeltEdit(3, { lanes: { 1: { item: itemRef('iron-plate') }, 2: { item: null } } }),
        );
        const s = seen(build);
        const belt = s.beltOf(3);
        const conns = beltConnectionsOf(belt, s.entities, s.facts);
        expect(conns.incoming_inserters.map(entry => entry.ref.type)).toEqual(['inserter']);
        expect(conns.incoming_inserters[0].other_end).toEqual({ type: 'chest', id: 1 });
        expect(conns.outgoing_inserters.map(entry => entry.ref.type)).toEqual(['inserter']);
        expect(conns.outgoing_inserters[0].other_end).toEqual({ type: 'machine', id: 1 });
        expect(conns.outgoing_inserters[0].near_lane).toBe(2);
        expect(conns.outgoing_inserters[0].lane).toBeUndefined();
        expect(conns.connected_machines).toEqual([{ type: 'machine', id: 1 }]);
        expect(beltStrategyLabelOf(belt.row)).toBe('Normal');
        expect(beltStrategyLabelOf(null)).toBe('—');
    });
});
