import { useId, useMemo, type ReactNode } from 'react';
import { Box, Typography } from '@mui/material';
import { sameItem } from 'clock-generator/light';
import { HelpButton } from '@/controls/HelpButton';
import { ItemPickerField } from '@/controls/ItemPickerField';
import { NumberField } from '@/controls/NumberField';
import { SelectField } from '@/controls/SelectField';
import { SetpointRateField, type RateDraft } from '@/controls/SetpointRateField';
import { useConfigurationActions, useConfigurationState } from '@/features/configuration';
import { useGameNames } from '@/hooks/useGameNames';
import { TARGET_ITEM_NAME } from '@/utils/a11yLabels';
import { copiesProblem } from '@/utils/copiesProblem';
import { ELEMENT_IDS } from '@/utils/firstProblem';
import { isFluidSetpoint } from '@/utils/fluids';
import { fluidSetpointCaption, NO_TARGET_NOTE } from '@/utils/pasteTarget';
import { setpointRefusalWords } from '@/utils/setpointRefusalText';
import { COUNTS_CHOICES, COUNTS_TEXT, countsOf } from '@/utils/targetCounts';
import { highestSetpointOf, targetRateLineOf } from '@/utils/targetRateLimit';
import { useBuildEditor } from './editorPart';
import { wholeCopiesHint } from './model/buildState';
import { copiesCountHint } from './sections/sectionState';
import { useTypedStep } from './useTypedStep';

/** The setpoint of the build above the register, with the research beside the copies */
export function SetpointBar({ research, rate_draft }: { research: ReactNode; rate_draft: [RateDraft, (draft: RateDraft) => void] }) {
    const { config, engine_config, machines_max, item_names_composite, eligible_outputs, destroyed_item_names, checked_coverage } = useConfigurationState();
    const { updateSetpoint } = useConfigurationActions();
    const { names } = useGameNames();
    const target_refusal = checked_coverage?.targetRefusal;
    const target_error = target_refusal?.kind === 'fluid-quality'
        ? target_refusal.message
        : target_refusal?.kind === 'reason'
            ? setpointRefusalWords(target_refusal.reason, names)
            : undefined;
    const { facts, entities } = useBuildEditor();
    const rate_step = useTypedStep('rate'), copies_step = useTypedStep('copies');
    const { item, items_per_second, copies } = config.setpoint;
    const copies_note = copiesCountHint(facts, copies, entities);
    const copies_note_id = useId();
    const counts = countsOf(config.setpoint);
    const fluid = isFluidSetpoint(config.setpoint);
    const fluid_caption = fluidSetpointCaption(config.setpoint, engine_config.fluid_topology);
    const made = counts === 'made';
    const priority = useMemo(() => {
        const items = made ? eligible_outputs : destroyed_item_names;
        return items.length > 0 ? { label: made ? 'Made by this build' : 'Used by this build', items } : undefined;
    }, [made, eligible_outputs, destroyed_item_names]);
    // only where the choice means something: the build uses the item and makes none of it
    const is_only_used = item !== null && destroyed_item_names.some(it => sameItem(it, item)) && !eligible_outputs.some(it => sameItem(it, item));
    const nothing_made = entities.length === 0 || (item === null && !config.machines.some(({ recipe }) => recipe !== null));
    const read_refusal = item === null && !nothing_made && facts.read_state === 'current' && facts.products.length <= 1 && facts.product_problem == null
        ? (facts.setpoint_refusal != null
            ? { text: setpointRefusalWords(facts.setpoint_refusal, names), is_refusal: true }
            : facts.has_suggested_target === false
                ? { text: NO_TARGET_NOTE, is_refusal: false }
                : null)
        : null;
    return <Box component="section" aria-label="Setpoint" sx={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 1fr))', gap: 1.25, alignItems: 'start', p: 1.5, bgcolor: 'var(--studio-ruler)', borderBottom: '1px solid var(--studio-frame)' }}>
        {nothing_made ? <Typography variant="body2" sx={{ gridColumn: '1 / -1' }}>Choose a recipe to set the item</Typography> : <>
            <ItemPickerField input_id={ELEMENT_IDS.targetItem} sx={{ minWidth: 0, gridColumn: 'span 3' }} options={item_names_composite} allow_fluids={made} priority={priority}
                value={item} onChange={value => updateSetpoint('item', value)} error_text={target_error}
                label="Item" required input_aria_label={TARGET_ITEM_NAME} />
            <Box onBlur={rate_step.endStep} sx={{ display: 'grid', gridColumn: 'span 2', minWidth: 0 }}>
                <SetpointRateField value={items_per_second} copies={copies} fluid={fluid} draft_state={rate_draft} onChange={value => updateSetpoint('items_per_second', value, rate_step.joins)}
                    capacity_problem={targetRateLineOf({ items_per_second, copies, max: machines_max, counts, fluid })}
                    highest={highestSetpointOf(machines_max, copies)} onUseHighest={value => updateSetpoint('items_per_second', value)} />
            </Box>
            {fluid_caption !== null && <Typography variant="caption" color="textSecondary" data-fluid-setpoint-caption="" sx={{ gridColumn: '1 / -1' }}>
                {fluid_caption}
            </Typography>}
            {read_refusal !== null && <Typography variant="caption" data-setpoint-refusal=""
                color={read_refusal.is_refusal ? undefined : 'textSecondary'}
                sx={{ gridColumn: '1 / -1', ...(read_refusal.is_refusal && { color: 'error.light' }) }}>
                {read_refusal.text}
            </Typography>}
            {(is_only_used || !made) && <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, gridColumn: '1 / -1' }}>
                <SelectField fullWidth label={COUNTS_TEXT.label} value={counts} options={COUNTS_CHOICES.map(choice => choice.value)}
                    render={value => COUNTS_CHOICES.find(choice => choice.value === value)?.label} onChange={value => updateSetpoint('counts', value)} />
                <HelpButton label={COUNTS_TEXT.helpLabel}>
                    <Typography variant="body2" sx={{ mb: 1 }}>{COUNTS_TEXT.helpMade}</Typography>
                    <Typography variant="body2">{COUNTS_TEXT.helpDestroyed}</Typography>
                </HelpButton>
            </Box>}
        </>}
        <Box onBlur={copies_step.endStep} sx={{ gridColumn: 'span 2', minWidth: 0 }}>
            <NumberField id={ELEMENT_IDS.targetCopies} label="Copies" size="small" required min={0} step={1} value={copies} preserve_input_on_blur
                described_by={copies_note !== null ? copies_note_id : undefined}
                problem={wholeCopiesHint(copies) ?? copiesProblem(copies)} onValueChange={value => updateSetpoint('copies', value ?? 0, copies_step.joins)} sx={{ minWidth: 0 }} />
        </Box>
        <Box sx={{ gridColumn: 'span 3', minWidth: 0 }}>{research}</Box>
        {copies_note !== null && <Typography id={copies_note_id} variant="caption" color="textSecondary" data-copies-hint="" sx={{ gridColumn: '1 / -1' }}>{copies_note}</Typography>}
    </Box>;
}
