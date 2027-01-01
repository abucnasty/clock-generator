import { describe, expect, it } from 'vitest';
import type { DropLane } from 'clock-generator/browser';
import { itemRef } from 'clock-generator/light';
import { machineBox } from '@/test/routeScenes';
import { routeSceneOf, type RoutePiece } from '@/utils/layoutRouteScene';
import type { EditorEntity, EntityOf } from '../model/entities';
import type { BuildFacts } from '../model/facts';
import type { StatedBelt } from '../model/belts';
import { beltLaneAt, beltTraceRouteOf } from './beltRoute';

const piece = (over: Partial<RoutePiece> & { entity_number: number; x: number; y: number }): RoutePiece => ({
    line: 1,
    kind: 'belt',
    width: 1,
    height: 1,
    direction: 4, // east: lane 1 is north (y - 0.22), lane 2 is south (y + 0.22)
    ...over,
});

const beltEntity = (entity_number: number, id: number): EntityOf<'belt'> => ({
    key: `entity:${entity_number}`,
    entity_number,
    kind: 'belt',
    id,
    label: `Belt ${id}`,
    prototype: 'transport-belt',
    placed: { entity_number, name: 'transport-belt', position: { x: 0.5, y: 0.5 }, direction: 4 },
    stated: {},
    row: { id, lanes: [{ ingredient: itemRef('iron-plate'), stack_size: 1 }, { ingredient: itemRef('copper-plate'), stack_size: 1 }] } as unknown as EntityOf<'belt'>['row'],
});

