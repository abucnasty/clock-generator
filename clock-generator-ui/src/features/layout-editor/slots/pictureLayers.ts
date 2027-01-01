import type { EditorPart } from '../editorPart';
import { EdgeArrow } from '../pictureLayers/EdgeArrow';
import { ListLayers } from '../pictureLayers/ListLayers';
import { PictureButtons } from '../pictureLayers/PictureButtons';
import { RateMark } from '../pictureLayers/RateMark';
import { RateSwitch } from '../pictureLayers/RateSwitch';
import { RouteOverlay } from '../pictureLayers/RouteOverlay';

const MOVING_ARROWS_LAYER = 'moving-arrows';
const LANE_RATES_LAYER = 'lane-rates';

/** The control of the picture's rates, what lies over it, and the buttons at its lower edge */
export const picture_layers: EditorPart = {
    marks: [{ key: 'rate', content: RateMark }],
    bar_controls: [{ key: 'rates', content: RateSwitch }],
    layers: [
        { key: MOVING_ARROWS_LAYER, label: 'Moving arrows', layerOf: () => null },
        { key: LANE_RATES_LAYER, label: 'Lane rates at target', hidden_at_first: true, layerOf: () => null },
    ],
    overlays: [{ key: 'route', content: RouteOverlay }, { key: 'list-layers', content: ListLayers }, { key: 'edge-arrow', content: EdgeArrow }],
    picture_buttons: [{ key: 'camera', content: PictureButtons }],
};
