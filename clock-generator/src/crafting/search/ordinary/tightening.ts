import type { SerializableClockWindows } from '../../clock';
import { costKey } from '../../rank';
import { applyTighteningEdit, MAX_TIGHTEN_CONFIRMS, type TighteningGroupProposal } from '../../tighten-verified-clock-proposals';

/** Both arguments are rounded cost keys, including at the long-run cutoff. */
export type KeepTightening = (candidate: number, incumbent: number) => boolean;

export const ordinaryTightening: KeepTightening = (candidate, incumbent) => !(candidate >= incumbent);

export function tighteningScreen(below: number, keep: KeepTightening) {
    return {
        screen: "tightening" as const,
        discardAfterLongRun: (wakeups: number) => !keep(costKey({ wake_ups_per_minute: wakeups }), below),
    };
}

/**
 * Try whole-clock and whole-group edits before ungrouping the groups that did not improve. When that leaves wake-ups and two or
 * more groups have late openings, sweep again from the selected clock with the late openings first.
 */
export function screenTightening(baseline: SerializableClockWindows, groups: readonly TighteningGroupProposal[],
    baseline_cost: number, screen: (windows: SerializableClockWindows, below: number) => number | null,
    keep: KeepTightening = ordinaryTightening): SerializableClockWindows[] {
    const branch = (batch: readonly TighteningGroupProposal[], usual: boolean) => {
        let best = baseline;
        let cost = baseline_cost;
        const checkpoints: { windows: SerializableClockWindows; cost: number }[] = [];
        let first_single: SerializableClockWindows | undefined;
        const seen = new Set<string>();
        const tryGroups = (edits: readonly TighteningGroupProposal[], depth: number): boolean => {
            const candidate = applyTighteningEdit(best, edits, depth);
            const key = JSON.stringify(candidate);
            if (seen.has(key)) return false;
            seen.add(key);
            const found = screen(candidate, cost);
            if (found === null || !keep(found, cost)) return false;
            best = candidate;
            cost = found;
            checkpoints.push({ windows: candidate, cost });
            if (edits.length === 1) first_single ??= candidate;
            return true;
        };
        const sweep = (edits: readonly TighteningGroupProposal[], continue_after_improvement: boolean) => {
            const improved = new Set<TighteningGroupProposal>();
            const depths = Math.max(0, ...edits.map(group => group.cands.length));
            for (let depth = 0; depth < depths && cost > 0; depth++) {
                for (const group of edits) {
                    if (cost === 0) break;
                    if (group.cands.length > depth && (continue_after_improvement || !improved.has(group)) && tryGroups([group], depth)) {
                        improved.add(group);
                    }
                }
            }
            return improved;
        };
        let joint: (typeof checkpoints)[number] | undefined;
        if (usual && batch.length > 1 && batch.every(group => group.cands.length > 0) && tryGroups(batch, 0)) {
            // Keep independent edits available for confirmation even when the combined edit screens well.
            joint = checkpoints.pop();
            best = baseline;
            cost = baseline_cost;
        }
        const improved = sweep(batch, true);
        if (usual) {
            // Per-window edits first; a group's per-inserter edits only where neither its whole-group nor a per-window edit improved.
            const pending = batch.filter(group => !improved.has(group));
            const window_wins = sweep(pending.flatMap(group =>
                group.fallback?.filter(it => it.replace !== undefined && !it.after_usual) ?? []), false);
            const remaining = pending.filter(group => !group.fallback?.some(it => window_wins.has(it)));
            const repeat_wins = sweep(remaining.flatMap(group => group.fallback?.filter(it => it.after_usual) ?? []), false);
            sweep(remaining.flatMap(group => group.fallback?.some(it => repeat_wins.has(it))
                ? [] : group.fallback?.filter(it => it.replace === undefined) ?? []), false);
        }
        return { cost, checkpoints, first_single, joint };
    };
    const usual = branch(groups, true);
    const late = groups.filter(group => group.late_open_cands !== undefined && group.late_open_cands.length > 0);
    if (usual.cost === 0 || late.length < 2) {
        const ranked = usual.checkpoints.slice(-2).reverse();
        if (usual.joint !== undefined) ranked.push(usual.joint);
        ranked.sort((a, b) => a.cost - b.cost);
        return [...new Set([ranked[0]?.windows, ranked[1]?.windows, usual.first_single ?? usual.joint?.windows])]
            .filter(checkpoint => checkpoint !== undefined);
    }
    const found = [...usual.checkpoints, ...(usual.joint === undefined ? [] : [usual.joint]),
        ...branch([...late.map(group => ({ ids: group.ids, cands: group.late_open_cands! })),
            ...groups.map(group => ({ ids: group.ids, cands: group.cands }))], false).checkpoints];
    const cheapest = new Map<string, (typeof found)[number]>();
    for (const checkpoint of found) {
        const key = JSON.stringify(checkpoint.windows);
        const known = cheapest.get(key);
        if (known === undefined || checkpoint.cost < known.cost) cheapest.set(key, checkpoint);
    }
    const ranked = [...cheapest.values()].sort((a, b) => a.cost - b.cost);
    return [...new Set([ranked[0]?.windows, ranked[1]?.windows, usual.first_single ?? usual.joint?.windows, ranked[2]?.windows])]
        .filter(checkpoint => checkpoint !== undefined).slice(0, MAX_TIGHTEN_CONFIRMS);
}
