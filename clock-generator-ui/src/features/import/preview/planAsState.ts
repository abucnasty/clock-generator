import { canonicalRate } from 'clock-generator/light';
import type { Config, RepeatedUnitConversionPlan, RepeatedUnitSource, RepeatedUnitStructure } from 'clock-generator/browser';
import { useEffect, useState } from 'react';
import { askEngine } from '@/worker/engineClient';
import type { CheckedRepeatedUnitConversion, EngineAnswers, EngineQuery } from '@/worker/types';
import type { UnitOutline } from '@/utils/layoutRegions';

type PlanQuery = Extract<EngineQuery, { kind: 'repeated-unit-conversion' | 'repeated-unit-structure' }>;

/** Source of truth for preview freshness. The query and opening revision must both match before showing a proof or Check. */
function usePlanAnswer<Q extends PlanQuery>(query: Q | null, revision?: object, retain = false) {
    const key = query ? JSON.stringify(query) : null;
    const [result, setResult] = useState<{ key: string; revision?: object; answer: EngineAnswers[Q['kind']] | null } | null>(null);
    const matches = result !== null && result.key === key && result.revision === revision;
    if (result !== null && !matches && !(retain && key === null)) setResult(null);
    useEffect(() => {
        if (!key || matches) return;
        let current = true;
        const timer = setTimeout(() => {
            askEngine(JSON.parse(key) as Q).then(
                answer => { if (current) setResult({ key, revision, answer }); },
                () => { if (current) setResult({ key, revision, answer: null }); },
            );
        }, 200);
        return () => { current = false; clearTimeout(timer); };
    }, [key, revision, matches]);
    return { answer: matches ? result.answer : null, pending: key !== null && !matches };
}

export function usePlanAs(config: Config | null, revision?: object, retain = false) {
    return usePlanAnswer(config ? { kind: 'repeated-unit-conversion', config: canonicalRate(config) } : null, revision, retain);
}

export function usePlanStructure(source: RepeatedUnitSource | null): RepeatedUnitStructure | null {
    return usePlanAnswer(source ? { kind: 'repeated-unit-structure', source } : null).answer;
}

/** The proof's unit membership and names, drawn on the original paste even when fewer units are selected. */
export function planUnitOutline(answer: CheckedRepeatedUnitConversion | null, selected: RepeatedUnitConversionPlan | null,
    structure?: RepeatedUnitStructure | null): UnitOutline | null {
    const of = new Map<string, number>();
    const proved = answer?.kind === 'available' ? (selected ?? answer.plan).units : structure?.units;
    if (proved) {
        const frames = proved.map((unit, index) => {
            const number = index + 1;
            for (const kind of ['machines', 'inserters', 'chests', 'drills'] as const) {
                const singular = kind === 'machines' ? 'machine' : kind === 'inserters' ? 'inserter' : kind === 'chests' ? 'chest' : 'drill';
                for (const id of unit[kind]) of.set(`${singular}:${id}`, number);
            }
            const kept = selected?.units[index].kept ?? null;
            return { unit: number, kept, label: `Group ${number}${kept === null ? '' : kept ? ' (kept)' : ' (repeated)'}` };
        });
        return { of, twins: new Map(), count: frames.length, frames };
    }
    if (!answer || answer.kind === 'available') return null;
    const reason = answer.reason;
    const units = 'units' in reason ? reason.units ?? [] : [];
    const belts = 'belts' in reason ? reason.belts ?? [] : [];
    if (units.length === 0 && belts.length === 0) return null;
    const why = reason.code === 'near-lane-differs' ? 'a different near lane' : reason.code === 'lane-ends-differ' ? 'lanes that end differently' : 'differs';
    const frames = units.map(unit => {
        unit.machines.forEach(id => of.set(`machine:${id}`, unit.number));
        return { unit: unit.number, kept: null, label: `Group ${unit.number}: ${why}` };
    });
    return { of, twins: new Map(), count: frames.length, frames, ...(belts.length > 0 && {
        named_belts: new Set(belts),
        belt_label: `${belts.length === 1 ? 'Belt' : 'Belts'} ${belts.join(' and ')}: filled from chests, no group takes from ${belts.length === 1 ? 'it' : 'them'}`,
    }) };
}
