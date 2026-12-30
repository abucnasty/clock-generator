import type { EditorPart } from '../editorPart';
import { EdgeArrow } from '../pictureLayers/EdgeArrow';
import { ListLayers } from '../pictureLayers/ListLayers';
import { PictureButtons } from '../pictureLayers/PictureButtons';
import { RateMark } from '../pictureLayers/RateMark';
import { RateSwitch } from '../pictureLayers/RateSwitch';
import { RouteOverlay } from '../pictureLayers/RouteOverlay';

/** The control of the picture's rates, what lies over it, and the buttons at its lower edge */
export const picture_layers: EditorPart = {
    marks: [{ key: 'rate', content: RateMark }],
    bar_controls: [{ key: 'rates', content: RateSwitch }],
    overlays: [{ key: 'route', content: RouteOverlay }, { key: 'list-layers', content: ListLayers }, { key: 'edge-arrow', content: EdgeArrow }],
    picture_buttons: [{ key: 'camera', content: PictureButtons }],
};
