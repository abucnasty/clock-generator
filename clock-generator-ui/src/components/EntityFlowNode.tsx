import { useTheme } from '@mui/material/styles';
import { Box, Chip, Typography } from '@mui/material';
import { productKindOf } from '../utils/fluids';
import { themeTokens } from '../theme/runtimeTokens';
import { flowNodeTitleColor } from '../theme/flowDiagram';
import type { NodeProps, Node } from '@xyflow/react';
import { FactorioIcon } from './FactorioIcon';
import { ItemIcon } from './ItemIcon';
import { FlowNodeHandles } from './FlowNodeHandles';
import { GameName } from './GameName';
import { ENTITY_NODE_WIDTH, type EntityNodeData, type MachineNodeParams } from '../utils/buildFlowGraph';
import { useMachineFacts } from '../hooks/useMachineFacts';
import { formatRateText, machineNodeCraftLine } from '../utils/numberText';
import { keyedItems } from '../utils/keyedItems';
import { FLOW_NODE_BOX_CLASS, FLOW_NODE_FONT_SIZE } from './flowNodeStyle';

const TYPE_LABELS: Record<EntityNodeData['entity_type'], string> = {
    machine: 'M',
    belt: 'B',
    chest: 'C',
};

function MachineDetailsSection({ params }: { params: MachineNodeParams }) {
    const tokens = themeTokens(useTheme());
    const { facts, updating } = useMachineFacts(params);
    if (updating) return <Typography variant="caption" color="text.secondary">Updating production…</Typography>;
    if (!facts) return null;
    const outputs = facts.outputs?.length ? facts.outputs : [{ item_name: facts.output_item, rate_per_second: facts.output_rate_per_second, product_kind: facts.product_kind, stochastic: false }];
    return (
        <Box className="flow-node-rates" sx={{ mt: 0.75, pt: 0.75, borderTop: `1px solid ${tokens.control.edge}`, width: '100%' }}>
            <Box role="group" aria-label="Output capacities per machine">
                {outputs.length === 1 ? <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mb: 0.5 }}>
                    <ItemIcon item={outputs[0].item_name} size={14} titled />
                    <Typography variant="caption" sx={{ fontSize: FLOW_NODE_FONT_SIZE, color: tokens.role.orange.main, lineHeight: 1.2 }}>
                        {formatRateText(outputs[0].rate_per_second, { product_kind: outputs[0].product_kind })} out
                    </Typography>
                    {outputs[0].stochastic && <Typography variant="caption" color="text.secondary">Expected</Typography>}
                </Box> : outputs.map((output, index) => <Box key={index} role="group" sx={{ display: 'grid', gridTemplateColumns: '16px minmax(0, 1fr) auto', alignItems: 'center', columnGap: 0.5, minHeight: 32, mb: 0.5 }}>
                    <ItemIcon item={output.item_name} size={14} alt="" />
                    <Typography variant="caption" sx={{ fontSize: FLOW_NODE_FONT_SIZE, lineHeight: '16px', overflowWrap: 'anywhere' }}>
                        <GameName id={output.item_name} with_quality_pip />
                    </Typography>
                    <Box sx={{ textAlign: 'right' }}>
                        <Typography variant="caption" component="div" sx={{ fontSize: FLOW_NODE_FONT_SIZE, color: tokens.role.orange.main, lineHeight: '16px', whiteSpace: 'nowrap' }}>
                            {formatRateText(output.rate_per_second, { product_kind: output.product_kind })} out
                        </Typography>
                        {output.stochastic && <Typography variant="caption" component="div" color="text.secondary" sx={{ fontSize: 11, lineHeight: '14px' }}>Expected</Typography>}
                    </Box>
                </Box>)}
            </Box>
            {facts.inputs.map((inp, index) => (
                <Box key={index} sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mb: 0.25 }}>
                    <ItemIcon item={inp.item_name} size={14} titled />
                    <Typography variant="caption" sx={{ fontSize: FLOW_NODE_FONT_SIZE, color: 'text.secondary', lineHeight: 1.2 }}>
                        {formatRateText(inp.consumption_rate_per_second, { product_kind: productKindOf(inp.item_name) })} in
                    </Typography>
                </Box>
            ))}
            <Typography
                variant="caption"
                sx={{ fontSize: FLOW_NODE_FONT_SIZE, color: 'text.secondary', lineHeight: 1.2, display: 'block', mt: 0.5, whiteSpace: 'normal' }}
            >
                {machineNodeCraftLine(facts.ticks_per_craft, facts.overload_multiplier)}
            </Typography>
        </Box>
    );
}

