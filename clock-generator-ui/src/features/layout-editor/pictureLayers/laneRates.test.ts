import { describe, expect, it } from 'vitest';
import { itemRef } from 'clock-generator/light';
import { beltLabelsOf } from '@/utils/layoutBeltLabels';
import { LAYOUT_TILE_PX } from '@/utils/layoutBounds';
import { DEFAULT_LOOK } from '@/utils/layoutLook';
import { routeLodOf } from '@/utils/layoutRouteCanvas';
import { routeSceneOf, type RoutePiece } from '@/utils/layoutRouteScene';
import type { EditorEntity, EntityOf } from '../model/entities';
import type { BuildFacts } from '../model/facts';
import type { StatedBelt } from '../model/belts';
import { beltTargetRatesOf } from './laneRates';
import type { OutputsByMachine } from './machineRates';

const iron = itemRef('iron-plate');
const copper = itemRef('copper-plate');

const beltOf = (entity_number: number, id: number, lanes: [ReturnType<typeof itemRef> | null, ReturnType<typeof itemRef> | null]): EntityOf<'belt'> => ({
    key: `entity:${entity_number}`,
    entity_number,
    kind: 'belt',
    id,
    label: `Belt ${id}`,
    prototype: 'transport-belt',
    placed: { entity_number, name: 'transport-belt', position: { x: 0.5, y: 0.5 }, direction: 4 },
    stated: {},
    row: { id, lanes: lanes.map(ingredient => ({ ingredient, stack_size: 1 })) } as unknown as EntityOf<'belt'>['row'],
});

const inserterOf = (entity_number: number, id: number, row: Record<string, unknown>): EntityOf<'inserter'> => ({
    key: `entity:${entity_number}`,
    entity_number,
    kind: 'inserter',
    id,
    label: `Inserter ${id}`,
    prototype: 'fast-inserter',
    placed: { entity_number, name: 'fast-inserter', position: { x: 0.5, y: 0.5 }, direction: 4 },
    stated: {},
    row: { id, ...row } as unknown as EntityOf<'inserter'>['row'],
});

const drillOf = (entity_number: number, id: number, belt_id: number): EntityOf<'drill'> => ({
    key: `entity:${entity_number}`,
    entity_number,
    kind: 'drill',
    id,
    label: `Drill ${id}`,
    prototype: 'electric-mining-drill',
    placed: { entity_number, name: 'electric-mining-drill', position: { x: 0.5, y: 0.5 } },
    stated: {},
    row: { id, target: { type: 'belt', id: belt_id, drop: { lane: 1, position: 0 } } } as unknown as EntityOf<'drill'>['row'],
});

const factsWithBelts = (by_entity: Record<number, StatedBelt>): Pick<BuildFacts, 'beltOf'> => ({
    beltOf: ({ entity_number }) => by_entity[entity_number] ?? null,
});

const statedLine = (line: number, at: [number, number]): StatedBelt => ({
    line,
    tiles: [line],
    flow_direction: [],
    lanes: [{ lane: 1, at: at[0], stated: {} }, { lane: 2, at: at[1], stated: {} }],
});

