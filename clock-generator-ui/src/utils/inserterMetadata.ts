import { sentenceStart } from './entityLabel';
import { qualityLabel } from './machinePrototype';
import type { InserterFormData } from './configForm/formData';
import { reachOf } from './layoutSizes';

/** Capacities of the supported prototypes with all research; checked against the engine's game data in tests. */
const CAPACITY: Record<string, number> = {
    'stack-inserter': 16,
    'bulk-inserter': 12,
    'fast-inserter': 4,
    'long-handed-inserter': 4,
    inserter: 4,
};

/** The kinds an inserter's Type offers, in the order of the game's crafting menu */
export const INSERTER_KINDS = ['inserter', 'long-handed-inserter', 'fast-inserter', 'bulk-inserter', 'stack-inserter'] as const;

/** A row whose place in the world was captured: its position, or a drop position on a belt */
function hasCapturedGeometry(inserter: Pick<InserterFormData, 'position' | 'source' | 'sink'>): boolean {
    return inserter.position !== undefined || inserter.sink.drop !== undefined || ('drop' in inserter.source && inserter.source.drop !== undefined);
}

/** A kind of another reach than the row's on captured geometry (INS-8); `undefined` is Automatic, which is the stack inserter */
export function reachChangeBlocked(inserter: Pick<InserterFormData, 'prototype' | 'position' | 'source' | 'sink'>, prototype: string | undefined): boolean {
    if (!hasCapturedGeometry(inserter)) return false;
    const [from, to] = [reachOf(inserter.prototype ?? 'stack-inserter'), reachOf(prototype ?? 'stack-inserter')];
    return from.pickup !== to.pickup || from.drop !== to.drop;
}

export const REACH_FIXED_NOTE = 'Its reach differs from the pasted layout. Paste the blueprint again or edit the layout.';

/** Explicit overrides stay explicit. Unknown/unsupported prototypes have no assumed capacity. */
export function effectiveInserterStackSize(inserter: Pick<InserterFormData, 'prototype' | 'stack_size'>): number {
    return inserter.stack_size ?? CAPACITY[inserter.prototype ?? 'stack-inserter'] ?? Number.NaN;
}

/** Read-only timing labels; omission uses the engine's Stack/Legendary fallbacks. */
export function inserterTimingLabels(inserter: { prototype?: string; quality?: string },
    itemLabel: (id: string) => string): { type: string; quality: string } {
    const prototype = inserter.prototype ?? 'stack-inserter';
    const name = itemLabel(prototype);
    const type = name === prototype ? sentenceStart(prototype.replace(/-inserter$/, ' inserter')) : name;
    return { type, quality: `${qualityLabel(inserter.quality ?? 'legendary')} quality` };
}

/** Inserter `id` of a list: the row whose id it is, else the row at its place where ids were left out (`id ?? index + 1`) */
export function inserterNumbered<T extends { id?: number }>(rows: readonly T[] | undefined, id: number): T | undefined {
    return rows?.find((row, index) => (row.id ?? index + 1) === id);
}

export const INSERTER_TIMING_ASSUMPTION = 'When missing, type defaults to Stack inserter and quality to Legendary.';
