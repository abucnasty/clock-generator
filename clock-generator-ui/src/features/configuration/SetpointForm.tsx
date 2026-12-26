import { Box, ButtonBase, Paper, Typography } from '@mui/material';
import ExpandLess from '@mui/icons-material/ExpandLess';
import ExpandMore from '@mui/icons-material/ExpandMore';
import InfoOutlined from '@mui/icons-material/InfoOutlined';
import WarningAmber from '@mui/icons-material/WarningAmber';
import { useId, useMemo, useState, type ReactNode } from 'react';
import { modeledFluidProducts, sameItem } from 'clock-generator/light';
import { CopiesField } from '@/controls/CopiesField';
import { HelpButton } from '@/controls/HelpButton';
import { ItemPickerField } from '@/controls/ItemPickerField';
import { NumberField } from '@/controls/NumberField';
import { SelectField } from '@/controls/SelectField';
import { SetpointRateField } from '@/controls/SetpointRateField';
import { useGameNames } from '@/hooks/useGameNames';
import { TARGET_ITEM_NAME } from '@/utils/a11yLabels';
import { asksCopyOffset, COPY_OFFSET_MIN_TILES, copyOffsetOf, copyOffsetShown, SIDES } from '@/utils/copyOffset';
import { ELEMENT_IDS } from '@/utils/firstProblem';
import { isFluidSetpoint } from '@/utils/fluids';
import { SETPOINT_HEADING_ID } from '@/utils/introCard';
import { itemsPerSecondHelper } from '@/utils/numberText';
import { FLUID_SETPOINT_CAPTION, MODELED_FLUID_SETPOINT_CAPTION } from '@/utils/pasteTarget';
import { setpointRefusalWords } from '@/utils/setpointRefusalText';
import { COUNTS_CHOICES, COUNTS_TEXT, countsOf } from '@/utils/targetCounts';
import { highestSetpointOf, targetRateLineOf } from '@/utils/targetRateLimit';
import { useConfigurationActions, useConfigurationState } from './useConfiguration';

interface SetpointFormProps {
    /** Pickup assumptions and research information alongside the per-copy rate. */
    research_slot?: ReactNode;
}

