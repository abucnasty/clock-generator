import { entityLabel, unknownRecipeText } from 'clock-generator/light';
import WarningAmber from '@mui/icons-material/WarningAmber';
import { Box, ButtonBase, Tooltip, Typography } from '@mui/material';
import type { SxProps, Theme } from '@mui/material/styles';
import { useCallback, useMemo, useState, type ComponentProps, type ReactNode } from 'react';
import { CraftingSpeedField, ProductivityField } from '@/controls/CraftingNumberFields';
import { NumberField } from '@/controls/NumberField';
import { QualityField } from '@/controls/QualityBadge';
import { FilterItemPicker } from '@/controls/FilterItemPicker';
import { HelpButton } from '@/controls/HelpButton';
import { ItemPickerField } from '@/controls/ItemPickerField';
import { MachineIcon } from '@/components/MachineIcon';
import { useCraftingMachines, useMachineRecipeOptions } from '@/hooks/useCraftingMachines';
import { useGameNames } from '@/hooks/useGameNames';
import { SELECT_NAMES } from '@/utils/a11yLabels';
import type { MachineFormData } from '@/utils/configForm/formData';
import {
    burnsFuel, craftingMachineOf, craftingSpeedHint, fuelsOf, isUnknownRecipe, MACHINE_QUALITY_HELP, machineChoicePatch, machineSpeedText, prototypeSourceText,
    recipeNotMadeText, recipePatch,
} from '@/utils/machinePrototype';

/** Sets several fields at once (the machine and its source); undefined removes a field */
type Patch = (patch: Partial<MachineFormData>) => void;

/**
 * The Machine picker's choices for a row: the crafting machines of the game data (a machine the data does not hold, a
 * mod's, stays one, so the row keeps showing it), and the line the picker puts under each, its crafting speed at the
 * row's quality
 */
function useMachineChoices(machine: Pick<MachineFormData, 'prototype' | 'quality'>) {
    const data = useCraftingMachines();
    const names = useMemo(() => [...data.machines.map(it => it.name), ...(machine.prototype && !craftingMachineOf(data, machine.prototype) ? [machine.prototype] : [])],
        [data, machine.prototype]);
    const detailOf = useCallback((name: string) => {
        const info = craftingMachineOf(data, name);
        return info && machineSpeedText(info, machine.quality);
    }, [data, machine.quality]);
    return { names, detailOf, data };
}

/**
 * The machine a row is: a crafting machine of the game data, set by Sidecar, picked for the row's recipe or chosen here
 * in the picker the recipe has (groups, search, an icon grid); the engine works out how it is simulated from it. A row
 * without one (an older build's) shows no machine until one is chosen.
 */
export function MachinePrototypeField({ machine, onPatch, input_aria_label, show_source_tooltip = true, sx }: {
    machine: MachineFormData; onPatch: Patch; input_aria_label: string; show_source_tooltip?: boolean; sx?: SxProps<Theme>;
}) {
    const { itemLabel } = useGameNames();
    const { names, detailOf, data } = useMachineChoices(machine);
    const field = <Box sx={[{ display: 'flex', minWidth: 0 }, ...(Array.isArray(sx) ? sx : [sx])]}>
        <ItemPickerField kind="machine" label="Machine" input_aria_label={input_aria_label} value={machine.prototype ?? null} options={names} detailOf={detailOf}
            icon={machine.prototype ? <MachineIcon machine={machine} size={20} /> : undefined}
            onChange={value => { if (value) onPatch(machineChoicePatch(value, machine, data)); }} />
    </Box>;
    if (!show_source_tooltip) return field;
    return <Tooltip title={machine.prototype ? `${itemLabel(machine.prototype)}, ${prototypeSourceText(machine._prototype_source)}` : ''} describeChild placement="top">
        {field}
    </Tooltip>;
}

/**
 * A row's machine icon as the button that opens the Machine picker, the one the Machine field has: picking a machine
 * there and here is the same
 */
