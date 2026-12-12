import { SetpointRateField } from './SetpointRateField';
import type { SetpointRate } from 'clock-generator/light';
import { Box, ButtonBase, MenuItem, Paper, TextField, Typography } from '@mui/material';
import { ExpandLess, ExpandMore, InfoOutlined, WarningAmber } from '@mui/icons-material';
import { useId, useState, type ReactNode } from 'react';
import { fluidSetpointProductOf, refusalOfPickIn, type SetpointOutput, type SetpointReason } from 'clock-generator/light';
import { useGameNames } from '../hooks/useGameNames';
import { setpointRefusalWords } from '../utils/setpointRefusalText';
import { nameQualifiedItemsInText } from '../utils/gameNames';
import { COPY_OFFSET_MIN_TILES, copyOffsetOf, copyOffsetShown, SIDES, type CopyOffset, type Side } from '../utils/copyOffset';
import { HelpButton } from './HelpButton';
import { copiesProblem } from '../utils/copiesProblem';
import { ItemSelector } from './ItemSelector';
import { NumberField } from './NumberField';
import { TARGET_RECIPE_NAME } from '../utils/a11yLabels';
import { itemsPerSecondHelper } from '../utils/numberText';
import { ELEMENT_IDS } from '../utils/firstProblem';
import { SETPOINT_HEADING_ID } from '../utils/introCard';
import { targetRateLineOf, type MachinesMax } from '../utils/targetRateLimit';
import { COUNTS_CHOICES, COUNTS_TEXT, type TargetCounts } from '../utils/targetCounts';
import { FLUID_SETPOINT_CAPTION, MODELED_FLUID_SETPOINT_CAPTION } from '../utils/pasteTarget';

