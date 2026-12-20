import { ItemSet, prototypeTraitsOf, type ItemRef } from 'clock-generator/light';
import {
    Box,
    Button,
    ToggleButton,
    ToggleButtonGroup,
    Tooltip,
    Typography,
} from '@mui/material';
import { formatNumberText } from '@/utils/numberText';
import { EntityBadge } from '@/components/EntityBadge';
import { EntitySettings } from '../../list/EntitySettings';
import { memo, useMemo, useState } from 'react';
import type { Config, MachineTargetRate, OutputTransferGenerationIssue, OutputTransferSummary } from 'clock-generator/browser';
import type { BeltFormData, ChestFormData, DrillFormData, InserterFormData, MachineFormData } from '@/utils/configForm/formData';
import type { RecipeLookup } from '@/worker/types';
import { useMachineFacts } from '@/hooks/useMachineFacts';
import { machineOutputRoutes, useMachineRowFuels, useMachineTargetRates } from './machineDetails';
import { useEntityRows } from '@/hooks/useEntityRows';
import { MachineIcon } from '@/components/MachineIcon';
import { CraftingSpeedField, CraftingSpeedHint, MachineIconPicker, MachinePrototypeField, MachineQualityField, ProductivityField, RecipeNotMadeNote } from '@/components/MachineFields';
import { NumberField } from '@/controls/NumberField';
import { useCraftingMachines, useMachineRecipeOptions } from '@/hooks/useCraftingMachines';
import { burnsNutrients, craftingMachineOf, machineIconText, placesResults, recipePatch } from '@/utils/machinePrototype';
import type { ResultTargetBuild } from '@/utils/resultTarget';
import { ResultTargetField } from '@/components/ResultTargetField';
import { HelpCommand } from '@/components/HelpButton';
import { PanelSection } from '@/components/Panel';
import { ItemPickerField } from '@/components/ItemPickerField';
import { MachineFactsAccordion } from './MachineFactsAccordion';
import { MachineProductionSummary } from './MachineProductionSummary';
import { OutputTransferPanel } from '@/components/OutputTransferPanel';
import { InputRoutesPanel } from '@/components/InputRoutesPanel';
import { SortableList } from '@/components/SortableList';
import { AddButton } from '../../list/AddRow';
import { EntityRow, EntityRowActions, EntityRowTop } from '../../list/EntityRow';
import { GameName } from '@/components/GameName';
import { useGameNames } from '@/hooks/useGameNames';
import { nameWithId } from '@/utils/gameNames';
import { entityLabel, settingsSlotId } from '@/utils/entityLabel';
import { ELEMENT_IDS, machineRecipeElementId } from '@/utils/firstProblem';
import { BUTTON_NAMES, SELECT_NAMES, changeMachineName, recipeName } from '@/utils/a11yLabels';

interface MachinesFormProps {
    engine_config: Config;
    machines: MachineFormData[];
    /** The build's other entities: a machine that places its results itself puts them into one of its containers */
    belts: BeltFormData[];
    chests: ChestFormData[];
    inserters: InserterFormData[];
    drills: readonly DrillFormData[];
    getRecipeInfo?: RecipeLookup;
    recipe_names: string[];
    onAdd: () => void;
    onUpdate: <Field extends keyof MachineFormData>(index: number, field: Field, value: MachineFormData[Field]) => void;
    onPatch: (index: number, patch: Partial<MachineFormData>) => void;
    onRemove: (index: number) => void;
    onReorder: (fromIndex: number, toIndex: number) => void;
    onDuplicate: (index: number) => void;
    output_transfers?: readonly OutputTransferSummary[] | null;
    output_generation_issues?: OutputTransferGenerationIssue[];
    output_transfers_loading?: boolean;
    onFixOutput?: (machineId: number, item: ItemRef) => void;
    onEditInserter?: (id: number) => void;
}

const CRAFTING_SPEED_COMMAND = '/c game.print(game.player.selected.crafting_speed)';

