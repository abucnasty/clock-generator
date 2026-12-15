import { SetpointRateField } from './SetpointRateField';
import type { SetpointRate } from 'clock-generator/light';
import { Box, ButtonBase, MenuItem, Paper, TextField, Typography } from '@mui/material';
import { ExpandLess, ExpandMore, InfoOutlined, WarningAmber } from '@mui/icons-material';
import { useId, useMemo, useState, type ReactNode } from 'react';
import type { SetpointReason } from 'clock-generator/light';
import { useGameNames } from '../hooks/useGameNames';
import { setpointRefusalWords } from '../utils/setpointRefusalText';
import { nameQualifiedItemsInText } from '../utils/gameNames';
import { COPY_OFFSET_MIN_TILES, copyOffsetOf, copyOffsetShown, SIDES, type CopyOffset, type Side } from '../utils/copyOffset';
import { HelpButton } from './HelpButton';
import { copiesProblem } from '../utils/copiesProblem';
import { ItemPickerField } from './ItemPickerField';
import { keyOfRef, refOfKey } from '../utils/itemBridge';
import { NumberField } from './NumberField';
import { TARGET_ITEM_NAME } from '../utils/a11yLabels';
import { itemsPerSecondHelper } from '../utils/numberText';
import { ELEMENT_IDS } from '../utils/firstProblem';
import { SETPOINT_HEADING_ID } from '../utils/introCard';
import { targetRateLineOf, type MachinesMax } from '../utils/targetRateLimit';
import { COUNTS_CHOICES, COUNTS_TEXT, type TargetCounts } from '../utils/targetCounts';
import { FLUID_SETPOINT_CAPTION, MODELED_FLUID_SETPOINT_CAPTION } from '../utils/pasteTarget';

interface SetpointFormProps {
    /** The item or fluid the setpoint counts, as the form keys it; "" for none */
    item: string;
    itemsPerSecond: SetpointRate;
    /** Number of duplicate setups being modeled; may be fractional, such as 5.5, for a partial block */
    copies: number;
    /** What the rate counts: the item made and taken out, or the item brought in and destroyed */
    counts: TargetCounts;
    /** The most the machines making (or destroying) the item can make, for the problem line under Items per Second; null while unknown */
    machinesMax: MachinesMax | null;
    /** Every item the picker offers; a setpoint that counts an item made offers the fluids too */
    itemNames: string[];
    /** What the build's machines make, each at its quality: the first tab of the picker for an item made */
    madeItems?: readonly string[];
    /** What the build's machines take in, each at its quality: the first tab for an item destroyed */
    usedItems?: readonly string[];
    /** The setpoint counts a fluid */
    fluid?: boolean;
    modeledFluid?: boolean;
    /** What the engine says of the item chosen, where it refuses it */
    reason?: SetpointReason | null;
    onItemChange: (item: string) => void;
    onItemsPerSecondChange: (value: SetpointRate) => void;
    onCountsChange: (counts: TargetCounts) => void;
    onCopiesChange: (value: number) => void;
    /** Where the next copy stands from this one, in tiles; undefined while not given */
    copyOffset?: CopyOffset;
    /** Whether to ask for it: the copies drop onto a belt from inserters whose places are known */
    showCopyOffset?: boolean;
    onCopyOffsetChange?: (value: CopyOffset | undefined) => void;
    /** What the engine says of whether the copies' drops fit at that gap, for the window cycle estimated from the settings; null while it says nothing */
    copyOffsetNote?: string | null;
    /** Pickup assumptions and research information alongside the per-copy rate. */
    researchSlot?: ReactNode;
}

