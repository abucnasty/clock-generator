import { useEffect, useMemo, useState } from 'react';
import type { Config } from 'clock-generator/browser';
import { useConfigSnapshot } from '@/hooks/useConfigSnapshot';
import { useFactsOfMachines } from '@/hooks/useMachineFacts';
import type { SceneBox } from '@/utils/layoutRouteScene';
import type { RateView } from '../editorPart';
import type { EditorEntity } from '../model/entities';
import { askTargetRates, type RatesByMachine } from './machineRates';

export type MachineRate = NonNullable<SceneBox['rate']>;

/** A setpoint that is being typed asks once */
const TYPING_MS = 180;
const NONE: RatesByMachine = new Map();

/** The rates at the setpoint, asked while they are shown. The last answer stays until the next one is in. */
function useTargetRates(config: Config, wanted: boolean): RatesByMachine {
    const { config: asked } = useConfigSnapshot(config);
    const [rates, setRates] = useState(NONE);
    useEffect(() => {
        if (!wanted) return;
        let live = true;
        const timer = setTimeout(() => { void askTargetRates(asked).then(answer => { if (live) setRates(answer); }); }, TYPING_MS);
        return () => { live = false; clearTimeout(timer); };
    }, [asked, wanted]);
    return rates;
}

/** Items per second of each machine by its entity number: the most it can make, or what it has to make at the setpoint. None where it is not known. */
export function useMachineRates(entities: readonly EditorEntity[], config: Config, view: RateView): ReadonlyMap<number, MachineRate> {
    const machines = useMemo(() => entities.flatMap(entity => entity.kind === 'machine' && entity.row !== null ? [{ entity_number: entity.entity_number, row: entity.row }] : []), [entities]);
    const facts = useFactsOfMachines(useMemo(() => machines.map(({ row }) => row), [machines]));
    const target = useTargetRates(config, view === 'target' && machines.length > 0);
    return useMemo(() => new Map(machines.flatMap(({ entity_number, row }): [number, MachineRate][] => {
        const value = view === 'target' ? target.get(row.id) : facts.get(row.id)?.output_rate_per_second;
        return value === undefined ? [] : [[entity_number, { value, ...(view === 'max' && { most: true }) }]];
    })), [machines, facts, target, view]);
}