const inserterEntity = (
    entity_number: number,
    id: number,
    row: Record<string, unknown>,
): EntityOf<'inserter'> => ({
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

const machineEntity = (entity_number: number, id: number): EntityOf<'machine'> => ({
    key: `entity:${entity_number}`,
    entity_number,
    kind: 'machine',
    id,
    label: `Machine ${id}`,
    prototype: 'assembling-machine-2',
    placed: { entity_number, name: 'assembling-machine-2', position: { x: 2.5, y: 2.5 } },
    stated: {},
    row: { id, recipe: { name: 'electronic-circuit', quality: 'normal' }, crafting_speed: 1, productivity: 0 } as unknown as EntityOf<'machine'>['row'],
});

const factsWith = (drop_lanes: readonly DropLane[] = []): Pick<BuildFacts, 'beltOf' | 'whole_rows' | 'drop_lanes'> => ({
    beltOf: (): StatedBelt => ({
        line: 1,
        tiles: [1, 2],
        flow_direction: [],
        lanes: [
            { lane: 1, at: 0, stated: {} },
            { lane: 2, at: 1, stated: {} },
        ],
    }),
    whole_rows: null,
    drop_lanes,
});

describe('beltLaneAt', () => {
    it('identifies lane 1 and lane 2 on straight belts, curves, and undergrounds, and returns null for splitters and center hits', () => {
        const east = piece({ entity_number: 1, x: 0.5, y: 0.5, direction: 4 });
        expect(beltLaneAt(east, { x: 0.5, y: 0.25 })).toBe(1);
        expect(beltLaneAt(east, { x: 0.5, y: 0.75 })).toBe(2);
        expect(beltLaneAt(east, { x: 0.5, y: 0.5 })).toBeNull();

        const west = piece({ entity_number: 2, x: 0.5, y: 0.5, direction: 12 });
        expect(beltLaneAt(west, { x: 0.5, y: 0.75 })).toBe(1);
        expect(beltLaneAt(west, { x: 0.5, y: 0.25 })).toBe(2);

        const curve = piece({ entity_number: 3, x: 0.5, y: 0.5, direction: 4, shape: 'left' });
        // Entering from north (travelling south) turning left to east: lane 1 is inner (north-east), lane 2 is outer (south-west)
        expect(beltLaneAt(curve, { x: 0.72, y: 0.28 })).toBe(1);
        expect(beltLaneAt(curve, { x: 0.28, y: 0.72 })).toBe(2);

        const ug = piece({ entity_number: 4, x: 0.5, y: 0.5, direction: 4, kind: 'underground', end: 'output' });
        expect(beltLaneAt(ug, { x: 0.8, y: 0.28 })).toBe(1);
        expect(beltLaneAt(ug, { x: 0.8, y: 0.72 })).toBe(2);

        const splitter = piece({ entity_number: 5, x: 0.5, y: 1, direction: 4, kind: 'splitter', height: 2 });
        expect(beltLaneAt(splitter, { x: 0.5, y: 0.25 })).toBeNull();
    });
});

describe('beltTraceRouteOf', () => {
    const iron = itemRef('iron-plate');
    const copper = itemRef('copper-plate');

    it('separates drops by physical lane using `layout.drop_lanes` and marks unknown drops dashed', () => {
        const belt = beltEntity(1, 1);
        const drop_1 = inserterEntity(10, 1, {
            source: { type: 'machine', id: 1 },
            sink: { type: 'belt', id: 1 },
        });
        const drop_2 = inserterEntity(11, 2, {
            source: { type: 'machine', id: 2 },
            sink: { type: 'belt', id: 1 },
        });
        const m1 = machineEntity(20, 1);
        const m2 = machineEntity(21, 2);
        const entities: EditorEntity[] = [belt, drop_1, drop_2, m1, m2];
        const scene = routeSceneOf({
            pieces: [piece({ entity_number: 1, x: 0.5, y: 0.5, lanes: [{ items: [copper] }, { items: [iron] }] })],
            lines: [{ first: 1, place: 1 }],
            layout: {
                boxes: [
                    machineBox(1, 1, 1),
                    machineBox(2, 5, 1),
                ],
                inserters: [
                    { id: 1, number: 1, x: 1, y: 3, direction: 0, ends: [], same_place: [] },
                    { id: 2, number: 2, x: 5, y: 3, direction: 0, ends: [], same_place: [] },
                ],
                not_clocked: [],
            },
        });
        const by_key = new Map(scene.by_key);
        by_key.set(belt.key, scene.by_key.get('piece:1')!);
        by_key.set(drop_1.key, scene.by_key.get('inserter:1')!);
        by_key.set(drop_2.key, scene.by_key.get('inserter:2')!);
        by_key.set(m1.key, scene.by_key.get('machine:1')!);
        by_key.set(m2.key, scene.by_key.get('machine:2')!);
        const keyed_scene = { ...scene, by_key };

        // Real read gives `drop_lanes` by inserter and piece entity number (never `sink.drop`)
        const drop_lanes: DropLane[] = [
            { inserter: 10, piece: 1, line: 1 },
            { inserter: 11, piece: 1, line: 2 },
        ];
        const lane1 = beltTraceRouteOf(keyed_scene, entities, belt, 1, factsWith(drop_lanes));
        expect(lane1.beside_certain).toHaveLength(2); // inserter 10 + machine 1
        expect(lane1.beside_uncertain).toHaveLength(0);
        expect(lane1.inserter_count).toBe(1);
        expect(lane1.machine_count).toBe(1);

        const lane2 = beltTraceRouteOf(keyed_scene, entities, belt, 2, factsWith(drop_lanes));
        expect(lane2.beside_certain).toHaveLength(2); // inserter 11 + machine 2
        expect(lane2.beside_uncertain).toHaveLength(0);

        // When `drop_lanes` reports `line: null`, drops stay dashed (uncertain)
        const unknown = beltTraceRouteOf(keyed_scene, entities, belt, 1, factsWith([
            { inserter: 10, piece: 1, line: null },
            { inserter: 11, piece: 1, line: null },
        ]));
        expect(unknown.beside_certain).toHaveLength(0);
        expect(unknown.beside_uncertain).toHaveLength(4);
    });

    it('marks ambiguous pickups as dashed and matches unique whitelist filters cleanly', () => {
        const belt = beltEntity(1, 1);
        const unfiltered = inserterEntity(10, 1, {
            source: { type: 'belt', id: 1, near_lane: 1 },
            sink: { type: 'machine', id: 1 },
        });
        const iron_only = inserterEntity(11, 2, {
            source: { type: 'belt', id: 1, near_lane: 2 },
            sink: { type: 'machine', id: 2 },
            filters: [iron],
            filter_mode: 'whitelist',
        });
        const m1 = machineEntity(20, 1);
        const m2 = machineEntity(21, 2);
        const entities: EditorEntity[] = [belt, unfiltered, iron_only, m1, m2];
        const scene = routeSceneOf({
            pieces: [piece({ entity_number: 1, x: 0.5, y: 0.5, lanes: [{ items: [iron] }, { items: [copper] }] })],
            lines: [{ first: 1, place: 1 }],
            layout: {
                boxes: [
                    machineBox(1, 1, 1),
                    machineBox(2, 5, 1),
                ],
                inserters: [
                    { id: 1, number: 1, x: 1, y: 3, direction: 0, ends: [], same_place: [] },
                    { id: 2, number: 2, x: 5, y: 3, direction: 0, ends: [], same_place: [] },
                ],
                not_clocked: [],
            },
        });
        const by_key = new Map(scene.by_key);
        by_key.set(belt.key, scene.by_key.get('piece:1')!);
        by_key.set(unfiltered.key, scene.by_key.get('inserter:1')!);
        by_key.set(iron_only.key, scene.by_key.get('inserter:2')!);
        by_key.set(m1.key, scene.by_key.get('machine:1')!);
        by_key.set(m2.key, scene.by_key.get('machine:2')!);
        const keyed_scene = { ...scene, by_key };

        const lane1 = beltTraceRouteOf(keyed_scene, entities, belt, 1, factsWith());
        expect(lane1.beside_certain).toHaveLength(2); // iron_only + m2
        expect(lane1.beside_uncertain).toHaveLength(2); // unfiltered + m1

        const lane2 = beltTraceRouteOf(keyed_scene, entities, belt, 2, factsWith());
        expect(lane2.beside_certain).toHaveLength(0); // iron_only excluded from copper lane
        expect(lane2.beside_uncertain).toHaveLength(2); // unfiltered + m1
    });

    it('excludes blocked lanes and keeps the remaining lane certain for blacklist filters', () => {
        const belt = beltEntity(1, 1);
        const block_copper = inserterEntity(10, 1, {
            source: { type: 'belt', id: 1 },
            sink: { type: 'machine', id: 1 },
            filters: [copper],
            filter_mode: 'blacklist',
        });
        const m1 = machineEntity(20, 1);
        const entities: EditorEntity[] = [belt, block_copper, m1];
        const scene = routeSceneOf({
            pieces: [piece({ entity_number: 1, x: 0.5, y: 0.5, lanes: [{ items: [copper] }, { items: [iron] }] })],
            lines: [{ first: 1, place: 1 }],
            layout: {
                boxes: [machineBox(1, 1, 1)],
                inserters: [{ id: 1, number: 1, x: 1, y: 3, direction: 0, ends: [], same_place: [] }],
                not_clocked: [],
            },
        });
        const by_key = new Map(scene.by_key);
        by_key.set(belt.key, scene.by_key.get('piece:1')!);
        by_key.set(block_copper.key, scene.by_key.get('inserter:1')!);
        by_key.set(m1.key, scene.by_key.get('machine:1')!);
        const keyed_scene = { ...scene, by_key };

        const lane1 = beltTraceRouteOf(keyed_scene, entities, belt, 1, factsWith());
        expect(lane1.beside_certain).toHaveLength(0);
        expect(lane1.beside_uncertain).toHaveLength(0);

        const lane2 = beltTraceRouteOf(keyed_scene, entities, belt, 2, factsWith());
        expect(lane2.beside_certain).toHaveLength(2);
        expect(lane2.beside_uncertain).toHaveLength(0);
    });

    it('marks non-empty lane pickup certain when the other lane is known empty', () => {
        const belt = beltEntity(1, 1);
        const taker = inserterEntity(10, 1, {
            source: { type: 'belt', id: 1 },
            sink: { type: 'machine', id: 1 },
        });
        const m1 = machineEntity(20, 1);
        const entities: EditorEntity[] = [belt, taker, m1];
        const scene = routeSceneOf({
            pieces: [piece({ entity_number: 1, x: 0.5, y: 0.5, lanes: [{ items: [iron] }, { items: [] }] })],
            lines: [{ first: 1, place: 1 }],
            layout: {
                boxes: [machineBox(1, 1, 1)],
                inserters: [{ id: 1, number: 1, x: 1, y: 3, direction: 0, ends: [], same_place: [] }],
                not_clocked: [],
            },
        });
        const by_key = new Map(scene.by_key);
        by_key.set(belt.key, scene.by_key.get('piece:1')!);
        by_key.set(taker.key, scene.by_key.get('inserter:1')!);
        by_key.set(m1.key, scene.by_key.get('machine:1')!);
        const keyed_scene = { ...scene, by_key };

        const lane1 = beltTraceRouteOf(keyed_scene, entities, belt, 1, factsWith());
        expect(lane1.beside_certain).toHaveLength(2);
        expect(lane1.beside_uncertain).toHaveLength(0);

        const lane2 = beltTraceRouteOf(keyed_scene, entities, belt, 2, factsWith());
        expect(lane2.beside_certain).toHaveLength(0);
        expect(lane2.beside_uncertain).toHaveLength(0);
    });
});
