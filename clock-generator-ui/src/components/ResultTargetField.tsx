import { Box, Typography, type SxProps, type Theme } from '@mui/material';
import { useMemo } from 'react';
import { useGameNames } from '../hooks/useGameNames';
import type { RecipeInfo } from '../hooks/useSimulationWorker';
import type { MachineFormData } from '../utils/configForm/formData';
import { focusIdOf } from '../utils/firstProblem';
import { RESULT_TARGET_TEXT, resultTargetName, resultTargetOptions, type ResultTargetBuild } from '../utils/resultTarget';
import { HelpButton } from './HelpButton';
import { EntitySelector } from './EntitySelector';

/**
 * The physical receiver at a recycler's output, or no receiver. Empty, and marked, when its container was deleted.
 */
export function ResultTargetField({ machine, machineLabel, build, getRecipeInfo, onChange, sx }: {
    machine: Pick<MachineFormData, 'id' | 'result_target'>;
    /** "Machine 1", which the field's accessible name ends in */
    machineLabel: string;
    build: ResultTargetBuild;
    getRecipeInfo?: (name: string) => RecipeInfo | null;
    onChange: (resultTarget: MachineFormData['result_target']) => void;
    sx?: SxProps<Theme>;
}) {
    const { itemLabel, recipeLabel } = useGameNames();
    const options = useMemo(() => resultTargetOptions(build, { item: itemLabel, recipe: recipeLabel }, getRecipeInfo)
        .filter(option => option.type !== 'machine' || option.id !== machine.id),
        [build, itemLabel, recipeLabel, getRecipeInfo, machine.id]);
    const named = machine.result_target;
    const chosen = named === undefined ? undefined : options.find(option => option.type === named.type && option.id === named.id);
    return <Box sx={[{ display: 'flex', alignItems: 'center', gap: 0.5 }, ...(Array.isArray(sx) ? sx : [sx])]}>
        <EntitySelector id={focusIdOf({ kind: 'machine-result-target', machineId: machine.id })}
            label={RESULT_TARGET_TEXT.label} ariaLabel={resultTargetName(machineLabel)}
            options={options} value={chosen} error={named !== undefined && !chosen}
            namedChoice={{ label: RESULT_TARGET_TEXT.none, selected: named === undefined, onSelect: () => onChange(undefined) }}
            sx={{ flex: 1, minWidth: 0 }}
            onChange={option => onChange({ type: option.type, id: option.id })} />
        <HelpButton label={RESULT_TARGET_TEXT.helpLabel}>
            <Typography variant="body2">{RESULT_TARGET_TEXT.help}</Typography>
        </HelpButton>
    </Box>;
}