function MachinesFormComponent({
    engine_config,
    machines,
    belts,
    chests,
    inserters,
    drills,
    getRecipeInfo,
    recipe_names,
    onAdd,
    onUpdate,
    onPatch,
    onRemove,
    onReorder,
    onDuplicate,
    output_transfers = null,
    output_generation_issues = [],
    output_transfers_loading = false,
    onFixOutput,
    onEditInserter,
}: MachinesFormProps) {
    const crafting_machines = useCraftingMachines();
    const needs_fuel = useMemo(() => new Set(machines.filter(machine => {
        if (!machine.recipe || machine.fuel !== undefined || machine.prototype === undefined) return false;
        const prototype = craftingMachineOf(crafting_machines, machine.prototype);
        return prototype === undefined || prototypeTraitsOf(prototype).fuel_modelled;
    }).map(machine => machine.id)), [machines, crafting_machines]);
    const row_fuels = useMachineRowFuels(engine_config, needs_fuel.size > 0);
    const [rate_view, setRateView] = useState<'max' | 'target'>('max');
    const target_rates = useMachineTargetRates(engine_config, rate_view === 'target');
    const build = useMemo(() => ({ machines, belts, chests, inserters, drills }), [machines, belts, chests, inserters, drills]);
    const common = machines.length === 0 ? [] : [
        machines.every(row => row.productivity === machines[0].productivity) ? `productivity ${machines[0].productivity}%` : null,
        machines.every(row => row.crafting_speed === machines[0].crafting_speed) ? `speed ${machines[0].crafting_speed}×` : null,
        machines.every(row => burnsNutrients(row, crafting_machines) && (row.energy_consumption_bonus ?? 0) === (machines[0].energy_consumption_bonus ?? 0)) ? `energy consumption ${machines[0].energy_consumption_bonus ?? 0}%` : null,
    ].filter(Boolean);
    // the row's delete button goes with it: the keyboard moves on to a neighbour's
    const { cardRef, add: addRow, duplicate, remove } = useEntityRows(machines, { labelOf: machine => entityLabel('machine', machine.id), onRemove, onDuplicate });

    return (
        <PanelSection
            ref={cardRef}
            level={3}
            title={`Machines (${machines.length})`}
            help={{
                label: BUTTON_NAMES.aboutMachines,
                content: (
                    <>
                        <Typography variant="body2" sx={{ mb: 1 }}>
                            Rates are per machine, per copy. Max shows the machine's capacity; At target shows its share
                            of the requested output. Open Entity details to edit a machine's speed and productivity or inspect its routes.
                        </Typography>
                        {common.length > 0 && <Typography variant="body2" sx={{ mb: 1 }}>
                            All {machines.length} machines: {common.join(' · ')}. Each machine's values remain editable.
                        </Typography>}
                        <Typography variant="body2" sx={{ mb: 1 }}>
                            To read a machine's crafting speed in Factorio, hover over it and run this command. A /c command turns off
                            achievements for that save.
                        </Typography>
                        <HelpCommand command={CRAFTING_SPEED_COMMAND} />
                    </>
                ),
            }}
            actions={(
                <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
                <Typography variant="caption" color="text.secondary">Per machine · per copy</Typography>
                <ToggleButtonGroup value={rate_view} exclusive size="small" color="standard" aria-label="Machine rate view"
                    onChange={(_, value: 'max' | 'target' | null) => { if (value) setRateView(value); }}>
                    <ToggleButton value="max" sx={{ px: 1, py: 0.5 }}>Max</ToggleButton>
                    <ToggleButton value="target" sx={{ px: 1, py: 0.5 }}>At target</ToggleButton>
                </ToggleButtonGroup>
                <AddButton id={ELEMENT_IDS.addMachine} label="Add Machine" onClick={() => addRow(onAdd)} />
                </Box>
            )}
        >
            {rate_view === 'target' && target_rates.error && <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                Rates at the setpoint unavailable: {target_rates.error}
            </Typography>}
            <SortableList item_keys={machines.map((m) => m._uuid)} onReorder={onReorder}>
                {machines.map((machine, index) => <MachineRow
                    key={machine._uuid}
                    machine={machine}
                    index={index}
                    count={machines.length}
                    recipe_names={recipe_names}
                    build={build}
                    row_fuels={needs_fuel.has(machine.id) ? row_fuels : undefined}
                    getRecipeInfo={getRecipeInfo}
                    at_target={rate_view === 'target'}
                    target_rate={target_rates.rates?.find(rate => rate.machine_id === machine.id)}
                    target_updating={target_rates.updating}
                    all_generation_issues={output_generation_issues}
                    output_transfers_loading={output_transfers_loading}
                    all_output_transfers={output_transfers}
                    onFixOutput={onFixOutput}
                    onEditInserter={onEditInserter}
                    onUpdate={onUpdate}
                    onPatch={onPatch}
                    onRemove={remove}
                    onDuplicate={duplicate}
                    onReorder={onReorder}
                />)}
            </SortableList>
        </PanelSection>
    );
}

