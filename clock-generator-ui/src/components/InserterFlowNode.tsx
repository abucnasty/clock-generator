import { useTheme } from '@mui/material/styles';
import { themeTokens } from '../theme/runtimeTokens';
import type { NodeProps, Node } from '@xyflow/react';
import { Box, Chip, Typography } from '@mui/material';
import { ItemIcon } from '@/controls/FactorioIcon';
import { InserterChipIcon } from './NoteLine';
import { FlowNodeHandles } from './FlowNodeHandles';
import { INSERTER_NODE_CHIP_WIDTH, INSERTER_NODE_WIDTH, type InserterNodeData } from '../utils/buildFlowGraph';
import { entityLabel } from 'clock-generator/light';
import { keyedItems } from '../utils/keyedItems';
import { FLOW_NODE_BOX_CLASS, FLOW_NODE_FONT_SIZE } from './flowNodeStyle';

type InserterFlowNodeType = Node<InserterNodeData, 'inserterNode'>;

export function InserterFlowNode({ data }: NodeProps<InserterFlowNodeType>) {
    const tokens = themeTokens(useTheme());
    return (
        <>
            <Box
                className={FLOW_NODE_BOX_CLASS}
                sx={{
                    px: 1.5,
                    py: 1,
                    bgcolor: tokens.surface.page,
                    border: `2px solid ${tokens.control.border}`,
                    borderRadius: 1,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: 0.5,
                    cursor: 'pointer',
                    width: data.enable_chip ? INSERTER_NODE_CHIP_WIDTH : INSERTER_NODE_WIDTH,
                    boxSizing: 'border-box',
                    '&:hover': { bgcolor: tokens.surface.page, borderColor: tokens.control.border },
                }}
            >
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <InserterChipIcon value={data} size={24} />
                    <Box>
                        <Typography
                            variant="caption"
                            className="flow-node-title"
                            sx={{ fontWeight: 700, fontSize: FLOW_NODE_FONT_SIZE, display: 'block', lineHeight: 1.2, color: tokens.text.primary }}
                        >
                            {entityLabel('inserter', data.inserter_id)}
                        </Typography>
                        <Typography
                            variant="caption"
                            className="flow-node-detail"
                            sx={{ fontSize: FLOW_NODE_FONT_SIZE, color: 'text.secondary', lineHeight: 1.2, display: 'block' }}
                        >
                            Stack: {Number.isFinite(data.stack_size) ? data.stack_size : 'Automatic'}
                        </Typography>
                    </Box>
                </Box>
                {data.filter_icons && data.filter_icons.length > 0 && (
                    <Box sx={{ display: 'flex', gap: 0.5, justifyContent: 'center' }}>
                        {keyedItems(data.filter_icons).map(({ item, key }) => (
                            <ItemIcon key={key} item={item} size={14} titled />
                        ))}
                    </Box>
                )}
                {data.enable_chip && (
                    <Box sx={{ display: 'flex', justifyContent: 'center', mt: 0.25, maxWidth: '100%' }}>
                        {/* the List row's chip text; a long rule wraps onto a second line rather than widen the node */}
                        <Chip
                            className="flow-node-detail"
                            label={data.enable_chip}
                            title={data.enable_summary}
                            size="small"
                            sx={{
                                height: 'auto',
                                minHeight: 20,
                                maxWidth: '100%',
                                fontSize: FLOW_NODE_FONT_SIZE,
                                fontWeight: 700,
                                bgcolor: tokens.role.orange.main,
                                color: tokens.role.orange.on,
                                '& .MuiChip-label': { px: 0.75, py: 0.25, whiteSpace: 'normal', textAlign: 'center', lineHeight: 1.2 },
                            }}
                        />
                    </Box>
                )}
            </Box>
            <FlowNodeHandles data={data} />
        </>
    );
}
