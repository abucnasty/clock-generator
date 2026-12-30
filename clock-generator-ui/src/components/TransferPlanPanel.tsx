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
    /** The equal parts of the period, one for each group of output swings in a row; the plan's counts are for one part */
    parts: number;
}

/** "inserter" as "Inserter" */
function sentenceCase(text: string): string {
    return text.charAt(0).toUpperCase() + text.slice(1);
}

const divisorOf = (a: number, b: number): number => b === 0 ? a : divisorOf(b, a % b);

/**
 * What an entity moves in a whole period, from its count in one of the equal parts: 15/4 in each of 4 parts is
 * "15 swings", 3/2 in one part stays "3/2 swings". A drill has no swings: its count is in units of `items_per_count` items.
 */
function eachPeriodText({ entity_type, items_per_count }: SerializableTransferPlan['entities'][number], { numerator, denominator }: { numerator: number; denominator: number }, parts: number): string {
    const [total, unit] = entity_type === 'drill' ? [numerator * parts * items_per_count, 'item'] : [numerator * parts, 'swing'];
    const divisor = divisorOf(total, denominator);
    const [amount, of] = [total / divisor, denominator / divisor];
    return `${amount}${of === 1 ? '' : `/${of}`} ${unit}${amount === 1 && of === 1 ? '' : 's'}`;
}

function TransferPlanPanelComponent({ transfer_plan, parts }: TransferPlanPanelProps) {
    const [expanded, setExpanded] = useBuildSection('transfer-plan', true);
    const { entities } = transfer_plan;

    const summary_id = useId();
    const region_ref = useRef<HTMLDivElement>(null);
    return (
        <Accordion expanded={expanded} onChange={(_, open) => setExpanded(open)} slotProps={{ heading: { component: 'h3' }, region: { 'aria-labelledby': summary_id, ref: region_ref } }} sx={{ mt: 1 }}>
            <AccordionSummary id={summary_id} expandIcon={<ExpandMoreIcon />}>
                <Typography variant="subtitle1" component="span" sx={{ fontWeight: 'bold' }}>
                    Transfer plan
                </Typography>
            </AccordionSummary>
            <AccordionDetails sx={{ p: 0 }}>
                <ScrollX label={SCROLL_REGION_NAMES.transferPlan}>
                {/* from 600px up the columns keep their widths; below it they shrink to their content, with less padding, so that
                    the table stays on screen on a phone (the box scrolls, with an edge fade, only when it still cannot fit) */}
                <Table size="small" sx={{ '& th, & td': { px: { xs: 0.75, sm: 2 } } }}>
                    <TableHead>
                        <TableRow>
                            <TableCell sx={{ width: { sm: '30%' } }}>Entity</TableCell>
                            <TableCell>Item</TableCell>
                            <TableCell align="right" sx={{ width: { sm: '120px' } }}>Each period</TableCell>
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
                                                {eachPeriodText(entity, transfer, parts)}
                                            </Typography>
                                        </TableCell>
                                    </TableRow>
                                );
                            })
                        )}
                    </TableBody>
                </Table>
                </ScrollX>
            </AccordionDetails>
        </Accordion>
    );
}

export const TransferPlanPanel = memo(TransferPlanPanelComponent);
