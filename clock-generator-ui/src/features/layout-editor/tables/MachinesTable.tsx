import { createContext, useContext, useMemo } from 'react';
import { Box, Typography } from '@mui/material';
import { isItemQuality, ItemSet, type ItemRef } from 'clock-generator/light';
import { InputRoutesPanel } from '@/components/InputRoutesPanel';
import { OutputTransferPanel } from '@/components/OutputTransferPanel';
import { MachineFactsAccordion } from '@/components/fields/MachineFactsAccordion';
import { RecipeNotMadeNote } from '@/components/fields/MachineFields';
import { GameName } from '@/controls/GameName';
import { useConfigurationState } from '@/features/configuration';
import { useCraftingMachines } from '@/hooks/useCraftingMachines';
import { useGameNames } from '@/hooks/useGameNames';
import { burnsFuel, craftingMachineOf, fuelsOf, machineSpeedText } from '@/utils/machinePrototype';
import { formatNumberText } from '@/utils/numberText';
import { useBuildEditor } from '../editorPart';
import { listedOf, type EntityOf } from '../model/entities';
import { shownMachineOf, type ShownMachine } from '../model/entityShown';
import { calculatedValueOr } from '../model/resolved';
import { RateSwitch } from '../pictureLayers/RateSwitch';
import { EndOf, Facts } from './cells';
import { EntityTable, type EntityColumn } from './EntityTable';
import { OverrideValue } from './OverrideValue';
import { useMachineColumns } from './useMachineColumns';
import type { MachineFigures } from './useMachineFigures';
import { useReadBuild } from './useReadBuild';
import { useSelectInserter } from './useSelectInserter';
import { percentText, textOr } from './values';

type Machine = EntityOf<'machine'>;
const FiguresContext = createContext<(machine: Machine) => MachineFigures | null>(() => null);

const SECTION = { minWidth: 0 } as const;

/** The fuel that was set, or that the engine picks from what the build brings */
function FuelChoice({ set, burned }: { set?: ItemRef; burned?: ItemRef }) {
    if (set !== undefined) return <GameName id={set} />;
    return <>Automatic{burned && <>: <GameName id={burned} /></>}</>;
}

/** The routes of a machine and the facts that the clock is made with */
function MachineDetails({ entity }: { entity: Machine }) {
    const figures = useContext(FiguresContext)(entity);
    const crafting_machines = useCraftingMachines();
    const build = useReadBuild();
    const { rate_view, facts: build_facts } = useBuildEditor();
    const { output_transfers, output_generation_issues, output_transfers_loading, getRecipeInfo } = useConfigurationState();
    const { recipeLabel } = useGameNames();
    const selectInserter = useSelectInserter();
    const shown = shownMachineOf(entity, build_facts, crafting_machines);
    const known = craftingMachineOf(crafting_machines, entity.prototype);

    if (shown.clocked_row === null) {
        const note = shown.recipe === null
            ? 'Choose a recipe to see what it takes and makes.'
            : 'Left out of the clock.';
        return <Box sx={{ display: 'grid', gap: 1 }}>
            <Typography variant="body2">{note}</Typography>
            <Facts facts={[
                shown.recipe !== null && ['Recipe', recipeLabel(shown.recipe)],
                known !== undefined && ['Without modules and beacons', machineSpeedText(known, isItemQuality(entity.quality) ? entity.quality : 'normal')],
                (shown.is_burner || shown.fuel_field.is_stated) && ['Fuel', <FuelChoice key="fuel" set={shown.fuel_field.is_stated ? (shown.fuel_field.value ?? undefined) : undefined} burned={shown.fuel_field.is_stated ? undefined : shown.fuel_field.value ?? undefined} />],
            ]} />
        </Box>;
    }
    const clocked = shown.clocked_row;
    const recipe = shown.recipe === null ? null : getRecipeInfo(shown.recipe);
    const facts = figures?.facts ?? null;
    // until the engine has named the fuel, an inserter that brings one is not without a use
    const mayBeFuel = (item: ItemRef) => facts === null && !shown.fuel_field.is_stated && (known === undefined || fuelsOf(clocked, crafting_machines).includes(item.name));
    const inputs = [...new ItemSet([...facts?.inputs.map(({ item_name }) => item_name) ?? recipe?.ingredients ?? [], ...(facts?.fuel ? [facts.fuel.item_name] : [])])];
    return <Box sx={{ display: 'grid', gap: 2 }}>
        <RecipeNotMadeNote machine={clocked} />
        {known && <Facts facts={[['Without modules and beacons', machineSpeedText(known, clocked.quality)]]} />}
        {burnsFuel(clocked, crafting_machines) && <Facts facts={[['Fuel', <FuelChoice key="fuel" set={shown.fuel_field.is_stated ? (shown.fuel_field.value ?? undefined) : undefined} burned={facts?.fuel?.item_name ?? (shown.fuel_field.is_stated ? undefined : shown.fuel_field.value ?? undefined)} />]]} />}
        {clocked.result_target && <Facts facts={[['Puts its results into', <EndOf key="target" end={clocked.result_target} />]]} />}
        <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))' }}>
            <Box component="section" sx={SECTION}>
                <Typography component="h4" variant="subtitle2" sx={{ fontWeight: 700 }}>Input routes</Typography>
                <InputRoutesPanel machine_id={clocked.id} build={build} getRecipeInfo={getRecipeInfo} inputs={inputs} mayBeFuel={mayBeFuel} transfers={output_transfers} loading={output_transfers_loading} onEditInserter={selectInserter} />
            </Box>
            <Box component="section" sx={SECTION}>
                <OutputTransferPanel summary={output_transfers?.find(({ source }) => source.type === 'machine' && source.id === clocked.id) ?? null} chests={build.chests} inserters={build.inserters} belts={build.belts}
                    facts={facts} fallback_items={recipe?.results ?? []} target_rate={figures?.at_target} at_target={rate_view === 'target'}
                    generation_issues={output_generation_issues.filter(({ machine_id }) => machine_id === clocked.id)} loading={output_transfers_loading} onEditInserter={selectInserter} />
            </Box>
        </Box>
        <Box component="section">
            <Typography component="h4" variant="subtitle2" sx={{ fontWeight: 700, mb: 1 }}>Machine facts</Typography>
            {rate_view === 'target' && figures?.at_target === undefined ? <Typography variant="body2">Rates at the setpoint unavailable for this build.</Typography>
                : <Box sx={{ '& .MuiAccordionDetails-root': { p: 0 } }}><MachineFactsAccordion inline machine_id={clocked.id} facts={facts} target_rate={figures?.at_target} /></Box>}
        </Box>
    </Box>;
}

