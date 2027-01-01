import { useEffect, useMemo, useState } from 'react';
import type { Config, SetpointLimitProducer, SetpointLimits } from 'clock-generator/browser';
import { useConfigSnapshot } from '@/hooks/useConfigSnapshot';
import { useFactsOfMachines } from '@/hooks/useMachineFacts';
import type { SceneBox } from '@/utils/layoutRouteScene';
import { askEngine } from '@/worker/engineClient';
import type { RateView } from '../editorPart';
import type { EditorEntity } from '../model/entities';
import { askTargetRates, type OutputsByMachine, type RatesByMachine } from './machineRates';

export type MachineRate = NonNullable<SceneBox['rate']>;

export interface SetpointLimitsView {
    /** Marked machines and drills, keyed by entity number. */
    readonly by_entity: ReadonlyMap<number, SetpointLimitProducer>;
    /** Entity numbers of every member (marked or unmarked) in the same limiting pool as each marked entity. */
    readonly pool_peers: ReadonlyMap<number, ReadonlySet<number>>;
    /** Build's lowest highest setpoint across all limiting pools (all copies), or null when none limits. */
    readonly highest_setpoint: number | null;
    /** Entity number of a marked producer in the lowest limiting pool, or null. */
    readonly lowest_setter: number | null;
    /** False when even free target-machine shares cannot hold the asked setpoint. */
    readonly uneven_shares_can_hold: boolean;
}

/** A setpoint that is being typed asks once */
const TYPING_MS = 180;
const NONE: RatesByMachine = new Map();
const NO_OUTPUTS: OutputsByMachine = new Map();
const NO_LIMITS: SetpointLimitsView = {
    by_entity: new Map(),
    pool_peers: new Map(),
    highest_setpoint: null,
    lowest_setter: null,
    uneven_shares_can_hold: true,
};
const EMPTY_SETPOINT_LIMITS: SetpointLimits = {
    limited: [],
    pools: [],
    highest_setpoint: null,
    free_share_highest_setpoint: null,
    uneven_shares_can_hold: true,
};

interface TargetState {
    readonly key: string;
    readonly rates: RatesByMachine;
    readonly outputs: OutputsByMachine;
    readonly error: string | null;
}

/** The rates at the setpoint and any engine refusal reason, asked while they are shown. */
function useTargetRates(config: Config, wanted: boolean): { rates: RatesByMachine; outputs: OutputsByMachine; error: string | null } {
    const { key, config: asked } = useConfigSnapshot(config);
    const [result, setResult] = useState<TargetState | null>(null);
    useEffect(() => {
        if (!wanted) return;
        let live = true;
        const timer = setTimeout(() => {
            void askTargetRates(asked).then(answer => {
                if (live) setResult({ key, rates: answer.rates, outputs: answer.outputs, error: answer.error });
            });
        }, TYPING_MS);
        return () => { live = false; clearTimeout(timer); };
    }, [asked, key, wanted]);
    if (!wanted) return { rates: NONE, outputs: NO_OUTPUTS, error: null };
    return result?.key === key ? { rates: result.rates, outputs: result.outputs, error: result.error } : { rates: NONE, outputs: NO_OUTPUTS, error: null };
}

/**
 * Machines and drills that limit the setpoint, mapped by entity number along with pool peers and build-wide limits.
 * Belongs to the read whose `config` it was calculated from; cancelled on change so old answers never mark a newer build.
 */
export function useSetpointLimits(
    entities: readonly EditorEntity[],
    config: Config,
): SetpointLimitsView {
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
        const by_entity = new Map<number, SetpointLimitProducer>();
        for (const entry of result.limits.limited) {
            const entity_number = by_row.get(`${entry.kind}:${entry.id}`);
            if (entity_number !== undefined) by_entity.set(entity_number, entry);
        }
        if (by_entity.size === 0) return NO_LIMITS;

        const pool_peers = new Map<number, Set<number>>();
        let lowest_setter: number | null = null;
        for (const pool of result.limits.pools) {
            const members = pool.pool.flatMap(({ kind, id }) => {
                const entity_number = by_row.get(`${kind}:${id}`);
                return entity_number === undefined ? [] : [entity_number];
            });
            for (const marked of pool.marked) {
                const entity_number = by_row.get(`${marked.kind}:${marked.id}`);
                if (entity_number === undefined) continue;
                if (lowest_setter === null) lowest_setter = entity_number;
                let peers = pool_peers.get(entity_number);
                if (peers === undefined) { peers = new Set(); pool_peers.set(entity_number, peers); }
                for (const member of members) peers.add(member);
            }
        }
        return {
            by_entity,
            pool_peers,
            highest_setpoint: result.limits.highest_setpoint,
            lowest_setter,
            uneven_shares_can_hold: result.limits.uneven_shares_can_hold,
        };
    }, [wanted, result, key, entities]);
}

/** Items per second of each machine by its entity number, plus target outputs and any engine reason when target rates are unavailable. */
export function useMachineRates(entities: readonly EditorEntity[], config: Config, view: RateView, want_outputs = false): {
    rates: ReadonlyMap<number, MachineRate>;
    target_outputs: OutputsByMachine;
    rates_error: string | null;
} {
    const machines = useMemo(() => entities.flatMap(entity => entity.kind === 'machine' && entity.row !== null ? [{ entity_number: entity.entity_number, row: entity.row }] : []), [entities]);
    const facts = useFactsOfMachines(useMemo(() => machines.map(({ row }) => row), [machines]));
    const target = useTargetRates(config, (view === 'target' || want_outputs) && machines.length > 0);
    const rates = useMemo(() => new Map(machines.flatMap(({ entity_number, row }): [number, MachineRate][] => {
        const value = view === 'target' ? target.rates.get(row.id) : facts.get(row.id)?.output_rate_per_second;
        return value === undefined ? [] : [[entity_number, { value, ...(view === 'max' && { most: true }) }]];
    })), [machines, facts, target.rates, view]);
    return { rates, target_outputs: target.outputs, rates_error: view === 'target' ? target.error : null };
}
