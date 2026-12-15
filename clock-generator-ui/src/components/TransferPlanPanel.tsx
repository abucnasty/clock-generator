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
import BlockIcon from '@mui/icons-material/Block';
import type { SerializableTransferPlan } from 'clock-generator/browser';
import { EnableControlMode, sameItem, type ItemRef } from 'clock-generator/light';
import { ENABLE_MODE_LABELS } from '../utils/enableRuleLabel';
import { entityLabel } from '../utils/entityLabel';
import { useGameNames } from '../hooks/useGameNames';
import { ItemIcon } from './ItemIcon';
import { GameName } from './GameName';
import { ScrollX } from './ScrollX';
import { SCROLL_REGION_NAMES } from '../utils/a11yLabels';
import { useBuildSection } from '../hooks/useBuildViewContext';
import { keyedItems } from '../utils/keyedItems';

interface TransferPlanPanelProps {
    transferPlan: SerializableTransferPlan;
    /** The LCM value that was actually used in the last simulation run */
    usedLcm: number;
    excludedIngredients: ItemRef[];
    onExcludeChange: (items: ItemRef[]) => void;
    interaction?: 'editable' | 'checking' | 'read-only';
}

/** "inserter" as "Inserter" */
function sentenceCase(text: string): string {
    return text.charAt(0).toUpperCase() + text.slice(1);
}

const ALWAYS_ON = ENABLE_MODE_LABELS[EnableControlMode.ALWAYS];

function formatFraction(numerator: number, denominator: number): string {
    if (denominator === 1) return String(numerator);
    return `${numerator}/${denominator}`;
}

