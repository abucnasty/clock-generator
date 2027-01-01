import type { EditorPart } from '../editorPart';
import { BeltRatesScopeNotice } from '../pictureLayers/BeltRatesScopeNotice';
import { EdgeArrow } from '../pictureLayers/EdgeArrow';
import { ListLayers } from '../pictureLayers/ListLayers';
import { PictureButtons } from '../pictureLayers/PictureButtons';
import { RateMark } from '../pictureLayers/RateMark';
import { RateSwitch } from '../pictureLayers/RateSwitch';
import { RouteOverlay } from '../pictureLayers/RouteOverlay';

const MOVING_ARROWS_LAYER = 'moving-arrows';

/** The control of the picture's rates, what lies over it, and the buttons at its lower edge */
export const picture_layers: EditorPart = {
    marks: [{ key: 'rate', content: RateMark }],
    bar_controls: [{ key: 'rates', content: RateSwitch }],
    layers: [
        { key: MOVING_ARROWS_LAYER, label: 'Moving arrows', layerOf: () => null },
    ],
    overlays: [{ key: 'route', content: RouteOverlay }, { key: 'belt-rates-scope', content: BeltRatesScopeNotice }, { key: 'list-layers', content: ListLayers }, { key: 'edge-arrow', content: EdgeArrow }],
    picture_buttons: [{ key: 'camera', content: PictureButtons }],
};
