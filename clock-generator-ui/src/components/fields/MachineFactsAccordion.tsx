import type { ItemRef } from "clock-generator/light";
import ExpandMore from '@mui/icons-material/ExpandMore';
import Input from '@mui/icons-material/Input';
import Output from '@mui/icons-material/Output';
import Schedule from '@mui/icons-material/Schedule';
import {
    Accordion,
    AccordionDetails,
    AccordionSummary,
    Box,
    Chip,
    Divider,
    Typography,
    Tooltip,
} from '@mui/material';
import type { MachineTargetRate, SerializableMachineFacts } from 'clock-generator/browser';
import type { ReactNode } from 'react';
import { ItemIcon } from '@/controls/FactorioIcon';
import { GameName } from '@/controls/GameName';
import { useBuildSection } from '@/hooks/useBuildSection';
import { productKindOf } from '@/utils/fluids';
import { TICK_DECIMALS, formatNumberText, formatRateText, maxRateLabel, maxRateText } from '@/utils/numberText';

interface MachineFactsAccordionProps {
    machine_id: number;
    facts: SerializableMachineFacts | null;
    error?: string | null;
    heading_level?: 3 | 4;
    inline?: boolean;
    target_rate?: MachineTargetRate;
}

export function MachineFactsAccordion({ facts, error, heading_level = 4, machine_id, inline = false, target_rate }: MachineFactsAccordionProps) {
    const [expanded, setExpanded] = useBuildSection(`machine-facts:${machine_id}`);
    if (error) {
        return (
            <Typography variant="caption" sx={{ color: 'error.light' }}>
                Error computing facts: {error}
            </Typography>
        );
    }

    if (!facts) {
        return null;
    }

    const share = target_rate?.crafting_share ?? 1;
    const rateTextOf = (rate: number, product_kind?: 'fluid') =>
        target_rate ? formatRateText(rate, { product_kind }) : maxRateText(rate, undefined, product_kind === 'fluid');
    const output_rate = target_rate?.output_rate_per_second ?? facts.output_rate_per_second;
    const output_rate_text = rateTextOf(output_rate, facts.product_kind);
    const rate_context = target_rate ? 'planned at target' : 'at maximum crafting speed';
    const details = (
            <AccordionDetails sx={{ pt: 0 }}>
                <Typography variant="caption" color="textSecondary" sx={{ display: 'block', mb: 1 }}>
                    {target_rate ? 'Planned rates at target, per machine in one copy of the build.' : 'Maximum rates while crafting continuously.'}
                </Typography>
                {/* Output Section */}
                <Box sx={{ mb: 2 }}>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mb: 1 }}>
                        <Output sx={{ fontSize: 18, color: 'text.secondary' }} />
                        <Typography variant="subtitle2" color="textSecondary">
                            Output
                        </Typography>
                    </Box>
                    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2 }}>
                        <FactItem
                            icon={facts.output_item}
                            label="Output Item"
                            value={<GameName id={facts.output_item} with_quality_pip />}
                        />
                        <FactItem
                            label="Amount Per Craft"
                            value={formatNumberText(facts.output_per_craft)}
                        />
                        <FactItem
                            label={target_rate ? 'Rate at the setpoint' : 'Max rate'}
                            value={output_rate_text}
                            tooltip={`${output_rate_text} ${rate_context}`}
                        />
                        {target_rate && <FactItem
                            label="Capacity used"
                            value={<Box component="span" sx={{ color: share > 1 ? 'warning.main' : 'inherit' }}>
                                {formatNumberText(share * 100, { max_decimals: 1 })}%{share > 1 ? ' — above max' : ''}
                            </Box>}
                        />}
                        {facts.output_block_size !== null && <FactItem
                            label="Output Block"
                            value={facts.output_block_size.toString()}
                        />}
                    </Box>
                </Box>

                <Divider sx={{ my: 1.5 }} />

                {/* Timing Section */}
                <Box sx={{ mb: 2 }}>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mb: 1 }}>
                        <Schedule sx={{ fontSize: 18, color: 'text.secondary' }} />
                        <Typography variant="subtitle2" color="textSecondary">
                            Timing
                        </Typography>
                    </Box>
                    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2 }}>
                        <FactItem
                            label="Craft"
                            value={`${formatNumberText(facts.ticks_per_craft, { max_decimals: TICK_DECIMALS })} ticks`}
                            tooltip={`${facts.ticks_per_craft} ticks`}
                        />
                        <FactItem
                            label="Bonus"
                            value={`${formatNumberText(facts.ticks_per_bonus_craft, { max_decimals: TICK_DECIMALS })} ticks`}
                            tooltip={`${facts.ticks_per_bonus_craft} ticks`}
                        />
                        <FactItem
                            label="Insertion Duration"
                            value={`${formatNumberText(facts.insertion_duration_ticks, { max_decimals: TICK_DECIMALS })} ticks`}
                            tooltip={`${facts.insertion_duration_ticks} ticks`}
                        />
                        <FactItem
                            label="Insertion Limit Multiplier"
                            value={formatNumberText(facts.overload_multiplier, { max_decimals: TICK_DECIMALS })}
                        />
                    </Box>
                </Box>

                {facts.fuel && (
                    <>
                        <Divider sx={{ my: 1.5 }} />
                        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2 }}>
                            <FactItem
                                icon={facts.fuel.item_name}
                                label={target_rate ? 'Fuel at target' : 'Fuel'}
                                value={<>{`${rateTextOf(facts.fuel.consumption_rate_per_second * share)} `}<GameName id={facts.fuel.item_name} with_quality_pip /></>}
                                tooltip={`${facts.fuel.consumption_rate_per_second * share}/s ${target_rate ? 'averaged at target' : 'while crafting'}`}
                            />
                            <FactItem
                                label="Fuel Per Craft"
                                value={formatNumberText(facts.fuel.amount_per_craft, { max_decimals: TICK_DECIMALS })}
                                tooltip={`${facts.fuel.amount_per_craft}`}
                            />
                        </Box>
                    </>
                )}

                {facts.inputs.length > 0 && (
                    <>
                        <Divider sx={{ my: 1.5 }} />

                        {/* Inputs Section */}
                        <Box>
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mb: 1 }}>
                                <Input sx={{ fontSize: 18, color: 'text.secondary' }} />
                                <Typography variant="subtitle2" color="textSecondary">
                                    {target_rate ? 'Inputs at target' : 'Inputs'}
                                </Typography>
                            </Box>
                            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                                {facts.inputs.map((input, index) => (
                                    <Box
                                        key={index}
                                        sx={{
                                            display: 'flex',
                                            flexWrap: 'wrap',
                                            alignItems: 'center',
                                            gap: 2,
                                            p: 1,
                                            bgcolor: 'action.hover',
                                            borderRadius: 1,
                                        }}
                                    >
                                        <ItemIcon item={input.item_name} size={24} alt="" />
                                        <Typography variant="body2" sx={{ minWidth: 120 }}>
                                            <GameName id={input.item_name} with_quality_pip />
                                        </Typography>
                                        <Tooltip title={`${rateTextOf(input.consumption_rate_per_second * share, productKindOf(input.item_name))} ${rate_context}`} arrow describeChild>
                                            <span>
                                                <Chip
                                                    size="small"
                                                    label={rateTextOf(input.consumption_rate_per_second * share, productKindOf(input.item_name))}
                                                    variant="outlined"
                                                    sx={{ fontSize: '0.7rem' }}
                                                />
                                            </span>
                                        </Tooltip>
                                        <Tooltip title="Required amount per craft" arrow describeChild>
                                            <span>
                                                <Chip
                                                    size="small"
                                                    label={`${input.amount_per_craft}/craft`}
                                                    variant="outlined"
                                                    sx={{ fontSize: '0.7rem' }}
                                                />
                                            </span>
                                        </Tooltip>
                                        <Tooltip title="Automated insertion limit quantity" arrow describeChild>
                                            <span>
                                                <Chip
                                                    size="small"
                                                    label={`limit: ${input.automated_insertion_limit}`}
                                                    variant="outlined"
                                                    sx={{ fontSize: '0.7rem' }}
                                                />
                                            </span>
                                        </Tooltip>
                                    </Box>
                                ))}
                            </Box>
                        </Box>
                    </>
                )}
            </AccordionDetails>
    );
    if (inline) return details;

    return (
        <Accordion
            expanded={expanded}
            onChange={(_, open) => setExpanded(open)}
            // Under the List's section heading, or the Diagram dialog's title.
            slotProps={{ heading: { component: `h${heading_level}` } }}
            sx={{
                mt: 1,
                bgcolor: 'background.paper',
                '&:before': { display: 'none' },
                boxShadow: 1,
            }}
            disableGutters
        >
            <AccordionSummary
                expandIcon={<ExpandMore />}
                sx={{
                    minHeight: 40,
                    '& .MuiAccordionSummary-content': {
                        my: 0.5,
                        alignItems: 'center',
                        gap: 1,
                    },
                }}
            >
                <Typography variant="body2" component="span" color="textSecondary">
                    Machine Facts
                </Typography>
                <Tooltip title={`${target_rate ? 'Planned output at target' : 'The most this machine can make'}: ${output_rate_text}`} arrow describeChild>
                    <Chip
                        size="small"
                        label={target_rate ? `at target ${output_rate_text}` : maxRateLabel(output_rate, undefined, facts.product_kind)}
                        variant="outlined"
                        sx={{ fontSize: '0.7rem' }}
                    />
                </Tooltip>
            </AccordionSummary>
            {details}
        </Accordion>
    );
}

