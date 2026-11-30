import { canonicalRate } from 'clock-generator/light';
import type { Config, RepeatedUnitConversionPlan } from 'clock-generator/browser';
import { useEffect, useState } from 'react';
import { askEngine } from '../worker/engineClient';
import type { CheckedRepeatedUnitConversion } from '../worker/types';
import type { UnitOutline } from '../utils/layoutRegions';

/** A check of this exact preview; a late answer cannot supply a plan for a changed paste. No generation runs here. */
export function usePlanAs(config: Config | null): CheckedRepeatedUnitConversion | null {
    const key = config ? JSON.stringify(canonicalRate(config)) : null;
    const [result, setResult] = useState<{ key: string; answer: CheckedRepeatedUnitConversion | null } | null>(null);
    if (key === null && result !== null) setResult(null);
    useEffect(() => {
        if (!key) return;
        let current = true;
        const timer = setTimeout(() => {
            askEngine({ kind: 'repeated-unit-conversion', config: JSON.parse(key) as Config }).then(
                answer => { if (current) setResult({ key, answer }); },
                () => { if (current) setResult({ key, answer: null }); },
            );
        }, 200);
        return () => { current = false; clearTimeout(timer); };
    }, [key]);
    return key !== null && result?.key === key ? result.answer : null;
}

/** The proof's unit membership and names, drawn on the original paste even when fewer units are selected. */
export function planUnitOutline(answer: CheckedRepeatedUnitConversion | null, selected: RepeatedUnitConversionPlan | null): UnitOutline | null {
    if (!answer) return null;
    const of = new Map<string, number>();
    if (answer.kind === 'available') {
        const plan = selected ?? answer.plan;
        const frames = plan.units.map((unit, index) => {
            const number = index + 1;
            for (const kind of ['machines', 'inserters', 'chests', 'drills'] as const) {
                const singular = kind === 'machines' ? 'machine' : kind === 'inserters' ? 'inserter' : kind === 'chests' ? 'chest' : 'drill';
                for (const id of unit[kind]) of.set(`${singular}:${id}`, number);
            }
            const kept = selected === null ? null : unit.kept;
            return { unit: number, kept, label: `Unit ${number}${kept === null ? '' : kept ? ' (kept)' : ' (repeated)'}` };
        });
        return { of, twins: new Map(), count: frames.length, frames };
    }
    const reason = answer.reason;
    const units = 'units' in reason ? reason.units ?? [] : [];
    const belts = 'belts' in reason ? reason.belts ?? [] : [];
    if (units.length === 0 && belts.length === 0) return null;
    const why = reason.code === 'near-lane-differs' ? 'a different near lane' : reason.code === 'lane-ends-differ' ? 'lanes that end differently' : 'differs';
    const frames = units.map(unit => {
        unit.machines.forEach(id => of.set(`machine:${id}`, unit.number));
        return { unit: unit.number, kept: null, label: `Unit ${unit.number}: ${why}` };
    });
    return { of, twins: new Map(), count: frames.length, frames, ...(belts.length > 0 && {
        namedBelts: new Set(belts),
        beltLabel: `${belts.length === 1 ? 'Belt' : 'Belts'} ${belts.join(' and ')}: filled from chests, no unit takes from ${belts.length === 1 ? 'it' : 'them'}`,
    }) };
}
