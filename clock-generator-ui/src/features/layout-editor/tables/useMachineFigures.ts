import { useCallback, useMemo } from 'react';
import type { MachineTargetRate, SerializableMachineFacts } from 'clock-generator/browser';
import type { ItemRef } from 'clock-generator/light';
import { hasAutomaticFuel, useConfigurationState, useMachineRowFuels } from '@/features/configuration';
import { useCraftingMachines } from '@/hooks/useCraftingMachines';
import { useFactsOfMachines } from '@/hooks/useMachineFacts';
import { rateText } from '@/utils/layoutPainter';
import { useBuildEditor } from '../editorPart';
import type { EntityOf } from '../model/entities';

interface ItemFlow { item: ItemRef; rate: string; per_craft: number; /** An average, as of a result with a chance */ expected?: boolean }

export interface MachineFigures {
    facts: SerializableMachineFacts;
    inputs: readonly ItemFlow[];
    fuel: ItemFlow | null;
    /** The main product first */
    outputs: readonly ItemFlow[];
    /** What it has to make at the setpoint as a part of the most it can; null while the editor shows the most */
    load: number | null;
    at_target: MachineTargetRate | undefined;
}

const NONE = '—';

/**
 * What each machine takes and makes, as the picture's rates have it. The engine gives the rate of the main product; the
 * other items of a machine go in step with it, so theirs come from its facts.
 */
export function useMachineFigures(machines: readonly EntityOf<'machine'>[]): (machine: EntityOf<'machine'>) => MachineFigures | null {
    const { rates, rate_view } = useBuildEditor();
    const { engine_config } = useConfigurationState();
    const crafting_machines = useCraftingMachines();
    const fuels = useMachineRowFuels(engine_config, machines.some(({ row }) => row !== null && hasAutomaticFuel(row, crafting_machines)))?.fuels;
    const facts_of = useFactsOfMachines(useMemo(() => machines.flatMap(({ row }) => row === null ? [] : [{ ...row, fuel: row.fuel ?? fuels?.[row.id] }]), [machines, fuels]));
    const figures = useMemo(() => new Map(machines.flatMap(({ row, entity_number }): [number, MachineFigures][] => {
        const facts = row === null ? null : facts_of.get(row.id);
        if (row === null || !facts) return [];
        const rate = rates.get(entity_number);
        const most = rate?.most === true;
        const share = rate === undefined || facts.output_rate_per_second === 0 ? null : rate.value / facts.output_rate_per_second;
        const textOf = (value: number) => share === null ? NONE : rateText({ value: value * share, most });
        const made = facts.outputs ?? [{ item_name: facts.output_item, amount_per_craft: facts.output_per_craft, rate_per_second: facts.output_rate_per_second, stochastic: false }];
        return [[entity_number, {
            facts,
            inputs: facts.inputs.map(({ item_name, amount_per_craft, consumption_rate_per_second }) => ({ item: item_name, rate: textOf(consumption_rate_per_second), per_craft: amount_per_craft })),
            fuel: facts.fuel === undefined ? null : { item: facts.fuel.item_name, rate: textOf(facts.fuel.consumption_rate_per_second), per_craft: facts.fuel.amount_per_craft },
            outputs: made.map(({ item_name, amount_per_craft, rate_per_second, stochastic }) => ({ item: item_name, rate: textOf(rate_per_second), per_craft: amount_per_craft, ...(stochastic && { expected: true }) })),
            load: rate_view === 'max' ? null : share,
            at_target: rate_view === 'max' || rate === undefined || share === null ? undefined : {
                machine_id: row.id, output_rate_per_second: rate.value, crafting_share: share,
                outputs: made.map(({ item_name, rate_per_second }) => ({ item_name, rate_per_second: rate_per_second * share })),
            },
        }]];
    })), [machines, facts_of, rates, rate_view]);
    return useCallback(machine => figures.get(machine.entity_number) ?? null, [figures]);
}