interface MachineRowProps {
    at_target: boolean;
    target_rate?: MachineTargetRate;
    target_updating: boolean;
    all_generation_issues: OutputTransferGenerationIssue[];
    output_transfers_loading: boolean;
    all_output_transfers: readonly OutputTransferSummary[] | null;
    onFixOutput?: (machineId: number, item: ItemRef) => void;
    onEditInserter?: (id: number) => void;
    machine: MachineFormData;
    row_fuels?: ReturnType<typeof useMachineRowFuels>;
    index: number;
    recipe_names: string[];
    build: ResultTargetBuild;
    getRecipeInfo?: RecipeLookup;
    count: number;
    onDuplicate: (index: number) => void;
    onReorder: (fromIndex: number, toIndex: number) => void;
    onUpdate: <Field extends keyof MachineFormData>(index: number, field: Field, value: MachineFormData[Field]) => void;
    onPatch: (index: number, patch: Partial<MachineFormData>) => void;
    onRemove: (index: number) => void;
}

function MachineRow({ machine, index, recipe_names, build, row_fuels, getRecipeInfo, at_target, target_rate, target_updating, all_generation_issues, output_transfers_loading, all_output_transfers, onFixOutput, onEditInserter, count, onUpdate, onPatch, onRemove, onDuplicate, onReorder }: MachineRowProps) {
    const { itemLabel, recipeLabel } = useGameNames();
    const crafting_machines = useCraftingMachines();
    const recipes = useMachineRecipeOptions(machine.prototype, recipe_names);
    const fuel = machine.fuel ?? row_fuels?.fuels[machine.id];
    const { facts, error: facts_error, updating: facts_updating } = useMachineFacts({ ...machine, fuel },
        row_fuels !== null && !row_fuels?.error);
    const updating = row_fuels === null || facts_updating;
    const error = row_fuels?.error ?? facts_error;
    const recipe = machine.recipe ? getRecipeInfo?.(machine.recipe) : null;
    const inputs = [...new ItemSet(!updating && facts ? facts.inputs.map(input => input.item_name)
        : [...(recipe?.ingredients ?? []), ...(machine.fuel ? [machine.fuel] : [])])];
    const { transfer: output_transfer, issues: output_generation_issues } = machineOutputRoutes(all_output_transfers, all_generation_issues, machine.id);
    const missing_outputs = output_transfer?.results.filter(result => result.coverage === 'missing').length ?? 0;

    const label = entityLabel('machine', machine.id);

    return <EntityRow kind="machine" row={machine} label={label} chip_title={`${machineIconText(machine, itemLabel)}. Click to change the machine.`}
        chip={<MachineIconPicker machine={machine} onPatch={patch => onPatch(index, patch)} button_name={changeMachineName(label)} row_name={label}>
            <EntityBadge id={machine.id}><MachineIcon machine={machine} size={28} /></EntityBadge>
        </MachineIconPicker>}>
        {drag_handle => <>
            {/* the recipe stays in line: it shrinks to its picture instead */}
            <EntityRowTop drag_handle={drag_handle} actions={<EntityRowActions kind="machine" id={machine.id} label={label}
                index={index} count={count} onReorder={onReorder} onDuplicate={onDuplicate} onDelete={onRemove} can_delete={count > 1} />}>
                <Tooltip title={machine.recipe ? nameWithId(recipeLabel(machine.recipe), machine.recipe.name) : ''} describeChild>
                    <Box data-row-first="" sx={{ minWidth: 0, containerType: 'inline-size', containerName: 'machine-recipe' }}>
                        <ItemPickerField
                            kind="recipe"
                            input_id={machineRecipeElementId(machine.id)}
                            sx={{
                                width: '100%',
                                minWidth: 0,
                                '@container machine-recipe (max-width: 160px)': {
                                    '&:has(img):not(:focus-within) .MuiInputBase-input': { color: 'transparent' },
                                    '&:has(img):not(:focus-within) .MuiInputLabel-root': { visibility: 'hidden' },
                                    '&:has(img):not(:focus-within) .MuiOutlinedInput-notchedOutline legend': { maxWidth: 0 },
                                    '&:has(img):not(:focus-within) .MuiAutocomplete-clearIndicator': { display: 'none' },
                                    '& .MuiInputBase-input': { minWidth: '0 !important' },
                                },
                            }}
                            options={recipes.options}
                            search_only_ids={recipes.search_only}
                            value={machine.recipe}
                            onChange={(new_value) => onPatch(index, recipePatch(machine, new_value, crafting_machines))}
                            label="Recipe"
                            // the label says "Recipe" in every row: say whose it is
                            input_aria_label={recipeName(label)}
                            allow_custom
                        />
                    </Box>
                </Tooltip>
            </EntityRowTop>
            <RecipeNotMadeNote machine={machine} />
            {placesResults(machine, crafting_machines) && <ResultTargetField machine={machine} machine_label={label} build={build}
                getRecipeInfo={getRecipeInfo} onChange={result_target => onPatch(index, { result_target })} />}
            <EntitySettings action_container_id={settingsSlotId('machine', machine.id)} label={label} tabs={[
                { label: 'Input Routes', content: <InputRoutesPanel machine_id={machine.id} build={build} getRecipeInfo={getRecipeInfo} inputs={inputs}
                    transfers={all_output_transfers} loading={output_transfers_loading || updating} onEditInserter={onEditInserter} /> },
                { label: 'Output Routes', content: <OutputTransferPanel summary={output_transfer} chests={build.chests} inserters={build.inserters} belts={build.belts} facts={updating ? null : facts}
                    fallback_items={recipe?.results ?? []} target_rate={at_target ? target_rate : undefined} at_target={at_target}
                    generation_issues={output_generation_issues} loading={output_transfers_loading} onFix={item => onFixOutput?.(machine.id, item)} onEditInserter={onEditInserter} /> },
                { label: 'Machine Facts', content: !machine.recipe
                ? <Typography variant="body2">Choose a recipe to see machine facts.</Typography>
                : updating || (at_target && target_updating)
                    ? <Typography variant="body2">Updating production…</Typography>
                    : at_target && !target_rate
                        ? <Typography variant="body2">Rates at the setpoint unavailable for this build.</Typography>
                : <MachineFactsAccordion inline machine_id={machine.id} facts={facts} error={error} target_rate={at_target ? target_rate : undefined} /> }]} summary={openTab =>
                <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, rowGap: 0.5, justifyContent: 'space-between' }}>
                    {updating
                        ? <Typography variant="caption">Updating production…</Typography>
                        : facts && !error && <MachineProductionSummary facts={facts} target_rate={at_target ? target_rate : undefined} at_target={at_target} />}
                    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.25, fontSize: 12, '& span': { minWidth: 56 }, fontVariantNumeric: 'tabular-nums',
                        '& strong': { display: 'block', color: 'text.primary', fontSize: 13.5, lineHeight: 1.2 } }}>
                        <span>Speed <strong>{formatNumberText(machine.crafting_speed, { max_decimals: 3 })}×</strong></span>
                        <span>Productivity <strong>{formatNumberText(machine.productivity)}%</strong></span>
                        {burnsNutrients(machine, crafting_machines) && <span>Energy <strong>{formatNumberText(machine.energy_consumption_bonus ?? 0)}%</strong></span>}
                    </Box>
                    {missing_outputs > 0 && <Button size="small" color="warning" onClick={() => openTab('Output Routes')}>
                        {missing_outputs} {missing_outputs === 1 ? 'output needs' : 'outputs need'} a route</Button>}
                    {output_generation_issues.length > 0 && <Button size="small" color="warning" onClick={() => openTab('Output Routes')}>Output target cannot be clocked</Button>}
                    {!output_transfers_loading && (!output_transfer || output_transfer.status === 'unavailable') && <Button size="small" color="inherit" onClick={() => openTab('Output Routes')}>Output routes unavailable</Button>}
                </Box>
            }>
            <MachineSettingsFields machine={machine} onChange={(field, value) => onUpdate(index, field, value)} onPatch={patch => onPatch(index, patch)}
                nutrients={burnsNutrients(machine, crafting_machines)} />

            {machine.fuel !== undefined && <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>Imported fuel (read-only): <GameName id={machine.fuel} icon_size={16} />.</Typography>}
            </EntitySettings>
        </>}
    </EntityRow>;
}

