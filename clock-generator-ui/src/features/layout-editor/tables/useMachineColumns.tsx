import { useMemo } from 'react';
import { useCraftingMachines } from '@/hooks/useCraftingMachines';
import { useBuildEditor } from '../editorPart';
import type { EntityOf } from '../model/entities';
import { shownMachineOf, type ShownMachine } from '../model/entityShown';
import { calculatedValueOf } from '../model/resolved';
import type { EntityColumn } from './EntityTable';
import { MachineFlow, MachineLead } from './machineCells';
import { OverrideValue } from './OverrideValue';
import { useMachineFigures } from './useMachineFigures';
import { percentText, textOr, timesText } from './values';

type Machine = EntityOf<'machine'>;

/** The lead and the columns shared by the Machines table and the comparison table */
export function useMachineColumns(machines: readonly Machine[], narrow = false) {
    const { facts } = useBuildEditor();
    const crafting_machines = useCraftingMachines();
    const figuresOf = useMachineFigures(machines);
    const shown_map = useMemo(
        () => new Map<number, ShownMachine>(machines.map(machine => [machine.entity_number, shownMachineOf(machine, facts, crafting_machines)])),
        [machines, facts, crafting_machines],
    );
    return useMemo(() => {
        const lead = { header: 'Machine', cell: (machine: Machine) => <MachineLead machine={machine} figures={narrow ? figuresOf(machine) : undefined} /> };
        const flow: EntityColumn<Machine> = { key: 'flow', header: 'Inputs → Output', title: 'Per machine and copy, each second', cell: machine => <MachineFlow figures={figuresOf(machine)} /> };
        const speed: EntityColumn<Machine> = { key: 'speed', header: 'Speed', title: 'Crafting speed', align: 'right', cell: machine => {
            const shown = shown_map.get(machine.entity_number)!;
            if (shown.speed === null) return '—';
            return <OverrideValue entity={machine} name="crafting_speed" label="Crafting speed" value={timesText(shown.speed)} calculated={textOr(calculatedValueOf(shown.speed_field) ?? undefined, timesText)} />;
        } };
        const productivity: EntityColumn<Machine> = { key: 'productivity', header: 'Productivity', align: 'right', cell: machine => {
            const shown = shown_map.get(machine.entity_number)!;
            if (shown.productivity === null) return '—';
            return <OverrideValue entity={machine} name="productivity" label="Productivity" value={percentText(shown.productivity)} calculated={textOr(calculatedValueOf(shown.productivity_field) ?? undefined, percentText)} />;
        } };
        return { lead, figuresOf, shown_map, columns: narrow ? [speed, productivity] : [flow, speed, productivity] };
    }, [shown_map, figuresOf, narrow]);
}
