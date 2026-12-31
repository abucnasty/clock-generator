import { beaconSupplyArea } from 'clock-generator/light';
import { entityKey } from '@/utils/layoutEntityScene';
import type { TileRect } from '@/utils/layoutRouteScene';
import type { PictureLayer } from '@/utils/layoutTools';
import type { Editor } from '../editorPart';
import { isBeaconReceiver } from '../model/modules';
import { paintBeaconReach } from './beaconReachPaint';

interface CachedLayer {
    selected: Editor['selected'];
    reaches: Editor['facts']['reaches'];
    reached_by: Editor['facts']['reached_by'];
    edit_data: Editor['edit_data'];
    scene: Editor['scene'];
    beacons_look: Editor['look']['beacons'];
    tool: Editor['tool'];
    layer: PictureLayer | null;
}

let cached: CachedLayer | null = null;

/**
 * Memoized picture layer showing the supply area and reached entities of a selected beacon (from `facts.reaches` and
 * the engine's `beaconSupplyArea`), or highlighting the beacons reaching a selected machine/drill/silo (from `facts.reached_by`).
 * Returns the exact same `PictureLayer` instance across camera pans and zooms.
 */
export function beaconReachLayerOf(editor: Editor): PictureLayer | null {
    const { selected, facts, edit_data, scene, look, tool, entityOf } = editor;
    if (
        cached !== null
        && cached.selected === selected
        && cached.reaches === facts.reaches
        && cached.reached_by === facts.reached_by
        && cached.edit_data === edit_data
        && cached.scene === scene
        && cached.beacons_look === look.beacons
        && cached.tool === tool
    ) {
        return cached.layer;
    }

    let layer: PictureLayer | null = null;
    if (look.beacons !== 'off' && selected !== null && !(tool === 'move' && selected.kind === 'beacon')) {
        if (selected.kind === 'beacon') {
            const area = edit_data === null
                ? null
                : beaconSupplyArea(edit_data, {
                    name: selected.prototype,
                    position: selected.placed.position,
                    direction: selected.placed.direction,
                    quality: selected.quality,
                })?.rect ?? null;
            const reached_rects = (facts.reaches.get(selected.entity_number) ?? [])
                .flatMap(number => {
                    const target = entityOf(number);
                    if (target === null || !isBeaconReceiver(edit_data, target)) return [];
                    return scene.by_key.get(entityKey(number))?.rect ?? [];
                });
            if (area !== null || reached_rects.length > 0) {
                layer = {
                    key: 'beacon-reach',
                    paint(surface) {
                        paintBeaconReach(surface, area, reached_rects);
                    },
                };
            }
        } else if (selected.kind === 'machine' || selected.kind === 'drill' || selected.kind === 'chest') {
            const beacon_numbers = facts.reached_by.get(selected.entity_number) ?? [];
            if (beacon_numbers.length > 0) {
                const beacon_rects: TileRect[] = [];
                const area_rects: TileRect[] = [];
                for (const number of beacon_numbers) {
                    const beacon = entityOf(number);
                    const rect = scene.by_key.get(entityKey(number))?.rect;
                    if (rect !== undefined) beacon_rects.push(rect);
                    if (beacon !== null && edit_data !== null) {
                        const area = beaconSupplyArea(edit_data, {
                            name: beacon.prototype,
                            position: beacon.placed.position,
                            direction: beacon.placed.direction,
                            quality: beacon.quality,
                        })?.rect;
                        if (area !== undefined) area_rects.push(area);
                    }
                }
                layer = {
                    key: 'beacon-reach',
                    paint(surface) {
                        for (const area of area_rects) {
                            paintBeaconReach(surface, area, [], { fill_alpha: 0.06, stroke_alpha: 0.45 });
                        }
                        paintBeaconReach(surface, null, beacon_rects, { stroke_alpha: 0.9 });
                    },
                };
            }
        }
    }

    cached = { selected, reaches: facts.reaches, reached_by: facts.reached_by, edit_data, scene, beacons_look: look.beacons, tool, layer };
    return layer;
}