interface FactItemProps {
    icon?: ItemRef;
    label: string;
    value: ReactNode;
    tooltip?: string;
}

const FACT_DESCRIPTIONS: Record<string, string> = {
    'Output Item': 'Output item name',
    'Fuel': 'Fuel items burned per second while crafting',
    'Fuel at target': 'Average fuel demand per second at the requested target',
    'Fuel Per Craft': 'Fuel items burned per craft',
    'Amount Per Craft': 'Amount produced per craft (including productivity)',
    'Max rate': 'Most this machine can make, in items per second',
    'Rate at the setpoint': 'Planned output per second for one machine in one copy of the build',
    'Capacity used': 'Planned demand as a percentage of this machine’s maximum capacity; above 100% exceeds its capacity',
    'Output Block': 'How many output items the machine holds before it stops crafting until some are taken out',
    'Craft': 'Ticks required per craft',
    'Bonus': 'Ticks per bonus craft from productivity',
    'Insertion Duration':
        'How long items can still be inserted, in ticks, before the machine takes no more ingredients because its output is full. '
        + 'It is impacted by both crafting speed and productivity.',
    'Insertion Limit Multiplier': 'Each ingredient\'s insertion limit is the amount a craft takes times this, rounded up',
    'Productivity': 'Productivity bonus percentage',
    'Crafting Speed': 'Machine crafting speed multiplier',
    'Recipe': 'Recipe name',
};

function FactItem({ icon, label, value, tooltip }: FactItemProps) {
    const base_description = FACT_DESCRIPTIONS[label];
    const description = tooltip && base_description
        ? <>{base_description}<br />{tooltip}</>
        : tooltip ?? base_description;
    const content = (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
            {icon && <ItemIcon item={icon} size={18} alt="" />}
            <Typography variant="body2" color="textSecondary">
                {label}:
            </Typography>
            <Typography variant="body2" sx={{ fontWeight: 'medium' }}>
                {value}
            </Typography>
        </Box>
    );
    return description ? (
        <Tooltip title={description} arrow describeChild>
            <span>{content}</span>
        </Tooltip>
    ) : content;
}
