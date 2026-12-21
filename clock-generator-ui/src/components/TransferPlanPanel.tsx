import { memo, useId, useRef } from 'react';
import {
    Accordion,
    AccordionDetails,
    AccordionSummary,
    Box,
    Chip,
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableRow,
    Tooltip,
    Typography,
} from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import type { SerializableTransferPlan } from 'clock-generator/browser';
import { entityLabel } from 'clock-generator/light';
import { ItemIcon } from '@/controls/FactorioIcon';
import { GameName } from '@/controls/GameName';
import { ScrollX } from './ScrollX';
import { SCROLL_REGION_NAMES } from '../utils/a11yLabels';
import { useBuildSection } from '@/hooks/useBuildSection';
import { keyedItems } from '../utils/keyedItems';

interface TransferPlanPanelProps {
    transfer_plan: SerializableTransferPlan;
}

/** "inserter" as "Inserter" */
function sentenceCase(text: string): string {
    return text.charAt(0).toUpperCase() + text.slice(1);
}

function formatFraction(numerator: number, denominator: number): string {
    if (denominator === 1) return String(numerator);
    return `${numerator}/${denominator}`;
}

function TransferPlanPanelComponent({ transfer_plan }: TransferPlanPanelProps) {
    const [expanded, setExpanded] = useBuildSection('transfer-plan', true);
    const { entities, computed_lcm } = transfer_plan;

    const summary_id = useId();
    const region_ref = useRef<HTMLDivElement>(null);
    const tooltip_slots = { popper: { container: () => region_ref.current } };
    return (
        <Accordion expanded={expanded} onChange={(_, open) => setExpanded(open)} slotProps={{ heading: { component: 'h3' }, region: { 'aria-labelledby': summary_id, ref: region_ref } }} sx={{ mt: 1 }}>
            <AccordionSummary id={summary_id} expandIcon={<ExpandMoreIcon />}>
                <Typography variant="subtitle1" component="span" sx={{ fontWeight: 'bold' }}>
                    Swing Plan
                </Typography>
            </AccordionSummary>
            <AccordionDetails sx={{ p: 0 }}>
                {/* here, not in the title: the title is a button, and a focusable chip in a button cannot be reached or named */}
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 2, py: 1 }}>
                    <Tooltip title="LCM: the number of output cycles in one window cycle (the least common multiple of every inserter's swings each output cycle)." describeChild slotProps={tooltip_slots}>
                        <Chip
                            tabIndex={0}
                            label={`LCM: ${computed_lcm}`}
                            size="small"
                            color="default"
                            variant="outlined"
                        />
                    </Tooltip>
                </Box>
                <ScrollX label={SCROLL_REGION_NAMES.swingPlan}>
                {/* from 600px up the columns keep their widths; below it they shrink to their content, with less padding, so that
                    the table stays on screen on a phone (the box scrolls, with an edge fade, only when it still cannot fit) */}
                <Table size="small" sx={{ '& th, & td': { px: { xs: 0.75, sm: 2 } } }}>
                    <TableHead>
                        <TableRow>
                            <TableCell sx={{ width: { sm: '30%' } }}>Entity</TableCell>
                            <TableCell>Item</TableCell>
                            <TableCell align="right" sx={{ width: { sm: '120px' } }}>Swings / output cycle</TableCell>
                        </TableRow>
                    </TableHead>
                    <TableBody>
                        {entities.map((entity) =>
                            // an inserter that fills both lanes of a belt with one item has a transfer per lane, both of that item
                            keyedItems(entity.item_transfers.map((transfer) => transfer.item_name)).map(({ key }, transfer_idx) => {
                                const transfer = entity.item_transfers[transfer_idx];
                                const is_first_row = transfer_idx === 0;

                                return (
                                    <TableRow
                                        key={`${entity.entity_id}-${key}`}
                                        sx={{
                                            '& td': { borderBottom: is_first_row || transfer_idx > 0 ? undefined : 'none' },
                                        }}
                                    >
                                        <TableCell>
                                            {is_first_row ? (
                                                <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.5 }}>
                                                    <Chip
                                                        label={sentenceCase(entity.entity_type)}
                                                        size="small"
                                                        variant="outlined"
                                                        sx={{ fontSize: '0.7rem' }}
                                                    />
                                                    <Typography variant="body2">
                                                        {entityLabel(entity.entity_type, entity.entity_number)}
                                                    </Typography>
                                                </Box>
                                            ) : null}
                                        </TableCell>
                                        <TableCell>
                                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                                                <ItemIcon item={transfer.item_name} size={18} alt="" />
                                                <Typography variant="body2">
                                                    <GameName id={transfer.item_name} with_quality_pip />
                                                </Typography>
                                            </Box>
                                        </TableCell>
                                        <TableCell align="right">
                                            <Typography variant="body2" sx={{ fontFamily: 'monospace' }}>
                                                {formatFraction(transfer.numerator, transfer.denominator)}
                                            </Typography>
                                        </TableCell>
                                    </TableRow>
                                );
                            })
                        )}
                    </TableBody>
                </Table>
                </ScrollX>
                <Box sx={{ px: 2, py: 1, borderTop: 1, borderColor: 'divider' }}>
                    <Typography variant="caption" color="text.secondary">
                        Swings each output cycle can be fractions. The window cycle is the number of output cycles (the LCM)
                        after which they all come out whole.
                    </Typography>
                </Box>
            </AccordionDetails>
        </Accordion>
    );
}

export const TransferPlanPanel = memo(TransferPlanPanelComponent);