interface SetpointFormProps {
    recipe: string;
    itemsPerSecond: SetpointRate;
    /** Number of duplicate setups being modeled; may be fractional, such as 5.5, for a partial block */
    copies: number;
    /** What the rate counts: the item made and taken out, or the item brought in and destroyed */
    counts: TargetCounts;
    /** The most the machines making (or destroying) the recipe's item can make, for the problem line under Items per Second; null while unknown */
    machinesMax: MachinesMax | null;
    recipeNames: string[];
    /** The items the build's machines take in, which a target that counts an item destroyed is chosen from */
    destroyedItemNames?: string[];
    /** What a setpoint counts for a recipe and what it offers to choose from (the engine's rule); null for a name that is no recipe the lookups know */
    recipeOutputOf?: (recipe: string) => SetpointOutput | null;
    /** Additional countable outputs supplied by the configured machines, with their item qualities. */
    eligibleOutputs?: readonly string[];
    /** The recipes of the build's machines, in order: a saved setpoint opens with the recipe of the first that makes its item */
    machineRecipes?: readonly string[];
    modeledFluid?: boolean;
    /** Called with the item the setpoint counts: the output of the chosen recipe, or the output chosen of its several */
    onRecipeChange: (recipe: string) => void;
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
    recipe,
    itemsPerSecond,
    copies,
    counts,
    machinesMax,
    recipeNames,
    destroyedItemNames = [],
    recipeOutputOf = () => null,
    eligibleOutputs = [],
    machineRecipes = [],
    modeledFluid = false,
    onRecipeChange,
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
    const { itemLabel, names } = useGameNames();
    const refusalText = (reason: SetpointReason) => nameQualifiedItemsInText(names, setpointRefusalWords(reason));
    // What the user picked, kept while the item it was picked at is still the setpoint's: a recipe that saved no item (refused)
    // and an output that was refused leave the item as it was
    const [pick, setPick] = useState<{ recipe: string; choice: string | null; item: string; reason: SetpointReason | null } | null>(null);
    const made = counts === 'made';
    const live = made && pick !== null && pick.item === recipe ? pick : null;
    const ofMachines = made && live === null ? machineRecipes.find(name => {
        const output = recipeOutputOf(name);
        return output?.kind === 'output' && (output.item === recipe || output.fluid_choice === recipe
            || (eligibleOutputs.includes(recipe) && output.choices.includes(recipe)));
    }) : undefined;
    const shownRecipe = live?.recipe ?? ofMachines ?? recipe;
    const output = live !== null || ofMachines !== undefined ? recipeOutputOf(shownRecipe) : null;
    const fluid = fluidSetpointProductOf(output) === recipe;
    const choices = output?.kind === 'output' && output.choices.length > 1 ? output.choices : null;
    const chooseRecipe = (name: string | null) => {
        const picked = name ?? '';
        const found = picked === '' || !made ? null : recipeOutputOf(picked);
        if (found === null) { setPick(null); onRecipeChange(picked); return; }
        if (found.kind === 'none') { setPick({ recipe: picked, choice: null, item: recipe, reason: { code: 'no-countable-output', recipe: picked } }); return; }
        setPick({ recipe: picked, choice: found.item, item: found.item, reason: null });
        onRecipeChange(found.item);
    };
    const chooseOutput = (item: string) => {
        const reason = eligibleOutputs.includes(item) && choices?.includes(item)
            ? null : refusalOfPickIn(item, [shownRecipe], recipeOutputOf);
        setPick({ recipe: shownRecipe, choice: item, item: reason === null ? item : recipe, reason });
        if (reason === null) onRecipeChange(item);
    };
    // a setpoint that holds a refused item (a saved build, a file, a paste) shows the words as a pick would
    const held: SetpointReason | null = made && live === null && ofMachines === undefined
        ? refusalOfPickIn(recipe, machineRecipes, recipeOutputOf)
            ?? (recipeOutputOf(recipe)?.kind === 'none' ? { code: 'no-countable-output', recipe } : null)
        : null;
    const recipeReason = held ?? (live?.reason?.code === 'no-countable-output' ? live.reason : null);
    // The worker supplies the spacing assessment as prose. Only the crowded case rules out every spacing.
    const spacingWarning = copyOffsetNote?.includes('no spacing of the copies fits')
        ? 'No spacing fits — hands wait for room'
        : copyOffsetNote?.includes('wait for room') ? 'Hands wait for room at this spacing' : null;
    const outputReason = live?.reason?.code === 'not-counted-yet' ? live.reason : null;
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
                <ItemSelector
                    // an item destroyed is no recipe's product (scrap is mined): it is chosen from what the machines take in
                    kind={counts === 'destroyed' ? 'item' : 'recipe'}
                    inputId={ELEMENT_IDS.targetRecipe}
                    sx={{ minWidth: 0, gridColumn: '1 / -1', '@container setpoint (min-width: 780px)': { gridColumn: 'auto' } }}
                    minWidth={0}
                    dropdownMinWidth={300}
                    size="small"
                    options={counts === 'destroyed' ? destroyedItemNames : recipeNames}
                    value={shownRecipe || null}
                    onChange={chooseRecipe}
                    errorText={recipeReason ? refusalText(recipeReason) : undefined}
                    label="Recipe"
                    placeholder="Search recipes..."
                    required
                    // the label says "Recipe" in every row: say whose it is
                    inputAriaLabel={TARGET_RECIPE_NAME}
                    freeSolo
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
                {choices && (
                    <TextField select size="small" label="Output" value={live?.choice ?? recipe} onChange={event => chooseOutput(event.target.value)}
                        error={outputReason !== null} helperText={outputReason ? refusalText(outputReason) : undefined}
                        sx={{ minWidth: 0, gridColumn: '1 / -1' }}>
                        {choices.map(item => <MenuItem key={item} value={item}>{itemLabel(item)}</MenuItem>)}
                    </TextField>
                )}
                {fluid && <Typography variant="body2" color="text.secondary" sx={{ gridColumn: '1 / -1' }}>
                    {itemLabel(recipe)}
                </Typography>}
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
