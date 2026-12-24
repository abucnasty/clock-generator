import { BaseEdge, EdgeLabelRenderer, getSmoothStepPath, type Edge, type EdgeProps } from '@xyflow/react';
import { Box, Typography } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import type { FlowTransferAmount } from '../utils/flowReplay';
import { formatNumberText } from '../utils/numberText';
import { themeTokens } from '../theme/runtimeTokens';
import { ItemIcon } from '@/controls/FactorioIcon';
import { attachFlowRoute, flowRoutePath, type FlowRoute } from '../utils/flowRouting';
import { outputLabelLayout, type FlowOutputItem } from '../utils/flowLabelLayout';

type FlowTransferEdgeData = { amounts?: FlowTransferAmount[]; output_items?: FlowOutputItem[]; label_text?: string; description?: string; flow_route?: FlowRoute };

/** Compact item identities keep labels readable without extending over neighbouring nodes. */
export function FlowTransferEdge(props: EdgeProps<Edge<FlowTransferEdgeData>>) {
    const tokens = themeTokens(useTheme());
    const [fallback, fallback_x, fallback_y] = getSmoothStepPath(props);
    const route = props.data?.flow_route;
    const points = route && attachFlowRoute(route.points, { x: props.sourceX, y: props.sourceY }, { x: props.targetX, y: props.targetY });
    const path = points ? flowRoutePath(points) : fallback;
    const { x, y } = route?.label ?? { x: fallback_x, y: fallback_y };
    const output_layout = props.data?.output_items?.length ? outputLabelLayout(props.data.output_items) : null;
    return <>
        <BaseEdge id={props.id} path={path} markerEnd={props.markerEnd} markerStart={props.markerStart} style={props.style} interactionWidth={props.interactionWidth} />
        {props.data && (props.data.amounts?.length || props.data.output_items?.length || props.data.label_text) ? <>
        {route?.label_anchor && <path d={`M${route.label_anchor.x} ${route.label_anchor.y}L${x} ${y}`} fill="none" stroke={props.style?.stroke} strokeWidth={1} pointerEvents="none" />}
        <EdgeLabelRenderer>
            <Box className="nodrag nopan" title={props.data.description} role="note" aria-label={props.data.description}
                data-output-label={output_layout ? '' : undefined}
                sx={{ position: 'absolute', transform: `translate(-50%, -50%) translate(${x}px, ${y}px)`, pointerEvents: 'all',
                    // React Flow draws the pane's cursor on a pseudo-element, which a label does not inherit
                    '.react-flow__pane.draggable:not(.selection) &': { cursor: 'grab' }, '.react-flow__pane.draggable.dragging &': { cursor: 'grabbing' },
                    display: 'flex', flexDirection: 'column', gap: 0.25, width: 86, boxSizing: 'border-box', p: 0.25, border: 1, borderColor: tokens.control.border,
                    ...(output_layout ? { display: 'grid', gridTemplateColumns: `repeat(${output_layout.columns}, minmax(0, 1fr))`,
                        gridTemplateRows: output_layout.rowHeights.map(height => `${height}px`).join(' '),
                        width: output_layout.width, height: output_layout.height, p: `${output_layout.padding}px`, gap: `${output_layout.gap}px` } : {}),
                    bgcolor: tokens.surface.panel, color: tokens.text.primary, borderRadius: 0.5 }}>
                {props.data.amounts?.map((value, index) => <Box key={index} sx={{ display: 'flex', alignItems: 'center', gap: 0.25 }}>
                    {value.item && <ItemIcon item={value.item} size={14} titled />}
                    <Typography variant="caption" sx={{ fontSize: 12, lineHeight: 1.2 }}>{formatNumberText(value.amount, { max_decimals: 2 })}{value.item ? '' : ' items'}</Typography>
                </Box>)}
                {props.data.output_items?.map((item, index) => <Box key={index} sx={{ display: 'grid', gridTemplateColumns: '18px minmax(0, 1fr)', alignItems: 'center', gap: '6px', minWidth: 0 }}>
                    <ItemIcon item={item.name} size={18} alt="" />
                    <Typography variant="caption" sx={{ fontSize: 12, lineHeight: '16px', minWidth: 0, overflowWrap: 'anywhere' }}>{item.label}</Typography>
                </Box>)}
                {props.data.label_text && <Typography variant="caption" sx={{ fontSize: 12, lineHeight: 1.2 }}>{props.data.label_text}</Typography>}
            </Box>
        </EdgeLabelRenderer></> : null}
    </>;
}
