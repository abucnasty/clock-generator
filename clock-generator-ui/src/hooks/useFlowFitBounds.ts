import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useReactFlow, type Node } from '@xyflow/react';
import { flowGraphBounds, type FlowMeasurements, type FlowRoute } from '../utils/flowRouting';

/** A small margin, so the fitted graph is drawn as large as it can be. A bare number would be pixels. */
export const FIT_PADDING = '4.5455%';

/** Fit actual card bounds on opening and on explicit Fit View; ordinary edits keep the viewport. */
export function useFlowFitBounds(nodes: Node[], routes: ReadonlyMap<string, FlowRoute>, measurements: FlowMeasurements, auto_fit = true) {
    const { fitBounds } = useReactFlow();
    const bounds = useMemo(() => flowGraphBounds(nodes, routes, measurements), [nodes, routes, measurements]);
    const x = bounds?.x, y = bounds?.y, width = bounds?.width, height = bounds?.height;
    const fit = useCallback(() => x === undefined || y === undefined || width === undefined || height === undefined
        ? Promise.resolve(false) : fitBounds({ x, y, width, height }, { padding: FIT_PADDING }), [fitBounds, x, y, width, height]);
    const refit_until = useRef(0);
    useEffect(() => { refit_until.current = Date.now() + 2000; }, []);
    const measured_count = Object.keys(measurements).length;
    useEffect(() => { if (auto_fit && measured_count && Date.now() < refit_until.current) void fit(); }, [auto_fit, fit, measured_count]);
    return fit;
}
