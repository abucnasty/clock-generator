import type { ImportInputs } from 'clock-generator/browser';
import { isItemRef, type ItemRef } from 'clock-generator/light';
import { NOTHING, OUTPUT_END_ANSWER_TEXT, SHARING_ANSWER_TEXT } from '@/utils/blueprintPaste';
import { formatNumberText } from '@/utils/numberText';
import type { SessionRow, Stop } from '@/utils/importSessionModel';
import type { PastedBlueprint } from '@/worker/types';

/** How a value stands, in the words and marks the editor and Review all share; no probability is made up */
export type LaneState = SessionRow['source'] | 'empty' | 'pending';

export const STATE_TEXT: Record<LaneState, { mark: string; text: string }> = {
    open: { mark: '○', text: 'Open' },
    answered: { mark: '✓', text: 'Answered' },
    inferred: { mark: '✦', text: 'Inferred' },
    default: { mark: '◇', text: 'Default' },
    fixed: { mark: '🔒', text: 'Fixed' },
    empty: { mark: '—', text: 'No item' },
    pending: { mark: '…', text: 'Pending' },
    conflict: { mark: '!', text: 'Conflict' },
};

/** The arrow of a belt's heading, beside its name */
export const HEADING_ARROW: Record<string, string> = { north: '↑', east: '→', south: '↓', west: '←' };

/** The parts of one belt the editor shows one at a time, in the words of their links */
export const PART_WORDS: Record<Extract<Stop, { kind: 'belt' }>['part'], string> = {
    items: 'Items', rates: 'Export rates', sharing: 'Sharing', end: 'Output end',
};
/** The link to the items of a belt that has a supply field: they are on one screen */
export const ITEMS_AND_SUPPLY = 'Items and supply';

/** The inserters whose circuit-set filters the import read, each a filter row the user is asked to check */
export function circuitFilterRows(pasted: PastedBlueprint, filter_edits: ImportInputs['inserterFilters']) {
    const inserter_row_of = new Map(pasted.layout.inserter_lines.map(row => [row.entity_number, row.id]));
    return pasted.entities.flatMap(({ entity_number, circuit_filters }) => circuit_filters === undefined ? [] : [{
        entity: entity_number, row: inserter_row_of.get(entity_number) ?? entity_number,
        items: [...(filter_edits?.[entity_number] ?? circuit_filters)],
    }]);
}

/** A row's value in words: an item by its name, a rate a second, a sharing or output-end answer in its own words */
export function sessionValueText(row: SessionRow, itemLabel: (item: ItemRef) => string): string {
    const value = row.value;
    if (value === undefined) return '';
    if (value === null) return row.kind === 'lane-item' ? NOTHING : 'No item';
    if (isItemRef(value)) return itemLabel(value);
    if (typeof value === 'number') return `${formatNumberText(value, { max_decimals: 2 })} a second`;
    if (row.kind === 'lane-sharing' && (value === 'shared' || value === 'per_copy')) return SHARING_ANSWER_TEXT[value];
    if (row.kind === 'output-end' && (value === 'drain' || value === 'shut')) return OUTPUT_END_ANSWER_TEXT[value];
    const rate = Number(value);
    return Number.isFinite(rate) ? `${formatNumberText(rate, { max_decimals: 2 })} a second` : value;
}

/** The text of a row's value where it is a word answer, else undefined: an item is never a word */
export function wordValue(value: SessionRow['value'] | SessionRow['override']): string | undefined {
    return value === undefined || value === null || isItemRef(value) ? undefined : String(value);
}
