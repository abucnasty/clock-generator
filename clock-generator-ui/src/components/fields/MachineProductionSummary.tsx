import { OVERLAY } from '@/theme/tokens';
import { sameItem, type ItemRef } from "clock-generator/light";
import ArrowForward from '@mui/icons-material/ArrowForward';
import LocalFireDepartmentOutlined from '@mui/icons-material/LocalFireDepartmentOutlined';
import { Box, Tooltip, Typography } from '@mui/material';
import type { MachineTargetRate, SerializableMachineFacts } from 'clock-generator/browser';
import { useGameNames } from '@/hooks/useGameNames';
import { formatNumberText, formatRateText, maxRateText, maxRateValue } from '@/utils/numberText';
import { ItemIcon } from '@/controls/FactorioIcon';
import { productKindOf } from '@/utils/fluids';
import { nameInSentence } from '@/utils/entityLabel';

/** Capacity or steady-state demand, always per machine in one copy of the build. */
export function MachineProductionSummary({ facts, target_rate, at_target = false }: { facts: SerializableMachineFacts; target_rate?: MachineTargetRate; at_target?: boolean }) {
    const { itemLabel } = useGameNames();
    const share = target_rate?.crafting_share ?? 1;
    const input_at_target = at_target && target_rate !== undefined;
    const mode = input_at_target ? 'planned at target' : 'maximum';
    const fuel_timing = input_at_target ? 'averaged at target' : 'while crafting';
    // Older saved facts have no output vector. Their scalar fields remain the main-product alias.
    const outputs = facts.outputs?.length ? facts.outputs : [{
        item_name: facts.output_item,
        amount_per_craft: facts.output_per_craft,
        rate_per_second: facts.output_rate_per_second,
        rate_ratio: facts.output_rate_ratio ?? { numerator: facts.output_rate_per_second, denominator: 1 },
        output_block_size: facts.output_block_size,
        stochastic: false,
    }];
    const target_rates_unavailable = at_target && outputs.some(output => !target_rate?.outputs?.some(candidate => sameItem(candidate.item_name, output.item_name)));
    return <Box role="group" aria-label={`${target_rate ? 'Production per machine at the setpoint' : 'Maximum production per machine'}`} sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.5 }}>
        {facts.inputs.length > 0 && <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0, maxWidth: '100%' }}>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
            {facts.inputs.map((input, index) => {
                const rate = input.consumption_rate_per_second * share;
                const kind = productKindOf(input.item_name);
                const quantity = input_at_target ? formatRateText(rate, { product_kind: kind }) : maxRateText(rate, undefined, kind === 'fluid');
                const rate_num = input_at_target ? formatNumberText(rate) : maxRateValue(rate);
                const label = `${itemLabel(input.item_name)}: ${mode} consumption ${rate_num} per second per machine (${formatNumberText(input.amount_per_craft)} per craft)`;
                return <Tooltip key={index} title={label} arrow>
                    <Box component="span" tabIndex={0} role="img" aria-label={label} sx={{ display: 'inline-flex', borderRadius: 0.5 }}>
                        <CountedIcon name={input.item_name} quantity={quantity} />
                    </Box>
                </Tooltip>;
            })}
            </Box>
        </Box>}
        <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
            {facts.inputs.length > 0 && <ArrowForward aria-hidden sx={{ fontSize: 14, color: 'text.secondary' }} />}
            <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.5 }}>
                {outputs.map((output, index) => {
                    const planned_rate = at_target
                        ? target_rate?.outputs?.find(candidate => sameItem(candidate.item_name, output.item_name))?.rate_per_second
                        : undefined;
                    const showing_capacity = !at_target || planned_rate === undefined;
                    const output_rate = showing_capacity ? output.rate_per_second : planned_rate;
                    const quantity = output_rate === undefined
                        ? '—'
                        : showing_capacity
                            ? maxRateText(output_rate, undefined, output.product_kind === 'fluid')
                            : formatRateText(output_rate, { product_kind: output.product_kind });
                    const rate_num = showing_capacity ? maxRateValue(output_rate) : formatNumberText(output_rate);
                    const rate_label = showing_capacity ? `${output.stochastic ? 'expected capacity' : 'capacity'} ${rate_num} per second` : `at target ${rate_num} per second`;
                    const label = `${itemLabel(output.item_name)}: ${rate_label} per machine. ${formatNumberText(output.amount_per_craft)} per craft${output.stochastic ? ', expected' : ''}.`;
                    return <Tooltip key={index} title={label} arrow>
                        <Box component="span" tabIndex={0} role="img" aria-label={`${itemLabel(output.item_name)}: ${quantity} ${output.stochastic ? 'expected' : ''}`} sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.25, borderRadius: 0.5 }}>
                            <CountedIcon name={output.item_name} quantity={quantity} />
                            {output.stochastic && <Typography component="span" variant="caption" color="textSecondary">Expected</Typography>}
                            {at_target && showing_capacity && <Typography component="span" variant="caption" color="textSecondary">Capacity</Typography>}
                        </Box>
                    </Tooltip>;
                })}
            </Box>
        </Box>
        {target_rates_unavailable && <Typography component="span" variant="caption" color="textSecondary">Rate at the setpoint unavailable</Typography>}
        {facts.fuel && (() => {
            const fuel_rate = facts.fuel.consumption_rate_per_second * share;
            const fuel_num = input_at_target ? formatNumberText(fuel_rate) : maxRateValue(fuel_rate);
            return <Tooltip title={`Consumes ${nameInSentence(itemLabel(facts.fuel.item_name))} as fuel: ${fuel_num}/s ${fuel_timing} (${formatNumberText(facts.fuel.amount_per_craft)} per craft).`} arrow>
                <Box component="span" tabIndex={0} role="img" aria-label={`Fuel: ${itemLabel(facts.fuel.item_name)}, ${fuel_num} per second ${fuel_timing}`} sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.25, borderLeft: 1, borderColor: 'divider', pl: 0.75, borderRadius: 0.5 }}>
                    <LocalFireDepartmentOutlined aria-hidden sx={{ fontSize: 14 }} />
                    <Typography component="span" variant="caption">Fuel</Typography>
                    <ItemIcon item={facts.fuel.item_name} size={18} alt="" />
                </Box>
            </Tooltip>;
        })()}
        {target_rate && <Tooltip title={`Demand for one machine in one copy of the build. ${share > 1 ? 'Above capacity: lower the target or add capacity.' : 'Planned steady-state utilization; generated-clock performance may differ.'}`} arrow>
            <Typography component="span" tabIndex={0} variant="caption" sx={{ color: share > 1 ? 'warning.main' : 'text.secondary', whiteSpace: 'nowrap', borderRadius: 0.5 }}>
                {formatNumberText(share * 100, { max_decimals: 1 })}% capacity{share > 1 ? ' — above max' : ''}
            </Typography>
        </Tooltip>}
    </Box>;
}

function CountedIcon({ name, quantity }: { name: ItemRef; quantity: string }) {
    return <Box component="span" aria-hidden sx={{ display: 'inline-grid', minWidth: 28, height: 42, justifyItems: 'center' }}>
        <Box component="span" sx={{ gridArea: '1 / 1', alignSelf: 'start', display: 'flex' }}>
            <ItemIcon item={name} size={28} alt="" />
        </Box>
        <Typography component="span" sx={{ gridArea: '1 / 1', alignSelf: 'end', zIndex: 1, color: OVERLAY.label, fontSize: 11, fontWeight: 700, lineHeight: '13px', whiteSpace: 'nowrap', bgcolor: OVERLAY.backing, px: '2px', borderRadius: '3px' }}>
            {quantity}
        </Typography>
    </Box>;
}