/** What is wrong with the outputs of a machine, in the words of its routes */
function RouteNote({ shown }: { shown: ShownMachine }) {
    const { output_transfers, output_generation_issues, output_transfers_loading } = useConfigurationState();
    if (shown.clocked_row === null || output_transfers_loading) return null;
    const { id } = shown.clocked_row;
    const summary = output_transfers?.find(({ source }) => source.type === 'machine' && source.id === id);
    const missing = summary?.results.filter(({ coverage }) => coverage === 'missing').length ?? 0;
    const refused = output_generation_issues.some(({ machine_id }) => machine_id === id);
    const notes = [missing > 0 && `${missing} ${missing === 1 ? 'output needs' : 'outputs need'} a route`, refused && 'Output target cannot be clocked'].filter(Boolean);
    const unknown = !summary || summary.status === 'unavailable';
    return <Box component="span" sx={{ display: 'block', fontSize: 13 }}>
        {notes.length > 0 && <Box component="span" sx={{ display: 'block', color: 'warning.main' }}>{notes.join(' · ')}</Box>}
        {unknown && <Box component="span" sx={{ color: 'text.secondary' }}>Output routes unavailable</Box>}
    </Box>;
}

export function MachinesTable() {
    const { entities, rate_view, rates_error } = useBuildEditor();
    const machines = useMemo(() => listedOf(entities, ['machine']) as Machine[], [entities]);
    const { lead, columns: compared, figuresOf, shown_map } = useMachineColumns(machines);
    const columns = useMemo((): EntityColumn<Machine>[] => {
        const [flow, ...rest] = compared;
        const burners = machines.some(machine => {
            const shown = shown_map.get(machine.entity_number)!;
            return shown.energy !== null;
        });
        return [
            { ...flow, cell: machine => <>{flow.cell(machine)}<RouteNote shown={shown_map.get(machine.entity_number)!} /></> },
            ...rest,
            ...(burners ? [{ key: 'energy', header: 'Energy', title: 'Energy consumption', align: 'right', cell: machine => {
                const shown = shown_map.get(machine.entity_number)!;
                if (shown.energy === null) return '—';
                return <OverrideValue entity={machine} name="energy_consumption_bonus" label="Energy consumption" value={percentText(shown.energy)}
                    calculated={textOr(calculatedValueOr(shown.energy_field, 0) ?? undefined, percentText)} />;
            } } satisfies EntityColumn<Machine>] : []),
            { key: 'load', header: 'Load', title: 'Share of the most it can make that the setpoint needs. Shown for the rates at target.', align: 'right', cell: machine => {
                const load = figuresOf(machine)?.load ?? null;
                if (load === null) return '—';
                return <Box component="span" title={load > 1 ? 'Above what it can make' : undefined} sx={load > 1 ? { color: 'warning.main', fontWeight: 700 } : undefined}>
                    {formatNumberText(load * 100, { max_decimals: 1 })}%{load > 1 && <Box component="span" sx={{ display: 'block', fontSize: 12 }}>above max</Box>}
                </Box>;
            } },
        ];
    }, [compared, machines, shown_map, figuresOf]);
    return <FiguresContext value={figuresOf}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 1, px: 1.5, py: 0.75, fontSize: 13.5, color: 'text.secondary' }}>Per machine · per copy<RateSwitch /></Box>
        {rate_view === 'target' && rates_error !== null && <Typography data-target-rates-error="" variant="body2" color="textSecondary" sx={{ px: 1.5, pb: 0.75, whiteSpace: 'pre-line' }}>
            Rates at the setpoint unavailable: {rates_error}
        </Typography>}
        <EntityTable label="Machines" entities={machines} lead={lead} columns={columns} details={MachineDetails} min_width={620} />
    </FiguresContext>;
}