type EntityFlowNodeType = Node<EntityNodeData, 'entityNode'>;

export function EntityFlowNode({ data }: NodeProps<EntityFlowNodeType>) {
    const tokens = themeTokens(useTheme());
    const role = data.entity_type === 'machine' ? 'orange' : data.entity_type === 'belt' ? 'blue' : 'green';
    const border_role = tokens.role[role];
    const border_color = border_role.main;
    return (
        <>
            <Box
                className={FLOW_NODE_BOX_CLASS}
                sx={{
                    px: 1.5,
                    py: 1,
                    bgcolor: tokens.surface.page,
                    border: `2px solid ${border_color}`,
                    borderRadius: 1,
                    display: 'flex',
                    flexDirection: 'column',
                    cursor: 'pointer',
                    width: data.node_width ?? ENTITY_NODE_WIDTH,
                    boxSizing: 'border-box',
                    '&:hover': { bgcolor: tokens.surface.page },
                }}
            >
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    {data.machine_params?.recipe ? <ItemIcon item={data.machine_params.recipe} recipe size={32} />
                        : <FactorioIcon name={data.icon_name} size={32} titled />}
                    <Box sx={{ minWidth: 0, flex: 1 }}>
                        <Typography
                            variant="caption"
                            className="flow-node-title"
                            title={data.half_title}
                            sx={{
                                fontWeight: 700,
                                lineHeight: 1.2,
                                display: 'block',
                                color: flowNodeTitleColor(tokens, role),
                                fontSize: FLOW_NODE_FONT_SIZE,
                            }}
                        >
                            {data.label}
                        </Typography>
                        {data.sublabel && (
                            <Typography
                                variant="caption"
                                className="flow-node-detail"
                                title={data.entity_type === 'machine' ? undefined : data.sublabel}
                                sx={{
                                    color: 'text.secondary',
                                    display: 'block',
                                    fontSize: FLOW_NODE_FONT_SIZE,
                                    lineHeight: 1.2,
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                }}
                            >
                                {data.entity_type === 'machine' && data.machine_params?.recipe
                                    ? <GameName id={data.machine_params.recipe} kind="recipe" />
                                    : data.sublabel}
                            </Typography>
                        )}
                        {data.filter_icons && data.filter_icons.length > 0 && (
                            <Box sx={{ display: 'flex', gap: 0.25, mt: 0.25, flexWrap: 'wrap' }}>
                                {keyedItems(data.filter_icons.slice(0, 4)).map(({ item, key }) => (
                                    <ItemIcon key={key} item={item} size={14} titled />
                                ))}
                            </Box>
                        )}
                    </Box>
                    <Chip
                        label={TYPE_LABELS[data.entity_type]}
                        size="small"
                        sx={{
                            height: 20,
                            fontSize: FLOW_NODE_FONT_SIZE,
                            bgcolor: border_color,
                            color: border_role.on,
                            fontWeight: 700,
                            flexShrink: 0,
                            '& .MuiChip-label': { px: 0.75 },
                        }}
                    />
                </Box>
                {data.detailed && data.machine_params && data.machine_params.recipe && (
                    <MachineDetailsSection params={data.machine_params} />
                )}
            </Box>
            <FlowNodeHandles data={data} />
        </>
    );
}

