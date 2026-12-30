import type { RouteScene, SceneItem, TileRect, UndergroundLink } from '@/utils/layoutRouteScene';
import type { EditorEntity, EntityOf } from '../model/entities';
import { itemWayOf } from '../model/itemWay';

/** A belt with all its pieces, and what stands directly at it */
export interface BeltRoute {
    pieces: readonly TileRect[];
    links: readonly UndergroundLink[];
    /** The splitters and loaders that it runs into or comes from, its inserters, and the machines and chests at their other ends */
    beside: readonly TileRect[];
}

/** Tells one belt from another: its number, or its stretch where it has none */
export function beltKeyOf(scene: RouteScene, { id, entity_number }: EntityOf<'belt'>): string {
    return id !== null ? `belt:${id}` : `line:${scene.by_entity.get(entity_number)?.line ?? entity_number}`;
}

export function beltRouteOf(scene: RouteScene, entities: readonly EditorEntity[], belt: EntityOf<'belt'>): BeltRoute {
    const key = beltKeyOf(scene, belt);
    const pieces = entities.flatMap(entity => entity.kind === 'belt' && beltKeyOf(scene, entity) === key ? scene.by_entity.get(entity.entity_number) ?? [] : []);
    const own = new Set(pieces.map(piece => piece.entity_number));
    const gates = new Set(pieces.flatMap(({ inputs = [], outputs = [] }) => [...inputs, ...outputs])
        .filter(entity_number => !own.has(entity_number) && ['splitter', 'loader'].includes(scene.by_entity.get(entity_number)?.kind ?? '')));
    const beside = new Set(itemWayOf(entities, belt).flat().filter(({ kind }) => kind !== 'belt').map(entity => entity.entity_number));
    const rectsOf = (numbers: ReadonlySet<number>) => entities.flatMap((entity): SceneItem['rect'][] => {
        const rect = numbers.has(entity.entity_number) ? scene.by_key.get(entity.key)?.rect : undefined;
        return rect === undefined ? [] : [rect];
    });
    return { pieces: rectsOf(own), links: scene.links.filter(({ from }) => own.has(from.entity_number)), beside: rectsOf(new Set([...gates, ...beside])) };
}
