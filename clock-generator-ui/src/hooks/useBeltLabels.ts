import { useMemo } from 'react';
import { LAYOUT_TILE_PX } from '../utils/layoutBounds';
import { beltLabelsOf, type BeltTargetRate } from '../utils/layoutBeltLabels';
import type { PictureLook } from '../utils/layoutLook';
import type { RouteAnswer } from '../utils/layoutPainter';
import { routeLodOf } from '../utils/layoutRouteCanvas';
import type { RouteScene } from '../utils/layoutRouteScene';
import { CORNER_INSET_PX, type LayoutCamera } from './useLayoutCamera';

/** The room of the zoom buttons over the lower left corner, with one for each of the four */
const ZOOM_BUTTONS = { width: 34, height: 126 };

/** The labels of the belts in view, placed anew when the scene, the camera or what they say changes, clear of what lies over the picture */
export function useBeltLabels({ scene, at, look, answers, belt_rates, show_lane_rates = false, zoom_slot }: {
    scene: RouteScene; at: Pick<LayoutCamera, 'camera' | 'size' | 'obstacles'>; look: PictureLook; answers?: ReadonlyMap<number, RouteAnswer>; belt_rates?: ReadonlyMap<number, BeltTargetRate>; show_lane_rates?: boolean; zoom_slot?: HTMLElement | null;
}) {
    const { camera, size, obstacles } = at;
    const slotted = Boolean(zoom_slot);
    return useMemo(() => beltLabelsOf({
        scene, camera, size, look, answers, belt_rates, show_lane_rates, lod: routeLodOf(camera.zoom * LAYOUT_TILE_PX),
        obstacles: slotted ? obstacles : [...obstacles, { left: CORNER_INSET_PX, top: size.height - CORNER_INSET_PX - ZOOM_BUTTONS.height, ...ZOOM_BUTTONS }],
    }), [scene, camera, size, look, answers, belt_rates, show_lane_rates, obstacles, slotted]);
}