/** The build's setpoint; its values and edits come from the nearest Configuration provider. */
export function SetpointForm({ research_slot }: SetpointFormProps) {
    const {
        config,
        engine_config,
        machines_max,
        item_names_composite: item_names,
        eligible_outputs: made_items,
        destroyed_item_names: used_items,
        setpoint_reason: reason,
        checked_coverage,
    } = useConfigurationState();
    const { updateSetpoint, undoable } = useConfigurationActions();
    const { item, items_per_second, copies, copy_offset } = config.setpoint;
    const counts = countsOf(config.setpoint);
    const fluid = isFluidSetpoint(config.setpoint);
    const modeled_fluid = modeledFluidProducts(engine_config.fluid_topology).some(entry => sameItem(entry, engine_config.setpoint.item));
    const show_copy_offset = asksCopyOffset(config.setpoint);
    const copy_offset_note = checked_coverage?.dropRoom;
    const spacing_note_id = useId();
    const [note_open, setNoteOpen] = useState(false);
    const shown = copyOffsetShown(copy_offset);
    const { names } = useGameNames();
    const made = counts === 'made';
    const priority = useMemo(() => {
        const items = (made ? made_items : used_items).filter(entry => entry !== null);
        return items.length > 0 ? { label: made ? 'Made by this build' : 'Used by this build', items } : undefined;
    }, [made, made_items, used_items]);
    // The worker supplies the spacing assessment as prose. Only the crowded case rules out every spacing.
    const spacing_warning = copy_offset_note?.includes('no spacing of the copies fits')
        ? 'No spacing fits — hands wait for room'
        : copy_offset_note?.includes('wait for room') ? 'Hands wait for room at this spacing' : null;
    return (
        // the heading is focused by script when the intro card or a dialog that held the focus goes
        <Paper component="section" variant="outlined" data-build-anchor="target" aria-labelledby={SETPOINT_HEADING_ID}
            sx={{ mb: 0.75, px: 1.25, pt: 1.25, pb: 0.5, scrollMarginTop: 120,
                '& .MuiInputBase-root': { fontSize: 14.5 },
                '& .MuiInputBase-sizeSmall': { minHeight: 32 },
                '& .MuiInputAdornment-positionEnd button svg': { fontSize: 16 },
                '& .MuiAutocomplete-inputRoot.MuiInputBase-root': { py: 0.3 },
                '& :where(.MuiInputBase-sizeSmall) > .MuiInputBase-input:not(.MuiAutocomplete-input)': { py: 0.75 }, borderColor: 'var(--studio-frame)', containerType: 'inline-size', containerName: 'setpoint' }}>
            <Box sx={{ display: 'grid', gap: 1.25, alignItems: 'start', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
                '@container setpoint (min-width: 780px)': { gridTemplateColumns: 'auto minmax(0, 1fr) 156px 185px 104px' } }}>
                <Typography component="h2" variant="subtitle1" id={SETPOINT_HEADING_ID} tabIndex={-1}
                    sx={{ fontWeight: 700, alignSelf: 'center', scrollMarginTop: 120, gridColumn: '1 / -1', '@container setpoint (min-width: 780px)': { gridColumn: 'auto' } }}>Setpoint</Typography>
                <ItemPickerField
                    input_id={ELEMENT_IDS.targetItem}
                    sx={{ minWidth: 0, gridColumn: '1 / -1', '@container setpoint (min-width: 780px)': { gridColumn: 'auto' } }}
                    options={item_names}
                    allow_fluids={made}
                    priority={priority}
                    value={item}
                    onChange={value => updateSetpoint('item', value)}
                    error_text={reason ? setpointRefusalWords(reason, names) : undefined}
                    label="Item"
                    required
                    // the label says "Item" in every row: say whose it is
                    input_aria_label={TARGET_ITEM_NAME}
                />
                <SetpointRateField value={items_per_second} copies={copies} onChange={value => updateSetpoint('items_per_second', value)} fluid={fluid}
                    capacity_problem={targetRateLineOf({ items_per_second, copies, max: machines_max, counts, fluid })}
                    highest={highestSetpointOf(machines_max, copies)} onUseHighest={undoable.setRate} />
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
                    <SelectField fullWidth label={COUNTS_TEXT.label} value={counts} options={COUNTS_CHOICES.map(choice => choice.value)}
                        render={value => COUNTS_CHOICES.find(choice => choice.value === value)?.label}
                        onChange={value => updateSetpoint('counts', value)} sx={{ minWidth: 0 }} />
                    <HelpButton label={COUNTS_TEXT.helpLabel}>
                        <Typography variant="body2" sx={{ mb: 1 }}>{COUNTS_TEXT.helpMade}</Typography>
                        <Typography variant="body2">{COUNTS_TEXT.helpDestroyed}</Typography>
                    </HelpButton>
                </Box>
                <CopiesField id={ELEMENT_IDS.targetCopies} value={copies} onChange={value => updateSetpoint('copies', value)} />
            </Box>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 1, rowGap: 0.5, mt: 0.5 }}>
                {show_copy_offset && (
                    <Box sx={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 0.75, rowGap: 0.5 }}>
                        <Typography variant="caption" color="textSecondary" component="span">Next copy stands</Typography>
                        {shown === 'diagonal' ? (
                            <Typography variant="caption" component="span" sx={{ fontWeight: 600 }}>{`${Math.abs(copy_offset!.x)} tiles ${copy_offset!.x < 0 ? 'west' : 'east'} and ${Math.abs(copy_offset!.y)} tiles ${copy_offset!.y < 0 ? 'north' : 'south'}`}</Typography>
                        ) : (
                            <NumberField
                                id={ELEMENT_IDS.targetCopyOffset}
                                input_aria_label="Tiles to the next copy"
                                value={shown.tiles}
                                onValueChange={(val) => updateSetpoint('copy_offset', copyOffsetOf(val ?? null, shown.side))}
                                min={COPY_OFFSET_MIN_TILES}
                                step={1}
                                sx={{ width: 76, '& .MuiInputBase-root': { height: 30 }, '& input': { py: 0.4, fontSize: 13 } }}
                                size="small"
                            />
                        )}
                        {shown !== 'diagonal' && <Typography variant="caption" color="textSecondary" component="span">tiles</Typography>}
                        {shown !== 'diagonal' && (
                            <SelectField value={shown.side} input_aria_label="Side of the next copy" options={SIDES}
                                onChange={side => updateSetpoint('copy_offset', copyOffsetOf(shown.tiles, side))} sx={{ minWidth: 76, '& .MuiSelect-select': { py: 0.4, fontSize: 13 } }} />
                        )}
                        <Typography variant="caption" color="textSecondary" component="span">of this one</Typography>
                        <HelpButton label="About the next copy">
                            <Typography variant="body2" sx={{ mb: 1 }}>Where the next copy of the build stands, so that the drops of all the copies onto a shared belt can be checked. Leave it empty when the copies have belts of their own.</Typography>
                        </HelpButton>
                        {spacing_warning && (
                            <Typography component="span" role="status" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, color: 'warning.main', fontSize: 13, fontWeight: 700 }}>
                                <WarningAmber sx={{ fontSize: 17 }} />{spacing_warning}
                            </Typography>
                        )}
                        {copy_offset_note && (
                            <ButtonBase onClick={() => setNoteOpen(v => !v)} aria-expanded={note_open} aria-controls={note_open ? spacing_note_id : undefined}
                                sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.4, px: 0.75, py: 0.2, borderRadius: 1, border: '1px solid var(--studio-control)', bgcolor: 'var(--studio-head)', color: 'var(--studio-other-text)', fontSize: 12, '&:hover': { borderColor: 'var(--studio-other)' } }}>
                                {!spacing_warning && <InfoOutlined sx={{ fontSize: 14 }} />}
                                <span>{spacing_warning ? 'Details' : 'Belt spacing note'}</span>
                                {note_open ? <ExpandLess sx={{ fontSize: 15 }} /> : <ExpandMore sx={{ fontSize: 15 }} />}
                            </ButtonBase>
                        )}
                    </Box>
                )}
                <Typography variant="caption" color="textSecondary" sx={{ display: 'inline-flex', alignItems: 'center', columnGap: 0.5 }}>
                    <Box component="span">{fluid ? (modeled_fluid ? MODELED_FLUID_SETPOINT_CAPTION : FLUID_SETPOINT_CAPTION) : itemsPerSecondHelper(items_per_second, copies)}</Box>
                    <HelpButton label="About copies">
                        <Typography variant="body2" sx={{ mb: 1 }}>Describe one build in the Build section: its machines, inserters, belts, and chests. Copies is how many identical builds you want to model.</Typography>
                        <Typography variant="body2" sx={{ mb: 1 }}>{fluid
                            ? 'For a fluid, the rate is fluid units per second across all copies.'
                            : 'Items per Second is the combined target for all copies. For example, 250 items/s with 5 copies means each build makes 50 items/s.'}</Typography>
                        <Typography variant="body2">Copies may include a partial build, such as 0.5 or 2.25. You do not need to duplicate the rows for each copy.</Typography>
                    </HelpButton>
                </Typography>
                {research_slot}
            </Box>
            {show_copy_offset && copy_offset_note && note_open && (
                <Typography variant="body2" color="textSecondary" id={spacing_note_id} role={spacing_warning ? undefined : "status"} data-testid="copy-offset-note" sx={{ mt: 0.75, px: 1, py: 0.5, bgcolor: 'var(--studio-ruler)', borderLeft: '3px solid', borderColor: spacing_warning ? 'warning.main' : 'info.main', borderRadius: '0 4px 4px 0', fontSize: 12.5 }}>{copy_offset_note}</Typography>
            )}
        </Paper>
    );
}