export function MachineIconPicker({ machine, onPatch, button_name, row_name, children }: {
    machine: MachineFormData; onPatch: Patch; button_name: string; row_name: string; children: ReactNode;
}) {
    const { names, detailOf, data } = useMachineChoices(machine);
    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    const close = () => setAnchor(null);
    return <>
        <ButtonBase aria-label={button_name} aria-haspopup="dialog" aria-expanded={anchor !== null} onClick={event => setAnchor(event.currentTarget)}
            sx={{ pointerEvents: 'auto', display: 'inline-flex', borderRadius: 0.5 }}>
            {children}
        </ButtonBase>
        {anchor && <FilterItemPicker anchor={anchor} label={`Choose a machine for ${row_name}`} kind="machine" initial_item={machine.prototype ? { name: machine.prototype, quality: 'normal' } : null}
            item_names={names} detailOf={detailOf} onClose={close} onApply={({ name }) => { onPatch(machineChoicePatch(name, machine, data)); close(); }} />}
    </>;
}

/**
 * The row's recipe among those its machine makes. The List row and the dialog pick it alike: a new recipe may also
 * choose the machine for it. A recipe that the game data does not have is marked.
 */
export function MachineRecipeField({ machine, recipe_names, onPatch, input_aria_label, input_id, sx }: {
    machine: MachineFormData; recipe_names: string[]; onPatch: Patch; input_aria_label: string; input_id?: string; sx?: ComponentProps<typeof ItemPickerField>['sx'];
}) {
    const crafting_machines = useCraftingMachines();
    const recipes = useMachineRecipeOptions(machine.prototype, recipe_names);
    return <ItemPickerField kind="recipe" input_id={input_id} sx={sx} options={recipes.options} search_only_ids={recipes.search_only} value={machine.recipe}
        onChange={value => onPatch(recipePatch(machine, value, crafting_machines))} label="Recipe" input_aria_label={input_aria_label} allow_custom
        error_text={machine.recipe && isUnknownRecipe(machine.recipe, crafting_machines) ? unknownRecipeText(machine.recipe) : undefined} />;
}

/** The hint under the Crafting Speed field: the machine's speed at its quality, and that modules and beacons change it */
function CraftingSpeedHint({ machine, sx }: { machine: Pick<MachineFormData, 'prototype' | 'quality'>; sx?: SxProps<Theme> }) {
    const data = useCraftingMachines();
    const { itemLabel } = useGameNames();
    return <Typography variant="caption" color="textSecondary" sx={sx}>{craftingSpeedHint(machine, data, itemLabel)}</Typography>;
}

/** What a row says when its machine cannot make its recipe; nothing when it can */
export function RecipeNotMadeNote({ machine, sx }: { machine: Pick<MachineFormData, 'prototype' | 'recipe'>; sx?: SxProps<Theme> }) {
    const data = useCraftingMachines();
    const { itemLabel, recipeLabel } = useGameNames();
    const text = recipeNotMadeText(machine, data, itemLabel, recipeLabel);
    if (text === undefined) return null;
    return <Box sx={[{ display: 'flex', alignItems: 'flex-start', gap: 0.5, color: 'warning.main' }, ...(Array.isArray(sx) ? sx : [sx])]}>
        <WarningAmber fontSize="small" sx={{ flexShrink: 0 }} />
        <Typography variant="caption" sx={{ overflowWrap: 'anywhere', pt: 0.25 }}>{text}</Typography>
    </Box>;
}

/**
 * The machine's quality: the game's pip on its icon. Its help says it does not change the numbers typed beside it. A
 * machine without one (an older build's) is Normal, as every entity in the game is unless built otherwise.
 */
