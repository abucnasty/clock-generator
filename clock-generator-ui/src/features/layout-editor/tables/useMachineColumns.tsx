import { useMemo } from 'react';
import { useBuildEditor } from '../editorPart';
import type { EntityOf } from '../model/entities';
import { calculatedValueOf, hasStaleReadType, resolvedFieldOf } from '../model/resolved';
import type { EntityColumn } from './EntityTable';
import { MachineFlow, MachineLead } from './machineCells';
import { OverrideValue } from './OverrideValue';
import { useMachineFigures } from './useMachineFigures';
import { percentText, textOr, timesText } from './values';

type Machine = EntityOf<'machine'>;

/** The columns that both the List and the register compare machines by. The register has less room: what goes in and out is under the recipe. */
export function useMachineColumns(machines: readonly Machine[], narrow = false) {
    const { facts } = useBuildEditor();
    const figuresOf = useMachineFigures(machines);
    return useMemo(() => {
        const lead = { header: 'Machine', cell: (machine: Machine) => <MachineLead machine={machine} figures={narrow ? figuresOf(machine) : undefined} /> };
        const flow: EntityColumn<Machine> = { key: 'flow', header: 'Inputs → Output', title: 'Per machine and copy, each second', cell: machine => <MachineFlow figures={figuresOf(machine)} /> };
        const speed: EntityColumn<Machine> = { key: 'speed', header: 'Speed', title: 'Crafting speed', align: 'right', cell: machine => {
            if (machine.row === null && hasStaleReadType(machine, facts)) return '—';
            const resolved = resolvedFieldOf(machine, facts, 'crafting_speed');
            const val = machine.row?.crafting_speed ?? resolved.value;
            if (val === null) return '—';
            return <OverrideValue entity={machine} name="crafting_speed" label="Crafting speed" value={timesText(val)} calculated={textOr(calculatedValueOf(resolved) ?? undefined, timesText)} />;
        } };
        const productivity: EntityColumn<Machine> = { key: 'productivity', header: 'Productivity', align: 'right', cell: machine => {
            if (machine.row === null && hasStaleReadType(machine, facts)) return '—';
            const resolved = resolvedFieldOf(machine, facts, 'productivity');
            const val = machine.row?.productivity ?? resolved.value;
            if (val === null) return '—';
            return <OverrideValue entity={machine} name="productivity" label="Productivity" value={percentText(val)} calculated={textOr(calculatedValueOf(resolved) ?? undefined, percentText)} />;
        } };
        return { lead, figuresOf, columns: narrow ? [speed, productivity] : [flow, speed, productivity] };
    }, [facts, figuresOf, narrow]);
}
