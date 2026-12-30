import { expect, it } from 'vitest';
import data from 'clock-generator/resources/data-filtered.json';
import { workerAnswerOfEntities } from '../test/madeBuild';
import { recordingContext } from '../test/routeScenes';
import { entityKey, entitySceneOf } from './layoutEntityScene';
import { paintRouteScene } from './layoutRouteCanvas';
import { entityKindOf, tileSizeOf } from './layoutSizes';

const FOOTPRINTS: Record<string, { type: string; tile_width: number; tile_height: number }> = data.entity_footprint;
const VEHICLES = ['car', 'tank', 'cargo-wagon'];
/** How much more the import says it read once this entity stands where an inserter drops a machine's product */
const readsOf = (name: string) => {
    const { tile_width, tile_height } = FOOTPRINTS[name];
    const feeds = [
        { entity_number: 1, name: 'assembling-machine-2', position: { x: -2.5, y: 0.5 }, recipe: 'iron-gear-wheel' },
        { entity_number: 2, name: 'inserter', position: { x: -0.5, y: 0.5 }, direction: 12 },
    ];
    const countOf = (...more: object[]) => workerAnswerOfEntities([...feeds, ...more]).read.reduce((sum, { count }) => sum + count, 0);
    return countOf({ entity_number: 3, name, position: { x: tile_width / 2, y: tile_height / 2 }, recipe: 'iron-gear-wheel' }) - countOf();
};

it('has a size and draws something for every entity that the import reads', () => {
    // the import refuses a build with a lab whole
    const read = Object.keys(FOOTPRINTS).filter(name => FOOTPRINTS[name].type !== 'lab' && readsOf(name) > 0);
    // each has a kind, so none is `other`, and every kind is among them
    expect(new Set(read.map(entityKindOf))).toEqual(new Set(['machine', 'drill', 'silo', 'chest', 'vehicle', 'beacon', 'inserter', 'belt', 'underground', 'splitter', 'loader']));
    // the table has more than one reading alone counts, such as the crusher
    for (const name of Object.keys(FOOTPRINTS).filter(name => entityKindOf(name) !== 'other')) {
        const { tile_width, tile_height } = FOOTPRINTS[name];
        // a vehicle has the size of its body, not a number of tiles
        if (!VEHICLES.includes(name)) expect(tileSizeOf(name), name).toEqual([tile_width, tile_height]);
        else expect(tileSizeOf(name), name).not.toBeNull();
        const scene = entitySceneOf({ entities: [{ entity_number: 7, name, position: { x: 0, y: 0 } }] });
        const context = recordingContext();
        const { drawn } = paintRouteScene(context, scene, { camera: { x: 200, y: 200, zoom: 1 }, width: 400, height: 400 }, { plain: true });
        expect([...scene.by_key.keys()], name).toEqual([entityKey(7)]);
        expect(drawn, name).toBe(1);
    }
});

it('turns an entity that faces east, joins belts once they were read, and draws what the import does not read as one tile', () => {
    const entities = [
        { entity_number: 3, name: 'splitter', position: { x: 0.5, y: 1 }, direction: 4 },
        { entity_number: 4, name: 'transport-belt', position: { x: 1.5, y: 0.5 }, direction: 8 },
        { entity_number: 5, name: 'medium-electric-pole', position: { x: 4.5, y: 0.5 } },
        { entity_number: 6, name: 'cargo-wagon', position: { x: 10, y: 0 }, orientation: 0.25 },
    ];
    const scene = entitySceneOf({ entities, pieces: new Map([[4, { line: 4, shape: 'right' }]]), lines: [{ first: 4, place: 2 }] });
    expect(scene.by_entity.get(3)).toMatchObject({ kind: 'splitter', width: 1, height: 2 });
    expect(scene.by_entity.get(4)).toMatchObject({ shape: 'right', line: 4 });
    expect(scene.boxes.map(({ name, kind, width, height }) => ({ name, kind, width, height }))).toEqual([
        { name: 'medium-electric-pole', kind: 'other', width: 1, height: 1 },
        { name: 'cargo-wagon', kind: 'chest', width: 5.4, height: 1.4 },
    ]);
});

it('prints the number of a machine once it is in the blueprint, not while it is in the hand', () => {
    const textsOf = (entity_number: number) => {
        const context = recordingContext();
        const scene = entitySceneOf({ entities: [{ entity_number, name: 'assembling-machine-3', position: { x: 1.5, y: 1.5 } }] });
        paintRouteScene(context, scene, { camera: { x: 100, y: 100, zoom: 2 }, width: 400, height: 400 }, { plain: true });
        return context.calls.filter(([name]) => name === 'fillText').map(([, args]) => args[0]);
    };
    expect(textsOf(7)).toContain('7');
    expect(textsOf(0)).toEqual([]);
});
