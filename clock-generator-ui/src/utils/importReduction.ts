import type { Config, RepeatedUnitConversionPlan, ResearchBlock, RetainedConversionEntity } from 'clock-generator/browser';

/** Keep research attached to the original retained entity, then write the candidate's new id. */
export function researchForPlan(block: ResearchBlock, plan: RepeatedUnitConversionPlan): ResearchBlock {
    const mapped = <T extends { id: number }>(rows: readonly T[], retained: readonly RetainedConversionEntity[]): T[] => {
        const by_id = new Map(rows.map(row => [row.id, row]));
        return retained.flatMap(entry => {
            const source = by_id.get(entry.source_id ?? entry.source_index + 1);
            return source ? [{ ...source, id: entry.result_id }] : [];
        });
    };
    return { ...block, base: {
        machines: mapped(block.base.machines, plan.retained.machines),
        drills: mapped(block.base.drills, plan.retained.drills),
        silos: mapped(block.base.silos, plan.retained.chests),
        inserters: mapped(block.base.inserters, plan.retained.inserters),
        belts: mapped(block.base.belts, plan.retained.belts),
    } };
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