export function SetpointForm({
    item,
    itemsPerSecond,
    copies,
    counts,
    machinesMax,
    itemNames,
    madeItems = [],
    usedItems = [],
    fluid = false,
    modeledFluid = false,
    reason = null,
    onItemChange,
    onItemsPerSecondChange,
    onCountsChange,
    onCopiesChange,
    copyOffset,
    showCopyOffset = false,
    onCopyOffsetChange,
    copyOffsetNote,
    researchSlot,
}: SetpointFormProps) {
    const spacingNoteId = useId();
    const [noteOpen, setNoteOpen] = useState(false);
    const shown = copyOffsetShown(copyOffset);
    const { names } = useGameNames();
    const made = counts === 'made';
    const priority = useMemo(() => {
        const items = (made ? madeItems : usedItems).flatMap(key => refOfKey(key) ?? []);
        return items.length > 0 ? { label: made ? 'Made by this build' : 'Used by this build', items } : undefined;
    }, [made, madeItems, usedItems]);
    // The worker supplies the spacing assessment as prose. Only the crowded case rules out every spacing.
    const spacingWarning = copyOffsetNote?.includes('no spacing of the copies fits')
        ? 'No spacing fits — hands wait for room'
        : copyOffsetNote?.includes('wait for room') ? 'Hands wait for room at this spacing' : null;
    return (
        // the heading is focused by script when the intro card or a dialog that held the focus goes
        <Paper component="section" variant="outlined" data-build-anchor="target" aria-labelledby={SETPOINT_HEADING_ID}
            sx={{ mb: 0.75, px: 1.25, pt: 1.25, pb: 0.5, scrollMarginTop: 120,
                '& .MuiInputBase-root': { fontSize: 14.5 },
                '& .MuiInputBase-sizeSmall': { minHeight: 32 },
                '& .MuiInputAdornment-positionEnd button svg': { fontSize: 16 },
                '& .MuiAutocomplete-inputRoot.MuiInputBase-root': { py: 0.3 },
                '& .MuiInputBase-inputSizeSmall:not(.MuiAutocomplete-input)': { py: 0.75 }, borderColor: 'var(--studio-frame)', containerType: 'inline-size', containerName: 'setpoint' }}>
            <Box sx={{ display: 'grid', gap: 1.25, alignItems: 'start', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
                '@container setpoint (min-width: 780px)': { gridTemplateColumns: 'auto minmax(0, 1fr) 156px 185px 104px' } }}>
                <Typography component="h2" variant="subtitle1" id={SETPOINT_HEADING_ID} tabIndex={-1}
                    sx={{ fontWeight: 700, alignSelf: 'center', scrollMarginTop: 120, gridColumn: '1 / -1', '@container setpoint (min-width: 780px)': { gridColumn: 'auto' } }}>Setpoint</Typography>
                <ItemPickerField
                    inputId={ELEMENT_IDS.targetItem}
                    sx={{ minWidth: 0, gridColumn: '1 / -1', '@container setpoint (min-width: 780px)': { gridColumn: 'auto' } }}
                    options={itemNames}
                    allowFluids={made}
                    priority={priority}
                    value={refOfKey(item)}
                    onChange={value => onItemChange(keyOfRef(value))}
                    errorText={reason ? nameQualifiedItemsInText(names, setpointRefusalWords(reason)) : undefined}
                    label="Item"
                    required
                    // the label says "Item" in every row: say whose it is
                    inputAriaLabel={TARGET_ITEM_NAME}
                />
                <SetpointRateField value={itemsPerSecond} copies={copies} onChange={onItemsPerSecondChange} fluid={fluid}
                    capacity_problem={targetRateLineOf({ itemsPerSecond, copies, max: machinesMax, counts, fluid })} />
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
                    <TextField select size="small" fullWidth label={COUNTS_TEXT.label} value={counts}
                        onChange={(event) => onCountsChange(event.target.value as TargetCounts)} sx={{ minWidth: 0 }}>
                        {COUNTS_CHOICES.map(choice => <MenuItem key={choice.value} value={choice.value}>{choice.label}</MenuItem>)}
                    </TextField>
                    <HelpButton label={COUNTS_TEXT.helpLabel}>
                        <Typography variant="body2" sx={{ mb: 1 }}>{COUNTS_TEXT.helpMade}</Typography>
                        <Typography variant="body2">{COUNTS_TEXT.helpDestroyed}</Typography>
                    </HelpButton>
                </Box>
                <NumberField
                    id={ELEMENT_IDS.targetCopies}
                    label="Copies"
                    value={copies}
                    onValueChange={(val) => onCopiesChange(val ?? 0)}
                    min={0}
                    step={0.5}
                    sx={{ minWidth: 0 }}
                    size="small"
                    required
                    error={Boolean(copiesProblem(copies))}
                    problem={copiesProblem(copies)}
                    preserveInputOnBlur={Boolean(copiesProblem(copies))}
                />
            </Box>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 1, rowGap: 0.5, mt: 0.5 }}>
                {showCopyOffset && onCopyOffsetChange && (
                    <Box sx={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 0.75, rowGap: 0.5 }}>
                        <Typography variant="caption" color="text.secondary" component="span">Next copy stands</Typography>
                        {shown === 'diagonal' ? (
                            <Typography variant="caption" component="span" sx={{ fontWeight: 600 }}>{`${Math.abs(copyOffset!.x)} tiles ${copyOffset!.x < 0 ? 'west' : 'east'} and ${Math.abs(copyOffset!.y)} tiles ${copyOffset!.y < 0 ? 'north' : 'south'}`}</Typography>
                        ) : (
                            <NumberField
                                id={ELEMENT_IDS.targetCopyOffset}
                                inputAriaLabel="Tiles to the next copy"
                                value={shown.tiles}
                                onValueChange={(val) => onCopyOffsetChange(copyOffsetOf(val ?? null, shown.side))}
                                min={COPY_OFFSET_MIN_TILES}
                                step={1}
                                sx={{ width: 76, '& .MuiInputBase-root': { height: 30 }, '& input': { py: 0.4, fontSize: 13 } }}
                                size="small"
                            />
                        )}
                        <Typography variant="caption" color="text.secondary" component="span">tiles</Typography>
                        {shown !== 'diagonal' && (
                            <TextField select size="small" value={shown.side} slotProps={{ htmlInput: { 'aria-label': 'Side of the next copy' } }}
                                onChange={(event) => onCopyOffsetChange(copyOffsetOf(shown.tiles, event.target.value as Side))} sx={{ minWidth: 76, '& .MuiSelect-select': { py: 0.4, fontSize: 13 } }}>
                                {SIDES.map(side => <MenuItem key={side} value={side}>{side}</MenuItem>)}
                            </TextField>
                        )}
                        <Typography variant="caption" color="text.secondary" component="span">of this one</Typography>
                        <HelpButton label="About the next copy">
                            <Typography variant="body2" sx={{ mb: 1 }}>Where the next copy of the build stands, so that the drops of all the copies onto a shared belt can be checked. Leave it empty when the copies have belts of their own.</Typography>
                        </HelpButton>
                        {spacingWarning && (
                            <Typography component="span" role="status" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, color: 'warning.main', fontSize: 13, fontWeight: 700 }}>
                                <WarningAmber sx={{ fontSize: 17 }} />{spacingWarning}
                            </Typography>
                        )}
                        {copyOffsetNote && (
                            <ButtonBase onClick={() => setNoteOpen(v => !v)} aria-expanded={noteOpen} aria-controls={noteOpen ? spacingNoteId : undefined}
                                sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.4, px: 0.75, py: 0.2, borderRadius: 1, border: '1px solid var(--studio-control)', bgcolor: 'var(--studio-head)', color: 'var(--studio-other-text)', fontSize: 12, '&:hover': { borderColor: 'var(--studio-other)' } }}>
                                {!spacingWarning && <InfoOutlined sx={{ fontSize: 14 }} />}
                                <span>{spacingWarning ? 'Details' : 'Belt spacing note'}</span>
                                {noteOpen ? <ExpandLess sx={{ fontSize: 15 }} /> : <ExpandMore sx={{ fontSize: 15 }} />}
                            </ButtonBase>
                        )}
                    </Box>
                )}
                <Typography variant="caption" color="text.secondary" sx={{ display: 'inline-flex', alignItems: 'center', columnGap: 0.5 }}>
                    <Box component="span">{fluid ? (modeledFluid ? MODELED_FLUID_SETPOINT_CAPTION : FLUID_SETPOINT_CAPTION) : itemsPerSecondHelper(itemsPerSecond, copies)}</Box>
                    <HelpButton label="About copies">
                        <Typography variant="body2" sx={{ mb: 1 }}>Describe one build in the Build section: its machines, inserters, belts, and chests. Copies is how many identical builds you want to model.</Typography>
                        <Typography variant="body2" sx={{ mb: 1 }}>{fluid
                            ? 'For a fluid, the rate is fluid units per second across all copies.'
                            : 'Items per Second is the combined target for all copies. For example, 250 items/s with 5 copies means each build makes 50 items/s.'}</Typography>
                        <Typography variant="body2">Copies may include a partial build, such as 0.5 or 2.25. You do not need to duplicate the rows for each copy.</Typography>
                    </HelpButton>
                </Typography>
                {researchSlot}
            </Box>
            {showCopyOffset && onCopyOffsetChange && copyOffsetNote && noteOpen && (
                <Typography variant="body2" color="text.secondary" id={spacingNoteId} role={spacingWarning ? undefined : "status"} data-testid="copy-offset-note" sx={{ mt: 0.75, px: 1, py: 0.5, bgcolor: 'var(--studio-ruler)', borderLeft: '3px solid', borderColor: spacingWarning ? 'warning.main' : 'info.main', borderRadius: '0 4px 4px 0', fontSize: 12.5 }}>{copyOffsetNote}</Typography>
            )}
        </Paper>
    );
}
