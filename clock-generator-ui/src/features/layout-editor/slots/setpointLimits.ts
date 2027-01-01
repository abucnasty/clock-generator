import type { EditorPart } from '../editorPart';
import { SetpointLimitMark } from '../setpointLimits/SetpointLimitMark';
import { setpointLimitsLayerOf } from '../setpointLimits/setpointLimitsLayer';
import { SelectedManySetpointWarning } from '../setpointLimits/SetpointLimitWarning';

/** What holds the build below its setpoint: marks at the rows, a layer with their places, and multi-selection warning */
export const setpoint_limits: EditorPart = {
    marks: [{ key: 'setpoint-limit', content: SetpointLimitMark }],
    layers: [{ key: 'setpoint-limits', layerOf: setpointLimitsLayerOf }],
    notices: [{ key: 'setpoint-limits', content: SelectedManySetpointWarning }],
};
