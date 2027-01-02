import { sameItem, type ItemRef } from 'clock-generator/light';
import type { BeltFormData, InserterFormData } from './configForm/formData';
import { isFrontPickup } from './pickupGeometry';

type Source = InserterFormData['source'];

/**
 * The items on the two lanes of the belt an inserter takes from, when it needs a lane: at a front pickup, whatever the
 * lanes carry (null for an empty one), else when they are two different items it could choose between. Null for any other
 * source (a machine, a chest, both lanes the same, a lane left empty).
 */
export function nearLaneItems(source: Source, belts: BeltFormData[]): (ItemRef | null)[] | null {
    if (source.type !== 'belt') return null;
    const lanes = belts.find(b => b.id === source.id)?.lanes.map(l => l.ingredient) ?? [];
    if (isFrontPickup(source)) return [lanes[0] ?? null, lanes[1] ?? null];
    return lanes[0] && lanes[1] && !sameItem(lanes[0], lanes[1]) ? [lanes[0], lanes[1]] : null;
}
