import { useMemo } from 'react';
import { LAYOUT_TILE_PX } from '../utils/layoutBounds';
import { beltLabelsOf } from '../utils/layoutBeltLabels';
import type { PictureLook } from '../utils/layoutLook';
import type { RouteAnswer } from '../utils/layoutPainter';
import { routeLodOf } from '../utils/layoutRouteCanvas';
import type { RouteScene } from '../utils/layoutRouteScene';
import { CORNER_INSET_PX, type LayoutCamera } from './useLayoutCamera';

/** The room of the zoom buttons over the lower left corner, with one for each of the four */
const ZOOM_BUTTONS = { width: 34, height: 126 };
/** The room of the lane-rates scope badge over the upper left corner while lane rates are on */
const RATES_SCOPE_BADGE = { left: 8, top: 8, width: 155, height: 26 };

/** The labels of the belts in view, placed anew when the scene, the camera or what they say changes, clear of what lies over the picture */
export function useBeltLabels({ scene, at, look, answers, zoom_slot }: {
    scene: RouteScene; at: Pick<LayoutCamera, 'camera' | 'size' | 'obstacles'>; look: PictureLook; answers?: ReadonlyMap<number, RouteAnswer>; zoom_slot?: HTMLElement | null;
}) {
    const { camera, size, obstacles } = at;
    const slotted = Boolean(zoom_slot);
    return useMemo(() => {
        const extra = [
            ...(slotted ? [] : [{ left: CORNER_INSET_PX, top: size.height - CORNER_INSET_PX - ZOOM_BUTTONS.height, ...ZOOM_BUTTONS }]),
            ...(look.belts.rates ? [RATES_SCOPE_BADGE] : []),
        ];
        return beltLabelsOf({
            scene, camera, size, look, answers, lod: routeLodOf(camera.zoom * LAYOUT_TILE_PX),
            obstacles: extra.length === 0 ? obstacles : [...obstacles, ...extra],
        });
    }, [scene, camera, size, look, answers, obstacles, slotted]);
}
