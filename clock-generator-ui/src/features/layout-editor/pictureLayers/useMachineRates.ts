import { useEffect, useMemo, useState } from 'react';
import type { Config, SetpointLimitProducer, SetpointLimits } from 'clock-generator/browser';
import { useConfigSnapshot } from '@/hooks/useConfigSnapshot';
import { useFactsOfMachines } from '@/hooks/useMachineFacts';
import type { SceneBox } from '@/utils/layoutRouteScene';
import { askEngine } from '@/worker/engineClient';
import type { RateView } from '../editorPart';
import type { EditorEntity } from '../model/entities';
import { askTargetRates, type RatesByMachine } from './machineRates';

export type MachineRate = NonNullable<SceneBox['rate']>;

/** A setpoint that is being typed asks once */
const TYPING_MS = 180;
const NONE: RatesByMachine = new Map();
const NO_LIMITS: ReadonlyMap<number, SetpointLimitProducer> = new Map();
const EMPTY_SETPOINT_LIMITS: SetpointLimits = { limited: [], pools: [], highest_setpoint: null };

interface TargetState {
    readonly key: string;
    readonly rates: RatesByMachine;
    readonly error: string | null;
}

/** The rates at the setpoint and any engine refusal reason, asked while they are shown. */
function useTargetRates(config: Config, wanted: boolean): { rates: RatesByMachine; error: string | null } {
    const { key, config: asked } = useConfigSnapshot(config);
    const [result, setResult] = useState<TargetState | null>(null);
    useEffect(() => {
        if (!wanted) return;
        let live = true;
        const timer = setTimeout(() => {
            void askTargetRates(asked).then(answer => {
                if (live) setResult({ key, rates: answer.rates, error: answer.error });
            });
        }, TYPING_MS);
        return () => { live = false; clearTimeout(timer); };
    }, [asked, key, wanted]);
    if (!wanted) return { rates: NONE, error: null };
    return result?.key === key ? { rates: result.rates, error: result.error } : { rates: NONE, error: null };
}

/**
 * Machines and drills that limit the setpoint, mapped by entity number.
 * Belongs to the read whose `config` it was calculated from; cancelled on change so old answers never mark a newer build.
 */
export function useSetpointLimits(
    entities: readonly EditorEntity[],
    config: Config,
): ReadonlyMap<number, SetpointLimitProducer> {
    const wanted = useMemo(
        () => entities.some(entity => (entity.kind === 'machine' || entity.kind === 'drill') && entity.row !== null),
        [entities],
    );
    const { key, config: asked } = useConfigSnapshot(config);
    const [result, setResult] = useState<{ key: string; limits: SetpointLimits } | null>(null);
    useEffect(() => {
        if (!wanted) return;
        let live = true;
        const timer = setTimeout(() => {
            void askEngine({ kind: 'layout-setpoint-limits', config: asked }).then(
                limits => { if (live) setResult({ key, limits }); },
                () => { if (live) setResult({ key, limits: EMPTY_SETPOINT_LIMITS }); },
            );
        }, TYPING_MS);
        return () => { live = false; clearTimeout(timer); };
    }, [asked, key, wanted]);

    return useMemo(() => {
        if (!wanted || result?.key !== key || result.limits.limited.length === 0) return NO_LIMITS;
        const by_row = new Map<string, number>();
        for (const entity of entities) {
            if ((entity.kind === 'machine' || entity.kind === 'drill') && entity.row !== null) {
                by_row.set(`${entity.kind}:${entity.row.id}`, entity.entity_number);
            }
        }
        const map = new Map<number, SetpointLimitProducer>();
        for (const entry of result.limits.limited) {
            const entity_number = by_row.get(`${entry.kind}:${entry.id}`);
            if (entity_number !== undefined) map.set(entity_number, entry);
        }
        return map.size === 0 ? NO_LIMITS : map;
    }, [wanted, result, key, entities]);
}

/** Items per second of each machine by its entity number, plus any engine reason when target rates are unavailable. */
export function useMachineRates(entities: readonly EditorEntity[], config: Config, view: RateView): {
    rates: ReadonlyMap<number, MachineRate>;
    rates_error: string | null;
} {
    const machines = useMemo(() => entities.flatMap(entity => entity.kind === 'machine' && entity.row !== null ? [{ entity_number: entity.entity_number, row: entity.row }] : []), [entities]);
    const facts = useFactsOfMachines(useMemo(() => machines.map(({ row }) => row), [machines]));
    const target = useTargetRates(config, view === 'target' && machines.length > 0);
    const rates = useMemo(() => new Map(machines.flatMap(({ entity_number, row }): [number, MachineRate][] => {
        const value = view === 'target' ? target.rates.get(row.id) : facts.get(row.id)?.output_rate_per_second;
        return value === undefined ? [] : [[entity_number, { value, ...(view === 'max' && { most: true }) }]];
    })), [machines, facts, target.rates, view]);
    return { rates, rates_error: view === 'target' ? target.error : null };
}
