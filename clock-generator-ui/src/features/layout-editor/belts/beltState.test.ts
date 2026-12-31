import { describe, expect, it } from 'vitest';
import * as engine from 'clock-generator/browser';
import { itemRef, placeEntities, type LayoutEdit, type NewEntity } from 'clock-generator/light';
import type { LayoutBuild } from 'clock-generator/browser';
import { cableLayout } from '@/test/layoutBuild';
import { editLayout, editLayoutSetpoint, emptyLayoutForm, layoutForm } from '@/utils/configForm/layoutForm';
import { stateBeltEdit } from '../model/belts';
import { editorEntitiesOf, type EntityOf } from '../model/entities';
import { chooseSectionEdit, factsOf } from '../model/facts';
import { calculatedValueOf, resolvedFieldOf } from '../model/resolved';
import { stateEdit } from '../model/statements';
import {
    beltConnectionsOf,
    beltFieldEdit,
    beltOverridesOf,
    beltPieceKindOf,
    beltRowOf,
    beltStrategyLabelOf,
    beltTierOf,
    beltTierOptionsOf,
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

    it('reads calculated override values strictly from read.stated and matches the row after Reset across in-section, outside-section, held-back, and splitter belts', () => {
        const withSetpoint = (build: LayoutBuild, item: string, copies: number): LayoutBuild => editLayoutSetpoint(
            layoutForm(build, null),
            { item: itemRef(item), items_per_second: 1, copies },
            (form, change) => {
                const out = change(form._layout!.build);
                return out.kind === 'edited' ? editLayout(form, out.build) : null;
            },
        )._layout!.build;
        const unit = (dx: number) => [
            at('turbo-transport-belt', dx + 0.5, 0.5, { direction: 4 }),
            at('stack-inserter', dx + 0.5, 1.5, { direction: 0 }),
            at('assembling-machine-3', dx + 0.5, 3.5),
        ];
        const gear_unit = [
            at('turbo-transport-belt', 0.5, 0.5, { direction: 4 }), // 1: iron-plate input belt
            at('stack-inserter', 0.5, 1.5, { direction: 0 }), // 2
            at('assembling-machine-3', 0.5, 3.5), // 3: gear assembler
            at('fast-inserter', 0.5, 5.5, { direction: 0 }), // 4: regular inserter drops gears (stack size 1!)
            at('turbo-transport-belt', 0.5, 6.5, { direction: 4 }), // 5: gear output belt
        ];
        const cable_unit = unit(10);
        const mkBuild = (section?: { entities: number[] }) => {
            const b = apply(
                emptyBuild(),
                placeEntities([...gear_unit, ...cable_unit]),
                stateEdit([3], { recipe: { name: 'iron-gear-wheel', quality: 'normal' } }),
                stateEdit([8], { recipe: { name: 'copper-cable', quality: 'normal' } }),
                stateBeltEdit(1, { lanes: { 1: { item: itemRef('iron-plate') }, 2: { item: null } } }),
                stateBeltEdit(6, { lanes: { 1: { item: itemRef('copper-plate') }, 2: { item: null } } }),
                ...(section ? [chooseSectionEdit(section)] : []),
            );
            return withSetpoint(b, 'copper-cable', 2);
        };

        const cases: {
            label: string;
            base: LayoutBuild;
            tile: number;
            field: 'flow_direction' | 'stack_size' | 'supply_rate' | 'lane_end' | 'sharing';
            lane: 1 | 2 | null;
            override_value: unknown;
        }[] = [
            // In chosen section (belt 6)
            { label: 'in-section flow_direction', base: mkBuild({ entities: [6, 7, 8] }), tile: 6, field: 'flow_direction', lane: null, override_value: 8 },
            { label: 'in-section stack_size', base: mkBuild({ entities: [6, 7, 8] }), tile: 6, field: 'stack_size', lane: 1, override_value: 2 },
            { label: 'in-section supply_rate', base: mkBuild({ entities: [6, 7, 8] }), tile: 6, field: 'supply_rate', lane: 1, override_value: 15 },
            { label: 'in-section lane_end', base: mkBuild({ entities: [6, 7, 8] }), tile: 6, field: 'lane_end', lane: 1, override_value: 'infinite' },
            { label: 'in-section sharing', base: mkBuild({ entities: [6, 7, 8] }), tile: 6, field: 'sharing', lane: 1, override_value: 'per_copy' },
            // Outside chosen section: gear output belt (tile 5, fast inserter drops onto far lane 2 -> stack_size 1!)
            { label: 'outside-section stack_size (gear output belt)', base: mkBuild({ entities: [6, 7, 8] }), tile: 5, field: 'stack_size', lane: 2, override_value: 2 },
            { label: 'outside-section lane_end', base: mkBuild({ entities: [6, 7, 8] }), tile: 1, field: 'lane_end', lane: 1, override_value: 'infinite' },
            { label: 'outside-section sharing', base: mkBuild({ entities: [6, 7, 8] }), tile: 1, field: 'sharing', lane: 1, override_value: 'per_copy' },
            // Held back by an open lane-item question (electronic-circuit without lane items)
            ...(() => {
                const hb = withSetpoint(
                    apply(
                        emptyBuild(),
                        placeEntities([
                            at('turbo-transport-belt', 0.5, 0.5, { direction: 4 }), // 1
                            at('stack-inserter', 0.5, 1.5, { direction: 0 }), // 2
                            at('assembling-machine-3', 0.5, 3.5), // 3
                        ]),
                        stateEdit([3], { recipe: { name: 'electronic-circuit', quality: 'normal' } }),
                    ),
                    'electronic-circuit',
                    2,
                );
                return [
                    { label: 'held-back stack_size', base: hb, tile: 1, field: 'stack_size' as const, lane: 1 as const, override_value: 2 },
                    { label: 'held-back lane_end', base: hb, tile: 1, field: 'lane_end' as const, lane: 1 as const, override_value: 'infinite' },
                    { label: 'held-back sharing', base: hb, tile: 1, field: 'sharing' as const, lane: 1 as const, override_value: 'per_copy' },
                ];
            })(),
            // Splitter line (lane_lines === null)
            ...(() => {
                const sp = apply(emptyBuild(), placeEntities([at('turbo-splitter', 0.5, 1.0, { direction: 4 })]));
                return [
                    { label: 'splitter flow_direction', base: sp, tile: 1, field: 'flow_direction' as const, lane: null, override_value: 4 },
                    { label: 'splitter stack_size', base: sp, tile: 1, field: 'stack_size' as const, lane: 1 as const, override_value: 2 },
                ];
            })(),
        ];

        for (const c of cases) {
            const with_override = apply(c.base, beltFieldEdit(c.tile, c.field, c.lane, c.override_value));
            const s_over = seen(with_override);
            const ent_over = s_over.beltOf(c.tile);
            const belt_over = s_over.facts.beltOf(ent_over)!;
            const reset_names = c.field === 'flow_direction'
                ? calculatedValueOf(resolvedFieldOf(ent_over, s_over.facts, 'flow_direction'))
                : c.lane === null
                    ? null
                    : calculatedValueOf(resolvedFieldOf(ent_over, s_over.facts, c.field, c.lane));

            const after_reset = apply(with_override, beltFieldEdit(c.tile, c.field, c.lane, undefined));
            const s_reset = seen(after_reset);
            const ent_reset = s_reset.beltOf(c.tile);
            const row_reset = beltRowOf(ent_reset, s_reset.facts);
            const at_reset = c.lane === null ? null : belt_over.lanes[c.lane - 1].at;
            const lane_reset = row_reset !== null && at_reset !== null ? row_reset.lanes[at_reset] : null;
            const value_after = c.field === 'flow_direction'
                ? row_reset?.flow_direction ?? null
                : c.field === 'stack_size'
                    ? lane_reset?.stack_size ?? null
                    : c.field === 'lane_end'
                        ? lane_reset?.lane_end?.kind ?? null
                        : c.field === 'sharing'
                            ? lane_reset?.sharing ?? null
                            : null;

            if (c.label === 'outside-section stack_size (gear output belt)') {
                expect(reset_names, c.label).toBe(1);
                expect(value_after, c.label).toBe(1);
            }
            if (reset_names !== null) {
                expect(reset_names, c.label).toBe(value_after);
            }
        }

        // Secondary setpoint beside stated lane_end clears calculated lane_end (Reset names no value)
        const with_both = apply(
            mkBuild({ entities: [6, 7, 8] }),
            beltFieldEdit(6, 'lane_end', 1, 'infinite'),
            beltFieldEdit(6, 'secondary_setpoint', 1, 5),
        );
        const s_both = seen(with_both);
        expect(resolvedFieldOf(s_both.beltOf(6), s_both.facts, 'lane_end', 1).calculated).toEqual({ kind: 'none' });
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