function TransferPlanPanelComponent({
    transferPlan,
    usedLcm,
    excludedIngredients,
    onExcludeChange,
    interaction = 'editable',
}: TransferPlanPanelProps) {
    const [expanded, setExpanded] = useBuildSection('transfer-plan', true);
    const { entities, computed_lcm } = transferPlan;
    const { itemLabel } = useGameNames();

    const toggleExclude = (itemName: ItemRef) => {
        if (interaction !== 'editable') return;
        if (excludedIngredients.some(item => sameItem(item, itemName))) {
            onExcludeChange(excludedIngredients.filter(i => !sameItem(i, itemName)));
        } else {
            onExcludeChange([...excludedIngredients, itemName]);
        }
    };
    const isLcmOverridden = usedLcm !== computed_lcm;

    const summaryId = useId();
    const regionRef = useRef<HTMLDivElement>(null);
    const tooltipSlots = { popper: { container: () => regionRef.current } };
    return (
        <Accordion expanded={expanded} onChange={(_, open) => setExpanded(open)} slotProps={{ heading: { component: 'h3' }, region: { 'aria-labelledby': summaryId, ref: regionRef } }} sx={{ mt: 1 }}>
            <AccordionSummary id={summaryId} expandIcon={<ExpandMoreIcon />}>
                <Typography variant="subtitle1" component="span" sx={{ fontWeight: 'bold' }}>
                    Swing Plan
                </Typography>
            </AccordionSummary>
            <AccordionDetails sx={{ p: 0 }}>
                {/* here, not in the title: the title is a button, and a focusable chip in a button cannot be reached or named */}
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 2, py: 1 }}>
                    <Tooltip title="LCM: the number of output cycles in one window cycle (the least common multiple of every inserter's swings each output cycle)." describeChild slotProps={tooltipSlots}>
                        <Chip
                            tabIndex={0}
                            label={`LCM: ${computed_lcm}`}
                            size="small"
                            color="default"
                            variant="outlined"
                        />
                    </Tooltip>

                    {isLcmOverridden && (
                        <Tooltip title={`Manual LCM override active: ${usedLcm} (calculated: ${computed_lcm})`} describeChild slotProps={tooltipSlots}>
                            <Chip
                                tabIndex={0}
                                label={`Used: ${usedLcm}`}
                                size="small"
                                color="warning"
                                variant="outlined"
                            />
                        </Tooltip>
                    )}
                    {excludedIngredients.length > 0 && (
                        <Chip
                            icon={<BlockIcon />}
                            label={`${excludedIngredients.length} excluded`}
                            size="small"
                            variant="outlined"
                        />
                    )}
                </Box>
                <ScrollX label={SCROLL_REGION_NAMES.swingPlan}>
                {/* from 600px up the columns keep their widths; below it they shrink to their content, with less padding, so that the
                    Exclude from LCM column stays on screen on a phone (the box scrolls, with an edge fade, only when it still cannot fit) */}
                <Table size="small" sx={{ '& th, & td': { px: { xs: 0.75, sm: 2 } } }}>
                    <TableHead>
                        <TableRow>
                            <TableCell sx={{ width: { sm: '30%' } }}>Entity</TableCell>
                            <TableCell>Item</TableCell>
                            <TableCell align="right" sx={{ width: { sm: '120px' } }}>Swings / output cycle</TableCell>
                            <TableCell align="center" sx={{ width: { sm: '110px' } }}>Exclude from LCM</TableCell>
                        </TableRow>
                    </TableHead>
                    <TableBody>
                        {entities.map((entity) =>
                            // an inserter that fills both lanes of a belt with one item has a transfer per lane, both of that item
                            keyedItems(entity.item_transfers.map((transfer) => transfer.item_name)).map(({ key }, transferIdx) => {
                                const transfer = entity.item_transfers[transferIdx];
                                const isExcluded = excludedIngredients.some(item => sameItem(item, transfer.item_name));
                                const isFirstRow = transferIdx === 0;

                                return (
                                    <TableRow
                                        key={`${entity.entity_id}-${key}`}
                                        sx={{
                                            '& td': { borderBottom: isFirstRow || transferIdx > 0 ? undefined : 'none' },
                                        }}
                                    >
                                        <TableCell>
                                            {isFirstRow ? (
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
                                                <Typography
                                                    variant="body2"
                                                    sx={{
                                                        textDecoration: isExcluded ? 'line-through' : 'none',
                                                        color: isExcluded ? 'text.secondary' : 'text.primary',
                                                    }}
                                                >
                                                    <GameName id={transfer.item_name} withQualityPip />
                                                </Typography>
                                            </Box>
                                        </TableCell>
                                        <TableCell align="right">
                                            <Typography
                                                variant="body2"
                                                sx={{
                                                    fontFamily: 'monospace',
                                                    color: isExcluded ? 'text.secondary' : 'text.primary',
                                                }}
                                            >
                                                {formatFraction(transfer.numerator, transfer.denominator)}
                                            </Typography>
                                        </TableCell>
                                        <TableCell align="center">
                                            <Tooltip
                                                title={
                                                    interaction !== 'editable' ? (interaction === 'checking' ? 'Checking the build. Changes are unavailable.' : 'This plan is out of date. Check the build before changing it.') : isExcluded
                                                        ? 'Click to include in LCM'
                                                        : `Click to exclude from LCM. An inserter whose items are all excluded is set to ${ALWAYS_ON} unless it already has an enable rule of your own.`
                                                }
                                                describeChild
                                                slotProps={tooltipSlots}
                                            >
                                                <Chip
                                                    // starts with the word on the chip, and says what it is about
                                                    aria-label={`${isExcluded ? 'Excluded from' : 'Included in'} LCM: ${itemLabel(transfer.item_name)}`}
                                                    icon={isExcluded ? <BlockIcon /> : undefined}
                                                    label={isExcluded ? 'Excluded' : 'Included'}
                                                    size="small"
                                                    variant={isExcluded ? 'filled' : 'outlined'}
                                                    onClick={interaction === 'read-only' ? undefined : () => toggleExclude(transfer.item_name)}
                                                    aria-disabled={interaction === 'checking' || undefined}
                                                    onKeyDown={interaction === 'checking' ? event => {
                                                        if (event.key === 'Enter' || event.key === ' ') event.preventDefault();
                                                    } : undefined}
                                                    sx={{ minWidth: 84, cursor: interaction === 'editable' ? 'pointer' : 'default' }}
                                                />
                                            </Tooltip>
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
                        after which they all come out whole. Excluded ingredients are left out of that calculation, and an
                        inserter whose items are all excluded is forced to <strong>{ALWAYS_ON}</strong>, unless you gave
                        it an enable rule of your own, which stays.
                        Generate again after making changes.
                    </Typography>
                </Box>
            </AccordionDetails>
        </Accordion>
    );
}

export const TransferPlanPanel = memo(TransferPlanPanelComponent);
