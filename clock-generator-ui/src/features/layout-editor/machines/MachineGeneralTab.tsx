import { useMemo } from 'react';
import { Box, Button, Typography } from '@mui/material';
import { MachineFuelField, MachinePrototypeField, MachineRecipeField, RecipeNotMadeNote } from '@/components/fields/MachineFields';
import { CraftingSpeedField, ProductivityField } from '@/controls/CraftingNumberFields';
import { FactorioIcon, ItemIcon } from '@/controls/FactorioIcon';
import { GameName } from '@/controls/GameName';
import { ItemPickerField } from '@/controls/ItemPickerField';
import { NumberField } from '@/controls/NumberField';
import { QualityField } from '@/controls/QualityBadge';
import { hasAutomaticFuel, useConfigurationState, useMachineRowFuels } from '@/features/configuration';
import { useCraftingMachines } from '@/hooks/useCraftingMachines';
import { useGameNames } from '@/hooks/useGameNames';
import { FOUND_IN_BLUEPRINT } from '@/utils/blueprintPaste';
import type { MachineFormData } from '@/utils/configForm/formData';
import { machineRecipeElementId } from '@/utils/firstProblem';
import { craftingMachineOf } from '@/utils/machinePrototype';
import { formatNumberText } from '@/utils/numberText';
import { useEditor } from '../editorPart';
import type { EntityOf } from '../model/entities';
import { shownMachineOf } from '../model/entityShown';
import { overridesOf } from '../model/overrides';
import { calculatedValueOf, calculatedValueOr } from '../model/resolved';
import { circuitRecipeEdit, recipeEdit, stateEdit } from '../model/statements';
import { OverrideField, UsedForTheClock } from '../OverrideField';
import { SetpointWarningSlot } from './SetpointWarningSlot';

type Quality = MachineFormData['quality'];

