import { useMemo } from 'react';
import type { EntityOf } from '../model/entities';
import { useCalculatedRows } from '../useCalculatedRow';
import type { EntityColumn } from './EntityTable';
import { MachineFlow, MachineLead } from './machineCells';
import { OverrideValue } from './OverrideValue';
import { useMachineFigures } from './useMachineFigures';
import { percentText, textOr, timesText } from './values';

type Machine = EntityOf<'machine'>;

/** The columns that both the List and the register compare machines by. The register has less room: what goes in and out is under the recipe. */
export function useMachineColumns(machines: readonly Machine[], narrow = false) {
    const figuresOf = useMachineFigures(machines);
    const calculatedOf = useCalculatedRows(machines);
    return useMemo(() => {
        const lead = { header: 'Machine', cell: (machine: Machine) => <MachineLead machine={machine} figures={narrow ? figuresOf(machine) : undefined} /> };
        const flow: EntityColumn<Machine> = { key: 'flow', header: 'Inputs → Output', title: 'Per machine and copy, each second', cell: machine => <MachineFlow figures={figuresOf(machine)} /> };
        const speed: EntityColumn<Machine> = { key: 'speed', header: 'Speed', title: 'Crafting speed', align: 'right', cell: machine => machine.row === null ? '—'
            : <OverrideValue entity={machine} name="crafting_speed" label="Crafting speed" value={timesText(machine.row.crafting_speed)} calculated={textOr(calculatedOf(machine)?.crafting_speed, timesText)} /> };
        const productivity: EntityColumn<Machine> = { key: 'productivity', header: 'Productivity', align: 'right', cell: machine => machine.row === null ? '—'
            : <OverrideValue entity={machine} name="productivity" label="Productivity" value={percentText(machine.row.productivity)} calculated={textOr(calculatedOf(machine)?.productivity, percentText)} /> };
        return { lead, figuresOf, calculatedOf, columns: narrow ? [speed, productivity] : [flow, speed, productivity] };
    }, [figuresOf, calculatedOf, narrow]);
}
