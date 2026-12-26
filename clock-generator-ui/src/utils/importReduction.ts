import { followResearch } from 'clock-generator/light';
import type { Config, ConversionEntityKind, RepeatedUnitConversionPlan, ResearchBlock } from 'clock-generator/browser';

/** The research of the pasted blueprint, which the plan's candidate does not hold, for the rows that the plan keeps */
export function researchForPlan(block: ResearchBlock, plan: RepeatedUnitConversionPlan): ResearchBlock {
    const kinds = Object.keys(plan.retained) as ConversionEntityKind[];
    const numbers = new Map(kinds.map(kind => [kind, new Map(plan.retained[kind].map(entry => [entry.sourceId ?? entry.sourceIndex + 1, entry.resultId]))]));
    return followResearch(block, (kind, id) => numbers.get(kind)?.get(id));
}

export interface ImportReduction {
    changes: { label: string; before: number; after: number }[];
    copies: number;
    target: Config['setpoint'];
}

export function importReduction(before: Config, after: Config): ImportReduction {
    return {
        changes: [
            { label: 'Machines', before: before.machines.length, after: after.machines.length },
            { label: 'Inserters', before: before.inserters.length, after: after.inserters.length },
            { label: 'Belts', before: before.belts.length, after: after.belts.length },
            { label: 'Chests', before: before.chests?.length ?? 0, after: after.chests?.length ?? 0 },
            { label: 'Drills', before: before.drills?.configs.length ?? 0, after: after.drills?.configs.length ?? 0 },
            { label: 'Copies', before: before.setpoint.copies, after: after.setpoint.copies },
        ].filter(change => change.before !== change.after),
        copies: after.setpoint.copies,
        target: after.setpoint,
    };
}