/** General settings of a machine: recipe, machine prototype, quality, fuel, and clock overrides. */
export function MachineGeneralTab({ entity }: { entity: EntityOf<'machine'> }) {
    const { edit, facts, entities } = useEditor();
    const { engine_config, recipe_names, getRecipeInfo } = useConfigurationState();
    const crafting_machines = useCraftingMachines();
    const { recipeLabel } = useGameNames();
    const shown = useMemo(() => shownMachineOf(entity, facts, crafting_machines), [entity, facts, crafting_machines]);
    const {
        row,
        is_furnace,
        is_burner,
        recipe,
        speed_field,
        productivity_field: prod_field,
        energy_field,
    } = shown;

    const { prototype, quality, stated } = entity;
    const circuit_options = facts.circuit_recipes.get(entity.entity_number);
    const circuit_blueprint_recipe = facts.circuit_blueprint_recipes?.get(entity.entity_number);
    const is_circuit_recipe = circuit_options !== undefined || facts.blockers.missing_circuit_recipes.includes(entity.entity_number);
    const stated_fuel = stated.fuel;
    const needs_auto_fuel = is_burner && stated_fuel === undefined && row !== null && hasAutomaticFuel(row, crafting_machines);
    const auto_fuels = useMachineRowFuels(engine_config, needs_auto_fuel)?.fuels;
    const inferred_fuel = row === null ? undefined : auto_fuels?.[row.id];

    const machine_for_fields = useMemo((): MachineFormData => ({
        id: entity.id ?? 0,
        _uuid: entity.key,
        prototype,
        quality: quality as Quality,
        recipe,
        productivity: row?.productivity ?? 0,
        crafting_speed: row?.crafting_speed ?? 1,
        ...(stated_fuel !== undefined && { fuel: stated_fuel }),
    }), [entity.id, entity.key, prototype, quality, recipe, row?.productivity, row?.crafting_speed, stated_fuel]);

    const chooseRecipe = (next: MachineFormData['recipe']) => {
        if (is_circuit_recipe) {
            if (next !== null && circuit_blueprint_recipe !== undefined && entities.filter(entry => entry.kind === 'machine').length === 1) {
                const output = getRecipeInfo(next)?.output;
                edit(circuitRecipeEdit(entity.entity_number, next, output?.kind === 'output' ? output.item : null));
                return;
            }
            edit(stateEdit([entity.entity_number], { recipe: next ?? undefined }));
            return;
        }
        const output = next === null ? undefined : getRecipeInfo(next)?.output;
        edit(recipeEdit(entity.entity_number, next, output?.kind === 'output' ? output.item : null));
    };

    const choosePrototype = (next: string) => {
        const is_assembler = craftingMachineOf(crafting_machines, prototype)?.type === 'assembling-machine';
        const clear_recipe = is_assembler && craftingMachineOf(crafting_machines, next)?.type === 'furnace' && stated.recipe !== undefined;
        edit(stateEdit([entity.entity_number], { prototype: next, ...(clear_recipe && { recipe: undefined }) }));
    };

    const show_clock_values = row !== null || overridesOf(entity, crafting_machines).length > 0;
    const calculated_energy = calculatedValueOr(energy_field, 0);

    return <Box sx={{ display: 'grid', gap: 1.5 }}>
        <SetpointWarningSlot entity={entity} />

        {facts.read_state === 'reading' && <Typography role="status" variant="caption" color="textSecondary">Updating…</Typography>}

        {is_furnace ? <Box sx={{ display: 'grid', gap: 0.75 }}>
            {recipe !== null && <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, fontSize: 14, fontWeight: 600 }}>
                <FactorioIcon name={recipe.name} recipe size={24} alt="" />
                <span>{recipeLabel(recipe)}</span>
            </Box>}
            <Typography variant="body2" color="textSecondary">
                A furnace makes what its inserters bring. Give one of them a filter, or take from a chest or a belt whose items are known.
            </Typography>
        </Box> : is_circuit_recipe ? <Box sx={{ display: 'grid', gap: 0.5 }}>
            <ItemPickerField kind="recipe" label="Recipe" input_aria_label="Recipe"
                input_id={entity.id === null ? undefined : machineRecipeElementId(entity.id)}
                options={circuit_options && circuit_options.length > 0 ? [...circuit_options] : recipe_names}
                priority={circuit_blueprint_recipe !== undefined ? { label: FOUND_IN_BLUEPRINT, items: [circuit_blueprint_recipe] } : undefined}
                value={recipe} allow_custom onChange={chooseRecipe} />
            <Typography variant="caption" color="textSecondary">A circuit sets this machine&apos;s recipe.</Typography>
        </Box> : <MachineRecipeField machine={machine_for_fields} recipe_names={recipe_names}
            input_id={entity.id === null ? undefined : machineRecipeElementId(entity.id)} input_aria_label="Recipe"
            onPatch={patch => { if (patch.recipe !== undefined) chooseRecipe(patch.recipe); }} />}

        {!is_furnace && <RecipeNotMadeNote machine={{ prototype, recipe }} />}

        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 1.5, alignItems: 'start' }}>
            <MachinePrototypeField machine={machine_for_fields} input_aria_label="Machine" show_source_tooltip={false}
                onPatch={patch => { if (patch.prototype !== undefined) choosePrototype(patch.prototype); }} />
            <QualityField label="Machine quality" value={quality as Quality} input_aria_label="Machine quality"
                onChange={next => edit(stateEdit([entity.entity_number], { quality: next }))} />
        </Box>

        {is_burner ? <Box sx={{ display: 'grid', gap: 0.5 }}>
            <MachineFuelField machine={machine_for_fields} input_aria_label="Fuel"
                onPatch={patch => { if ('fuel' in patch) edit(stateEdit([entity.entity_number], { fuel: patch.fuel })); }} />
            {stated_fuel === undefined && inferred_fuel !== undefined && <Typography variant="caption" color="textSecondary">
                Automatic: <GameName id={inferred_fuel} with_quality_pip />
            </Typography>}
        </Box> : <>
            {stated_fuel !== undefined && <Box data-stated-electric-fuel="" sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, p: 1, border: '1px solid var(--studio-frame)', borderRadius: 1 }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0 }}>
                    <ItemIcon item={stated_fuel} size={22} alt="" />
                    <Box sx={{ minWidth: 0 }}>
                        <Typography variant="body2" sx={{ fontWeight: 600 }}>Fuel: <GameName id={stated_fuel} with_quality_pip /></Typography>
                        <Typography variant="caption" color="textSecondary">Not used by this machine.</Typography>
                    </Box>
                </Box>
                <Button size="small" color="inherit" variant="outlined" sx={{ textTransform: 'none', flexShrink: 0 }}
                    onClick={() => edit(stateEdit([entity.entity_number], { fuel: undefined }))}>
                    Remove
                </Button>
            </Box>}
            {stated.energy_consumption_bonus !== undefined && <Box data-stated-electric-energy="" sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, p: 1, border: '1px solid var(--studio-frame)', borderRadius: 1 }}>
                <Box sx={{ minWidth: 0 }}>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>Energy consumption: {formatNumberText(stated.energy_consumption_bonus)}%</Typography>
                    <Typography variant="caption" color="textSecondary">Not used by this machine.</Typography>
                </Box>
                <Button size="small" color="inherit" variant="outlined" sx={{ textTransform: 'none', flexShrink: 0 }}
                    onClick={() => edit(stateEdit([entity.entity_number], { energy_consumption_bonus: undefined }))}>
                    Remove
                </Button>
            </Box>}
        </>}

        {show_clock_values && <UsedForTheClock>
            <OverrideField entity={entity} name="productivity" calculated={calculatedValueOf(prod_field)}
                textOf={value => `${formatNumberText(value)}%`} accepts={value => value >= 0}>
                {input => <ProductivityField {...input} />}
            </OverrideField>
            <OverrideField entity={entity} name="crafting_speed" calculated={calculatedValueOf(speed_field)}
                textOf={value => `${formatNumberText(value)}×`} accepts={value => value > 0}>
                {input => <CraftingSpeedField label="Crafting speed" imported {...input} />}
            </OverrideField>
            {is_burner && <OverrideField entity={entity} name="energy_consumption_bonus" calculated={calculated_energy}
                textOf={value => `${formatNumberText(value)}%`} accepts={value => value >= -80}>
                {input => <NumberField label="Energy consumption (%)" min={-80} step={1} size="small" {...input} />}
            </OverrideField>}
        </UsedForTheClock>}
    </Box>;
}