export const MachinesForm = memo(MachinesFormComponent);

export function MachineSettingsFields({ machine, onChange, onPatch, dialog = false, nutrients = false }: {
    machine: MachineFormData; onChange: (field: 'crafting_speed' | 'productivity' | 'energy_consumption_bonus', value: number) => void;
    /** Sets several fields at once (the machine and its source); undefined removes a field */
    onPatch: (patch: Partial<MachineFormData>) => void; dialog?: boolean;
    /** The machine burns nutrients (a biochamber), so its energy consumption counts */
    nutrients?: boolean;
}) {
    const field_sx = dialog ? { flex: 1 } : { minWidth: 0, width: '100%' };
    const ownerName = (name: string) => dialog ? name : `${name}, ${entityLabel('machine', machine.id)}`;
    return <Box sx={dialog ? { display: 'flex', flexWrap: 'wrap', gap: 2 } : {
        display: 'grid', gap: 1, gridTemplateColumns: `repeat(${nutrients ? 3 : 2}, minmax(0, 1fr))`,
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
        {!dialog && nutrients && <NumberField label="Energy Consumption (%)" value={machine.energy_consumption_bonus ?? 0}
            onValueChange={value => onChange('energy_consumption_bonus', value ?? 0)} min={-80} step={1} defaultValue={0} sx={field_sx} size="small" />}
        <CraftingSpeedHint machine={machine} sx={{ gridColumn: '1 / -1', width: dialog ? '100%' : undefined, minWidth: 0 }} />
    </Box>;
}
