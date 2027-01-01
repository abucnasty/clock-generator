import { createContext, useContext, useMemo } from 'react';
import { Box, Typography } from '@mui/material';
import { ItemSet, type ItemRef } from 'clock-generator/light';
import { InputRoutesPanel } from '@/components/InputRoutesPanel';
import { OutputTransferPanel } from '@/components/OutputTransferPanel';
import { MachineFactsAccordion } from '@/components/fields/MachineFactsAccordion';
import { RecipeNotMadeNote } from '@/components/fields/MachineFields';
import { GameName } from '@/controls/GameName';
import { useConfigurationState } from '@/features/configuration';
import { useCraftingMachines } from '@/hooks/useCraftingMachines';
import { burnsFuel, craftingMachineOf, fuelsOf, machineSpeedText } from '@/utils/machinePrototype';
import { formatNumberText } from '@/utils/numberText';
import { useBuildEditor } from '../editorPart';
import { listedOf, type EntityOf } from '../model/entities';
import { calculatedValueOr, hasStaleReadType, resolvedFieldOf } from '../model/resolved';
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
    const selectInserter = useSelectInserter();
    const { row } = entity;
    const fuel_res = resolvedFieldOf(entity, build_facts, 'fuel');
    if (row === null) {
        return <Box sx={{ display: 'grid', gap: 1 }}>
            <Typography variant="body2">Choose a recipe to see what it takes and makes.</Typography>
            {fuel_res.is_stated && <Facts facts={[['Fuel', <FuelChoice key="fuel" set={fuel_res.value ?? undefined} />]]} />}
        </Box>;
    }
    const recipe = row.recipe === null ? null : getRecipeInfo(row.recipe);
    const facts = figures?.facts ?? null;
    const known = craftingMachineOf(crafting_machines, row.prototype);
    // until the engine has named the fuel, an inserter that brings one is not without a use
    const mayBeFuel = (item: ItemRef) => facts === null && !fuel_res.is_stated && (known === undefined || fuelsOf(row, crafting_machines).includes(item.name));
    const inputs = [...new ItemSet([...facts?.inputs.map(({ item_name }) => item_name) ?? recipe?.ingredients ?? [], ...(facts?.fuel ? [facts.fuel.item_name] : [])])];
    return <Box sx={{ display: 'grid', gap: 2 }}>
        <RecipeNotMadeNote machine={row} />
        {known && <Facts facts={[['Without modules and beacons', machineSpeedText(known, row.quality)]]} />}
        {burnsFuel(row, crafting_machines) && <Facts facts={[['Fuel', <FuelChoice key="fuel" set={fuel_res.is_stated ? (fuel_res.value ?? undefined) : undefined} burned={facts?.fuel?.item_name ?? (fuel_res.is_stated ? undefined : fuel_res.value ?? undefined)} />]]} />}
        {row.result_target && <Facts facts={[['Puts its results into', <EndOf key="target" end={row.result_target} />]]} />}
        <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))' }}>
            <Box component="section" sx={SECTION}>
                <Typography component="h4" variant="subtitle2" sx={{ fontWeight: 700 }}>Input routes</Typography>
                <InputRoutesPanel machine_id={row.id} build={build} getRecipeInfo={getRecipeInfo} inputs={inputs} mayBeFuel={mayBeFuel} transfers={output_transfers} loading={output_transfers_loading} onEditInserter={selectInserter} />
            </Box>
            <Box sx={SECTION}>
                <OutputTransferPanel summary={output_transfers?.find(({ source }) => source.type === 'machine' && source.id === row.id) ?? null} chests={build.chests} inserters={build.inserters} belts={build.belts}
                    facts={facts} fallback_items={recipe?.results ?? []} target_rate={figures?.at_target} at_target={rate_view === 'target'}
                    generation_issues={output_generation_issues.filter(({ machine_id }) => machine_id === row.id)} loading={output_transfers_loading} onEditInserter={selectInserter} />
            </Box>
        </Box>
        <Box component="section">
            <Typography component="h4" variant="subtitle2" sx={{ fontWeight: 700, mb: 1 }}>Machine facts</Typography>
            {rate_view === 'target' && figures?.at_target === undefined ? <Typography variant="body2">Rates at the setpoint unavailable for this build.</Typography>
                : <Box sx={{ '& .MuiAccordionDetails-root': { p: 0 } }}><MachineFactsAccordion inline machine_id={row.id} facts={facts} target_rate={figures?.at_target} /></Box>}
        </Box>
    </Box>;
}

/** What is wrong with the outputs of a machine, in the words of its routes */
function RouteNote({ machine }: { machine: Machine }) {
    const { output_transfers, output_generation_issues, output_transfers_loading } = useConfigurationState();
    if (machine.row === null || output_transfers_loading) return null;
    const { id } = machine.row;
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
    const { entities, facts, rate_view, rates_error } = useBuildEditor();
    const crafting_machines = useCraftingMachines();
    const machines = useMemo(() => listedOf(entities, ['machine']) as Machine[], [entities]);
    const { lead, columns: compared, figuresOf } = useMachineColumns(machines);
    const columns = useMemo((): EntityColumn<Machine>[] => {
        const [flow, ...rest] = compared;
        const burners = machines.some(machine =>
            (machine.row !== null && burnsFuel(machine.row, crafting_machines))
            || resolvedFieldOf(machine, facts, 'energy_consumption_bonus').is_stated);
        return [
            { ...flow, cell: machine => <>{flow.cell(machine)}<RouteNote machine={machine} /></> },
            ...rest,
            ...(burners ? [{ key: 'energy', header: 'Energy', title: 'Energy consumption', align: 'right', cell: machine => {
                if (machine.row === null && hasStaleReadType(machine, facts)) return '—';
                const resolved = resolvedFieldOf(machine, facts, 'energy_consumption_bonus');
                const val = machine.row !== null && burnsFuel(machine.row, crafting_machines)
                    ? (machine.row.energy_consumption_bonus ?? 0)
                    : (resolved.is_stated ? resolved.value : null);
                if (val === null) return '—';
                return <OverrideValue entity={machine} name="energy_consumption_bonus" label="Energy consumption" value={percentText(val)}
                    calculated={textOr(calculatedValueOr(resolved, 0) ?? undefined, percentText)} />;
            } } satisfies EntityColumn<Machine>] : []),
            { key: 'load', header: 'Load', title: 'Share of the most it can make that the setpoint needs. Shown for the rates at target.', align: 'right', cell: machine => {
                const load = figuresOf(machine)?.load ?? null;
                if (load === null) return '—';
                return <Box component="span" title={load > 1 ? 'Above what it can make' : undefined} sx={load > 1 ? { color: 'warning.main', fontWeight: 700 } : undefined}>
                    {formatNumberText(load * 100, { max_decimals: 1 })}%{load > 1 && <Box component="span" sx={{ display: 'block', fontSize: 12 }}>above max</Box>}
                </Box>;
            } },
        ];
    }, [compared, machines, crafting_machines, facts, figuresOf]);
    return <FiguresContext value={figuresOf}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 1, px: 1.5, py: 0.75, fontSize: 13.5, color: 'text.secondary' }}>Per machine · per copy<RateSwitch /></Box>
        {rate_view === 'target' && rates_error !== null && <Typography data-target-rates-error="" variant="body2" color="textSecondary" sx={{ px: 1.5, pb: 0.75, whiteSpace: 'pre-line' }}>
            Rates at the setpoint unavailable: {rates_error}
        </Typography>}
        <EntityTable label="Machines" entities={machines} lead={lead} columns={columns} details={MachineDetails} min_width={620} />
    </FiguresContext>;
}
