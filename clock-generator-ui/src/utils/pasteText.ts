import { qualityLabel } from './machinePrototype';
import type { ItemRef } from 'clock-generator/light';
import type { InserterFormData } from './configForm/formData';
import { effectiveInserterStackSize } from './inserterMetadata';
import { usesAutomaticFilters, usesBlacklist } from './inserterFilters';
import { entityListLabel, nameInSentence } from './entityLabel';

/** "a", "a and b", "a, b and c" */
function joinAnd(parts: readonly string[]): string {
    return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** Ids as a player counts them: runs of three or more as "1 to 4", the rest one by one: "1 and 4" */
function idsText(ids: readonly number[]): string {
    const sorted = [...ids].sort((a, b) => a - b);
    const parts: string[] = [];
    for (let i = 0; i < sorted.length;) {
        let end = i;
        while (end + 1 < sorted.length && sorted[end + 1] === sorted[end] + 1) end++;
        if (end - i >= 2) parts.push(`${sorted[i]} to ${sorted[end]}`);
        else for (let k = i; k <= end; k++) parts.push(String(sorted[k]));
        i = end + 1;
    }
    return joinAnd(parts);
}

interface DetailedInserter extends Pick<InserterFormData, 'prototype' | 'quality' | 'stack_size' | 'filters' | 'overrides'> {
    id?: number;
    filter_mode?: string;
}
type Labeler = (id: string | ItemRef) => string;

/** What one inserter is, as a player would say it: "Legendary stack inserter, 16 items at a time, no filter" */
function inserterDescription(inserter: DetailedInserter, itemLabel: Labeler, plural: boolean): string {
    const type = inserter.prototype ?? 'stack-inserter';
    const quality = qualityLabel(inserter.quality ?? 'legendary');
    const name = nameInSentence(itemLabel(type));
    const missing = [inserter.prototype === undefined && 'type', inserter.quality === undefined && 'quality'].filter(Boolean);
    const assumed = missing.length ? ` (${missing.join(' and ')} not in the blueprint; assumed)` : '';
    const capacity = effectiveInserterStackSize(inserter);
    const capacity_text = !Number.isFinite(capacity) ? 'capacity not known for this type'
        : `${capacity} items at a time${inserter.stack_size === undefined ? ' (assumes all inserter capacity research)' : ''}`;
    const listed = inserter.filters ?? [];
    const blacklisting = usesBlacklist(inserter);
    const verb = blacklisting ? 'excludes' : listed.length === 1 ? 'filter' : 'filters';
    const filters = usesAutomaticFilters(inserter.filters) ? 'no filter'
        : `${verb} ${listed.map(id => nameInSentence(itemLabel(id))).join(', ')}`;
    const mode = inserter.overrides?.enable_control?.mode;
    const rule = mode !== undefined && mode !== 'AUTO' ? `, Enabled override ${mode}` : '';
    return `${quality} ${name}${plural ? 's' : ''}${assumed}, ${capacity_text}, ${filters}${rule}`;
}

/** The import details' inserter lines: inserters with the same settings together, "Inserters 1 to 4: ..." */
export function inserterDetailLines(inserters: readonly DetailedInserter[], itemLabel: Labeler): string[] {
    const groups = new Map<string, { ids: number[]; sample: DetailedInserter }>();
    inserters.forEach((inserter, index) => {
        const key = inserterDescription(inserter, itemLabel, false);
        const group = groups.get(key) ?? { ids: [], sample: inserter };
        group.ids.push(inserter.id ?? index + 1);
        groups.set(key, group);
    });
    return [...groups.values()].map(({ ids, sample }) =>
        `${entityListLabel('inserter', ids, idsText)}: ${inserterDescription(sample, itemLabel, ids.length > 1)}.`);
}