function MachineQualityField({ machine, onPatch, input_aria_label, sx }: {
    machine: MachineFormData; onPatch: Patch; input_aria_label: string; sx?: SxProps<Theme>;
}) {
    return <Box sx={[{ display: 'flex', alignItems: 'center', gap: 0.5 }, ...(Array.isArray(sx) ? sx : [sx])]}>
        <QualityField value={machine.quality} input_aria_label={input_aria_label} onChange={quality => onPatch({ quality })} sx={{ flex: 1, minWidth: 0 }} />
        <HelpButton label="About machine quality"><Typography variant="body2">{MACHINE_QUALITY_HELP}</Typography></HelpButton>
    </Box>;
}

/**
 * What a burner machine burns, among its burner's fuels, in any quality. Without one, the engine burns the first of them
 * that the build brings to the machine.
 */
export function MachineFuelField({ machine, onPatch, input_aria_label, sx }: {
    machine: MachineFormData; onPatch: Patch; input_aria_label: string; sx?: ComponentProps<typeof ItemPickerField>['sx'];
}) {
    const data = useCraftingMachines();
    const options = fuelsOf(machine, data);
    const listed = machine.fuel !== undefined && !options.includes(machine.fuel.name) ? [...options, machine.fuel.name] : options;
    return <ItemPickerField label={SELECT_NAMES.machineFuel} input_aria_label={input_aria_label} value={machine.fuel ?? null} options={listed}
        placeholder="Automatic" onChange={fuel => onPatch({ fuel: fuel ?? undefined })} sx={sx} />;
}

/** A machine's settings: in a List row (names that say whose) and in the dialog (one wrapping line) */
export function MachineSettingsFields({ machine, onChange, onPatch, dialog = false }: {
    machine: MachineFormData; onChange: (field: 'crafting_speed' | 'productivity' | 'energy_consumption_bonus', value: number) => void;
    onPatch: Patch; dialog?: boolean;
}) {
    const data = useCraftingMachines();
    // a burner's energy consumption and fuel count; the dialog leaves both to the List row
    const burner = !dialog && burnsFuel(machine, data);
    const field_sx = dialog ? { flex: 1 } : { minWidth: 0, width: '100%' };
    const ownerName = (name: string) => dialog ? name : `${name}, ${entityLabel('machine', machine.id)}`;
    return <Box sx={dialog ? { display: 'flex', flexWrap: 'wrap', gap: 2 } : {
        display: 'grid', gap: 1, gridTemplateColumns: `repeat(${burner ? 4 : 2}, minmax(0, 1fr))`,
        '@container machine-row (max-width: 520px)': { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
        '@container machine-row (max-width: 360px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
    }}>
        <Box sx={{ gridColumn: '1 / -1', display: 'flex', flexWrap: 'wrap', gap: dialog ? 2 : 1, minWidth: 0, width: dialog ? '100%' : undefined }}>
            <MachinePrototypeField machine={machine} onPatch={onPatch} input_aria_label={ownerName(SELECT_NAMES.machinePrototype)}
                sx={{ flex: '2 1 220px', minWidth: 0 }} />
            <MachineQualityField machine={machine} onPatch={onPatch} input_aria_label={ownerName(SELECT_NAMES.machineQuality)}
                sx={{ flex: '1 1 150px', minWidth: 0 }} />
        </Box>
        <ProductivityField value={machine.productivity} onValueChange={value => onChange('productivity', value ?? 0)}
            defaultValue={0} sx={field_sx} />
        <CraftingSpeedField value={machine.crafting_speed} onValueChange={value => onChange('crafting_speed', value ?? 1)}
            defaultValue={1} sx={field_sx} />
        {burner && <NumberField label="Energy Consumption (%)" value={machine.energy_consumption_bonus ?? 0}
            onValueChange={value => onChange('energy_consumption_bonus', value ?? 0)} min={-80} step={1} defaultValue={0} sx={field_sx} size="small" />}
        {burner && <MachineFuelField machine={machine} onPatch={onPatch} input_aria_label={ownerName(SELECT_NAMES.machineFuel)} sx={field_sx} />}
        <CraftingSpeedHint machine={machine} sx={{ gridColumn: '1 / -1', width: dialog ? '100%' : undefined, minWidth: 0 }} />
    </Box>;
}
