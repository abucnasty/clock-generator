import { endpointEditProblem } from '@/utils/inserterMetadata';
import type { ConfigFormData, InserterFormData } from '@/utils/configForm/formData';
import { enableControlOverrideChanged } from '@/utils/enableControlDraft';
import { applyFields } from '../applyFields';

/**
 * Source of truth for single and bulk inserter edits. Apply only supplied settings to the current row,
 * including nested overrides. Omitted fields keep their values and explicit clears remove a setting.
 */
function applyInserterEdit(ins: InserterFormData, { overrides: rules, ...updates }: Partial<InserterFormData>): InserterFormData {
    const endpoint = <E extends { type: InserterFormData['source']['type']; id: number }>(before: E, after: E | undefined, side: 'source' | 'sink'): E => {
        if (after === undefined) return before;
        // Source updates are complete endpoints: withNearLane deliberately removes the optional key for Not set.
        // No-op pickers/connections use endpointUpdate and send no replacement at all.
        if (before.type === after.type && before.id === after.id) return after;
        return endpointEditProblem(ins, side, after) === null ? after : before;
    };
    const next = applyFields(ins, { ...updates, id: ins.id, _uuid: ins._uuid, source: endpoint(ins.source, updates.source, 'source'),
        // Imported drop geometry is read-only, including attempts to clear it on the same route.
        sink: ins.sink.drop !== undefined ? ins.sink : endpoint(ins.sink, updates.sink, 'sink') });
    if (rules) {
        const overrides = applyFields(ins.overrides ?? {}, rules);
        // The row's own windows saved again keep the captured settings that the rule form has no field for.
        const current = ins.overrides?.enable_control;
        if (current?.mode === 'CLOCKED' && !enableControlOverrideChanged(overrides.enable_control, current)) overrides.enable_control = current;
        if (Object.values(overrides).some(value => value !== undefined)) next.overrides = overrides;
        else delete next.overrides;
    }
    // After Automatic, the next hand-picked filters must not inherit a captured blacklist.
    if ('filters' in updates && !updates.filters?.length) delete next.filter_mode;
    return next;
}

export function updateInserter(prev: ConfigFormData, index: number, updates: Partial<InserterFormData>): ConfigFormData {
    return { ...prev, inserters: prev.inserters.map((ins, i) => i === index ? applyInserterEdit(ins, updates) : ins) };
}

/** One bulk edit; each row keeps its own fields and non-rule overrides. */
export function updateInserters(prev: ConfigFormData, uuids: readonly string[], updates: Partial<InserterFormData>): ConfigFormData {
    if (uuids.length === 0) return prev;
    const selected = new Set(uuids);
    return {
        ...prev,
        inserters: prev.inserters.map(ins => selected.has(ins._uuid) ? applyInserterEdit(ins, updates) : ins),
    };
}
