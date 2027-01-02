import { unknownRecipeText } from 'clock-generator/light';
import WarningAmber from '@mui/icons-material/WarningAmber';
import { Box, Tooltip, Typography } from '@mui/material';
import type { SxProps, Theme } from '@mui/material/styles';
import { useCallback, useMemo, type ComponentProps } from 'react';
import { ItemPickerField } from '@/controls/ItemPickerField';
import { MachineIcon } from '@/components/MachineIcon';
import { useCraftingMachines, useMachineRecipeOptions } from '@/hooks/useCraftingMachines';
import { useGameNames } from '@/hooks/useGameNames';
import { SELECT_NAMES } from '@/utils/a11yLabels';
import type { MachineFormData } from '@/utils/configForm/formData';
import {
    craftingMachineOf, fuelsOf, isUnknownRecipe, machineChoicePatch, machineSpeedText, prototypeSourceText,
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
 * The row's recipe among those its machine makes: a new recipe may also choose the machine for it.
 * A recipe that the game data does not have is marked.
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
 * What a burner machine burns, among its burner's fuels, in any quality. Without one, the engine burns the first of them
 * that the build brings to the machine.
 */
export function MachineFuelField({ machine, onPatch, input_aria_label, sx }: {
    machine: MachineFormData; onPatch: Patch; input_aria_label: string; sx?: ComponentProps<typeof ItemPickerField>['sx'];
}) {
    const data = useCraftingMachines();
    return <ItemPickerField label={SELECT_NAMES.machineFuel} input_aria_label={input_aria_label} value={machine.fuel ?? null} options={fuelsOf(machine, data)}
        placeholder="Automatic" onChange={fuel => onPatch({ fuel: fuel ?? undefined })} sx={sx} />;
}