describe('beltTargetRatesOf', () => {
    it('assigns exact machine output rates per physical lane using `at` mapping', () => {
        const belt = beltOf(1, 1, [iron, copper]);
        const ins1 = inserterOf(10, 1, { source: { type: 'machine', id: 1 }, sink: { type: 'belt', id: 1, drop: { lane: 1, position: 0 } } });
        const ins2 = inserterOf(11, 2, { source: { type: 'machine', id: 2 }, sink: { type: 'belt', id: 1, drop: { lane: 2, position: 0 } } });
        const outputs: OutputsByMachine = new Map([
            [1, [{ item_name: iron, rate_per_second: 2.5 }]],
            [2, [{ item_name: copper, rate_per_second: 4 }]],
        ]);
        // Swapped `at`: physical lane 1 is config index 1 (copper), physical lane 2 is config index 0 (iron)
        const rates = beltTargetRatesOf([belt, ins1, ins2], factsWithBelts({ 1: statedLine(1, [1, 0]) }), outputs);
        expect(rates.get(1)).toEqual({ kind: 'lanes', lane1: 4, lane2: 2.5 });
    });

    it('keeps known per-lane splits when both lanes carry the same item and drops are explicit', () => {
        const belt = beltOf(1, 1, [iron, iron]);
        const ins1 = inserterOf(10, 1, { source: { type: 'machine', id: 1 }, sink: { type: 'belt', id: 1, drop: { lane: 1, position: 0 } } });
        const ins2 = inserterOf(11, 2, { source: { type: 'machine', id: 2 }, sink: { type: 'belt', id: 1, drop: { lane: 2, position: 0 } } });
        const outputs: OutputsByMachine = new Map([
            [1, [{ item_name: iron, rate_per_second: 3 }]],
            [2, [{ item_name: iron, rate_per_second: 1.5 }]],
        ]);
        const rates = beltTargetRatesOf([belt, ins1, ins2], factsWithBelts({ 1: statedLine(1, [0, 1]) }), outputs);
        expect(rates.get(1)).toEqual({ kind: 'lanes', lane1: 3, lane2: 1.5 });
    });

    it('returns unknown for shared belts when copies !== 1 and keeps per-copy rates for per_copy belts', () => {
        const shared_belt = beltOf(1, 1, [iron, null]);
        shared_belt.row!.lanes[0] = { ingredient: iron, stack_size: 1, sharing: 'shared' } as NonNullable<EntityOf<'belt'>['row']>['lanes'][0];
        const per_copy_belt = beltOf(2, 2, [iron, null]);
        per_copy_belt.row!.lanes[0] = { ingredient: iron, stack_size: 1, sharing: 'per_copy' } as NonNullable<EntityOf<'belt'>['row']>['lanes'][0];
        const ins1 = inserterOf(10, 1, { source: { type: 'machine', id: 1 }, sink: { type: 'belt', id: 1, drop: { lane: 1, position: 0 } } });
        const ins2 = inserterOf(11, 2, { source: { type: 'machine', id: 2 }, sink: { type: 'belt', id: 2, drop: { lane: 1, position: 0 } } });
        const outputs: OutputsByMachine = new Map([
            [1, [{ item_name: iron, rate_per_second: 1 }]],
            [2, [{ item_name: iron, rate_per_second: 1 }]],
        ]);
        const rates = beltTargetRatesOf([shared_belt, per_copy_belt, ins1, ins2], factsWithBelts({
            1: statedLine(1, [0, 1]),
            2: statedLine(2, [0, 1]),
        }), outputs, 2);
        expect(rates.get(1)).toEqual({ kind: 'unknown' });
        expect(rates.get(2)).toEqual({ kind: 'lanes', lane1: 1, lane2: null });
    });

    it('returns combined total when lane split is unknown (either-lane drop)', () => {
        const belt = beltOf(1, 1, [iron, iron]);
        const ins1 = inserterOf(10, 1, { source: { type: 'machine', id: 1 }, sink: { type: 'belt', id: 1, drop: { lane: 1, position: 0 } } });
        const ins2 = inserterOf(11, 2, { source: { type: 'machine', id: 2 }, sink: { type: 'belt', id: 1 } });
        const outputs: OutputsByMachine = new Map([
            [1, [{ item_name: iron, rate_per_second: 3 }]],
            [2, [{ item_name: iron, rate_per_second: 1.5 }]],
        ]);
        const rates = beltTargetRatesOf([belt, ins1, ins2], factsWithBelts({ 1: statedLine(1, [0, 1]) }), outputs);
        expect(rates.get(1)).toEqual({ kind: 'combined', total: 4.5 });
    });

    it('returns unknown for external input belts, drill feeds, chest feeds, and multi-inserter machine outputs', () => {
        const input_belt = beltOf(1, 1, [iron, null]);
        const drill_belt = beltOf(2, 2, [iron, null]);
        const chest_belt = beltOf(3, 3, [iron, null]);
        const split_belt = beltOf(4, 4, [iron, null]);
        const entities: EditorEntity[] = [
            input_belt,
            drill_belt, drillOf(20, 1, 2),
            chest_belt, inserterOf(30, 1, { source: { type: 'chest', id: 1 }, sink: { type: 'belt', id: 3, drop: { lane: 1, position: 0 } } }),
            split_belt,
            inserterOf(40, 2, { source: { type: 'machine', id: 1 }, sink: { type: 'belt', id: 4, drop: { lane: 1, position: 0 } } }),
            inserterOf(41, 3, { source: { type: 'machine', id: 1 }, sink: { type: 'belt', id: 4, drop: { lane: 2, position: 0 } } }),
        ];
        const outputs: OutputsByMachine = new Map([[1, [{ item_name: iron, rate_per_second: 5 }]]]);
        const rates = beltTargetRatesOf(entities, factsWithBelts({
            1: statedLine(1, [0, 1]),
            2: statedLine(2, [0, 1]),
            3: statedLine(3, [0, 1]),
            4: statedLine(4, [0, 1]),
        }), outputs);
        expect(rates.get(1)).toEqual({ kind: 'unknown' });
        expect(rates.get(2)).toEqual({ kind: 'unknown' });
        expect(rates.get(3)).toEqual({ kind: 'unknown' });
        expect(rates.get(4)).toEqual({ kind: 'unknown' });
    });

    it('renders lane rates, totals, and dashes in belt labels only when enabled and not in overview', () => {
        const piece: RoutePiece = { entity_number: 1, line: 1, kind: 'belt', x: 0.5, y: 0.5, width: 1, height: 1, direction: 4, lanes: [{ items: [iron] }, { items: [copper] }] };
        const scene = routeSceneOf({ pieces: [piece], lines: [{ first: 1, place: 1 }] });
        const words = (scale: number, belt_rates: Parameters<typeof beltLabelsOf>[0]['belt_rates']) =>
            beltLabelsOf({ scene, camera: { x: 200, y: 200, zoom: scale / LAYOUT_TILE_PX }, size: { width: 800, height: 600 }, look: DEFAULT_LOOK, show_lane_rates: true, lod: routeLodOf(scale), belt_rates })
                .map(label => label.parts.map(part => 'text' in part ? part.text : part.thing.name));

        expect(words(24, new Map([[1, { kind: 'lanes', lane1: 2.5, lane2: null }]]))).toEqual([['B1', 'L1', 'iron-plate', '2.5/s', 'L2', 'copper-plate', '—']]);
        expect(words(24, new Map([[1, { kind: 'combined', total: 4.5 }]]))).toEqual([['B1', 'iron-plate', 'copper-plate', '4.5/s total']]);
        expect(words(24, new Map([[1, { kind: 'unknown' }]]))).toEqual([['B1', 'iron-plate', 'copper-plate', '—']]);
        expect(words(5, new Map([[1, { kind: 'lanes', lane1: 2.5, lane2: 4 }]]))).toEqual([['B1', 'iron-plate']]);
    });
});
