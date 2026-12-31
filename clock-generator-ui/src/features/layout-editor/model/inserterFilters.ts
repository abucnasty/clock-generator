import {
    editInOneStep,
    inserterFilterRowStanding,
    sameItem,
    setEntityAdditions,
    setValues,
    type EntityValues,
    type InserterFilterRowReason,
    type ItemRef,
    type LayoutEdit,
} from 'clock-generator/light';
import type { LayoutBuild } from 'clock-generator/browser';
import { recordsIn, type StatedRecord } from './statements';

/** All supported inserter prototypes have 5 filter slots. */
export const MAX_INSERTER_FILTERS = 5;

/** One counting filter row of an inserter, with its exact 0-based place in `record.filters` and stored `index`. */
export interface CountedInserterFilterRow {
    place: number;
    index: number;
    item: ItemRef;
}

/** One non-counting filter row of an inserter, with its exact 0-based place, stored values, and engine reason. */
export interface IgnoredInserterFilterRow {
    place: number;
    index: number;
    item: string | null;
    quality: string;
    comparator: string;
    reason: InserterFilterRowReason;
    /** True when the engine rule classifies this row as stopping the clock (`blocks`). */
    blocks: boolean;
}

/** Blueprint filter rows of an inserter as the engine classifies them, sorted by stored `index` like `resolveInserterFilters`. */
export interface InserterFilterRows {
    use_filters: boolean;
    counted: readonly CountedInserterFilterRow[];
    /** Rows that stop the clock (`standing.kind === 'blocks'`). */
    blocking: readonly IgnoredInserterFilterRow[];
    /** Rows that only do not count (`standing.kind === 'ignored'`). */
    ignored: readonly IgnoredInserterFilterRow[];
}

export interface InserterFilterTarget {
    entity_number: number;
    label: string | null;
}

export type InserterFilterOp =
    | { kind: 'add'; item: ItemRef }
    | { kind: 'replace'; place: number; item: ItemRef }
    | { kind: 'replace_item'; item: ItemRef; occurrence: number; next: ItemRef }
    | { kind: 'replace_counted'; items: readonly ItemRef[] }
    | { kind: 'remove'; place: number }
    | { kind: 'remove_item'; item: ItemRef; occurrence: number }
    | { kind: 'clear_all' };

type FilterRow = Record<string, unknown> & { index?: number; name?: string; quality?: string; comparator?: string };

const recordOf = (build: LayoutBuild, entity_number: number): StatedRecord | undefined =>
    recordsIn(build).find(record => record.entity_number === entity_number);

const makeRow = (index: number, item: ItemRef): FilterRow => ({
    index,
    name: item.name,
    quality: item.quality,
    comparator: '=',
});

const labelOfTarget = ({ entity_number, label }: InserterFilterTarget): string =>
    label ?? `Inserter ${entity_number}`;

interface FullTarget {
    target: InserterFilterTarget;
    needed: number;
    available: number;
}

const fullReason = (entries: readonly FullTarget[]): string => {
    const labels = entries.map(entry => labelOfTarget(entry.target));
    const single = entries[0];
    if (entries.length === 1) {
        return single.available === 0
            ? `${labels[0]} has no free filter slot (${MAX_INSERTER_FILTERS} of ${MAX_INSERTER_FILTERS} used). Remove a filter first.`
            : `${labels[0]} does not have enough free filter slots (${single.needed} needed, ${single.available} available). Remove a row first.`;
    }
    const joined = labels.length === 2
        ? `${labels[0]} and ${labels[1]}`
        : `${labels.slice(0, -1).join(', ')}, and ${labels[labels.length - 1]}`;
    return `${joined} do not have enough free filter slots (${MAX_INSERTER_FILTERS} total). Remove a filter first.`;
};

function lowestFreeIndex(rows: readonly FilterRow[]): number | null {
    if (rows.length >= MAX_INSERTER_FILTERS) return null;
    const used = new Set(rows.map(row => row.index));
    for (let index = 1; index <= MAX_INSERTER_FILTERS; index++) {
        if (!used.has(index)) return index;
    }
    return null;
}

function sortedWithPlace(filters: readonly FilterRow[]): { row: FilterRow; place: number }[] {
    return filters
        .map((row, place) => ({ row, place }))
        .sort((a, b) => (a.row.index ?? 0) - (b.row.index ?? 0));
}

/** Reads an inserter's active blueprint filter rows using the shared engine rule, keeping each row's exact 0-based `place`. */
export function inserterFilterRowsOf(build: LayoutBuild, entity_number: number): InserterFilterRows {
    const record = recordOf(build, entity_number);
    if (record === undefined || record.use_filters !== true) {
        return { use_filters: false, counted: [], blocking: [], ignored: [] };
    }
    const counted: CountedInserterFilterRow[] = [];
    const blocking: IgnoredInserterFilterRow[] = [];
    const ignored: IgnoredInserterFilterRow[] = [];
    for (const { row, place } of sortedWithPlace(record.filters ?? [])) {
        const standing = inserterFilterRowStanding({ item: row.name, quality: row.quality, comparator: row.comparator });
        const index = row.index ?? 0;
        if (standing.kind === 'counts') {
            counted.push({ place, index, item: standing.item });
        } else {
            const entry: IgnoredInserterFilterRow = {
                place,
                index,
                item: typeof row.name === 'string' && row.name !== '' ? row.name : null,
                quality: row.quality ?? 'normal',
                comparator: row.comparator ?? '=',
                reason: standing.reason,
                blocks: standing.kind === 'blocks',
            };
            if (standing.kind === 'blocks') blocking.push(entry);
            else ignored.push(entry);
        }
    }
    return { use_filters: true, counted, blocking, ignored };
}

export type CircuitFilterSource = 'answer' | 'blueprint' | 'inferred' | 'empty';

/**
 * Described filter state for a single circuit-set inserter:
 * - answer if one is stored (including `[]`)
 * - else counting blueprint rows
 * - else with Allow list, the inferred items
 * - else empty (`[]`)
 */
export interface CircuitFilterState {
    shown: readonly ItemRef[];
    source: CircuitFilterSource;
    has_answer: boolean;
    max_slots: number;
    can_clear: boolean;
    can_restore_blueprint: boolean;
    mode: 'whitelist' | 'blacklist';
    blocking: readonly IgnoredInserterFilterRow[];
    ignored: readonly IgnoredInserterFilterRow[];
}

export type CircuitFilterAction =
    | { kind: 'set'; slot: number; item: ItemRef }
    | { kind: 'remove'; slot: number }
    | { kind: 'clear' }
    | { kind: 'restore_blueprint' };

/** Reads the complete display/edit state for a circuit-set inserter without mixing in ordinary-row rules. */
export function circuitFilterStateOf(
    build: LayoutBuild,
    entity_number: number,
    inferred: readonly ItemRef[],
): CircuitFilterState {
    const record = recordOf(build, entity_number);
    const mode: 'whitelist' | 'blacklist' = record?.filter_mode === 'blacklist' ? 'blacklist' : 'whitelist';
    const has_answer = Array.isArray(record?.circuit_set?.filters);
    if (has_answer) {
        const answer = record!.circuit_set!.filters as readonly ItemRef[];
        return {
            shown: answer,
            source: 'answer',
            has_answer: true,
            max_slots: MAX_INSERTER_FILTERS,
            can_clear: answer.length > 0,
            can_restore_blueprint: true,
            mode,
            blocking: [],
            ignored: [],
        };
    }
    const rows = inserterFilterRowsOf(build, entity_number);
    const has_counted = rows.counted.length > 0;
    const shown: readonly ItemRef[] = has_counted
        ? rows.counted.map(row => row.item)
        : mode === 'whitelist' && inferred.length > 0
            ? inferred
            : [];
    const source: CircuitFilterSource = has_counted
        ? 'blueprint'
        : shown.length > 0
            ? 'inferred'
            : 'empty';
    return {
        shown,
        source,
        has_answer: false,
        max_slots: MAX_INSERTER_FILTERS,
        can_clear: true,
        can_restore_blueprint: false,
        mode,
        blocking: rows.blocking,
        ignored: rows.ignored,
    };
}

const sameItemList = (a: readonly ItemRef[], b: readonly ItemRef[]): boolean =>
    a.length === b.length && a.every((item, i) => sameItem(item, b[i]));

function applyCircuitAction(
    state: CircuitFilterState,
    action: CircuitFilterAction,
): { answer: ItemRef[] | undefined } | { full: true; needed: number; available: number } | { noop: true } {
    if (action.kind === 'restore_blueprint') {
        return state.has_answer ? { answer: undefined } : { noop: true };
    }
    let next: ItemRef[];
    if (action.kind === 'clear') {
        next = [];
    } else if (action.kind === 'set') {
        next = [...state.shown];
        next[Math.min(Math.max(action.slot, 0), next.length)] = action.item;
    } else {
        if (action.slot < 0 || action.slot >= state.shown.length) return { noop: true };
        next = state.shown.filter((_, i) => i !== action.slot);
    }
    if (next.length > MAX_INSERTER_FILTERS) {
        return { full: true, needed: next.length, available: MAX_INSERTER_FILTERS };
    }
    if (state.has_answer && sameItemList(state.shown, next)) {
        return { noop: true };
    }
    return { answer: next };
}

/**
 * Pure edit for a single circuit-set inserter. Writes only `circuit_set.filters` (never touches
 * blueprint `use_filters`, `filters`, or `filter_mode`). Refuses lists longer than 5 items.
 */
export function editCircuitFilter(
    target: InserterFilterTarget,
    action: CircuitFilterAction,
    inferred: readonly ItemRef[],
): LayoutEdit {
    return (build, data, placed) => {
        const state = circuitFilterStateOf(build, target.entity_number, inferred);
        const outcome = applyCircuitAction(state, action);
        if ('noop' in outcome) return { kind: 'edited', build, placed: [], belt_notices: [] };
        if ('full' in outcome) {
            return {
                kind: 'refused',
                code: 'wrong-value',
                entities: [target.entity_number],
                reason: fullReason([{ target, needed: outcome.needed, available: outcome.available }]),
            };
        }
        return setEntityAdditions([target.entity_number], { filters: outcome.answer })(build, data, placed);
    };
}

/**
 * Described view for the inserter filter slot bar (single circuit, single ordinary, or multi-selection).
 * The component renders these fields directly without branching on circuit vs ordinary in its handlers.
 */
export interface InserterFilterView {
    /** Passed to `FilterSlotSelector` `filters` (`undefined` when automatic/inferred). */
    filters: ItemRef[] | undefined;
    /** Passed to `FilterSlotSelector` `inferred_filters`. */
    inferred_filters: ItemRef[];
    /** Passed to `FilterSlotSelector` `max_slots`. */
    max_slots: number;
    /** Whether the `Clear filters` / `Use automatic filters` button is offered. */
    can_clear: boolean;
    /** Whether the `Use blueprint filters` button is offered. */
    can_restore_blueprint: boolean;
    /** Whether a single circuit-set inserter has a stored answer. */
    circuit_has_answer: boolean;
    /** Action to run when the user chooses or replaces an item at `slot`. */
    onSet: (slot: number, item: ItemRef) => LayoutEdit | null;
    /** Action to run when the user clears/removes `slot`. */
    onRemove: (slot: number) => LayoutEdit | null;
    /** Action to run when the user clicks `Clear filters` / `Use automatic filters`. */
    onClear: () => LayoutEdit | null;
}

/** Builds the complete described state and handlers for a single circuit-set inserter. */
export function singleCircuitFilterViewOf(
    build: LayoutBuild,
    target: InserterFilterTarget,
    inferred: readonly ItemRef[],
): InserterFilterView {
    const state = circuitFilterStateOf(build, target.entity_number, inferred);
    return {
        filters: state.source === 'inferred' ? undefined : [...state.shown],
        inferred_filters: state.source === 'inferred' ? [...state.shown] : [],
        max_slots: state.max_slots,
        can_clear: state.can_clear,
        can_restore_blueprint: state.can_restore_blueprint,
        circuit_has_answer: state.has_answer,
        onSet: (slot, item) => editCircuitFilter(target, { kind: 'set', slot, item }, inferred),
        onRemove: slot => editCircuitFilter(target, { kind: 'remove', slot }, inferred),
        onClear: () => editCircuitFilter(target, { kind: 'clear' }, inferred),
    };
}

function countedPlaceForItem(filters: readonly FilterRow[], item: ItemRef, occurrence: number): number | null {
    let seen = 0;
    for (const { row, place } of sortedWithPlace(filters)) {
        const standing = inserterFilterRowStanding({ item: row.name, quality: row.quality, comparator: row.comparator });
        if (standing.kind === 'counts' && sameItem(standing.item, item)) {
            if (seen === occurrence) return place;
            seen += 1;
        }
    }
    return null;
}

const afterRemoval = (next: readonly FilterRow[]): EntityValues =>
    next.length === 0
        ? { use_filters: undefined, filters: undefined, filter_mode: undefined }
        : { use_filters: true, filters: next };

const sameRowValues = (row: FilterRow, item: ItemRef): boolean =>
    row.name === item.name && (row.quality ?? 'normal') === item.quality && (row.comparator ?? '=') === '=';

const sameRowList = (a: readonly FilterRow[], b: readonly FilterRow[]): boolean =>
    a.length === b.length && a.every((row, i) =>
        row.index === b[i].index
        && row.name === b[i].name
        && row.quality === b[i].quality
        && row.comparator === b[i].comparator,
    );

function applyOrdinary(
    record: StatedRecord,
    op: InserterFilterOp,
): { values: EntityValues } | { full: true; needed: number; available: number } | { noop: true } {
    if (op.kind === 'clear_all') {
        if (record.use_filters === undefined && record.filters === undefined && record.filter_mode === undefined) {
            return { noop: true };
        }
        return { values: { use_filters: undefined, filters: undefined, filter_mode: undefined } };
    }
    // Rows stored while `use_filters` is off are not in force: adding or replacing replaces them.
    if (record.use_filters !== true) {
        if (op.kind === 'add') return { values: { use_filters: true, filters: [makeRow(1, op.item)] } };
        if (op.kind === 'replace_counted') {
            if (op.items.length === 0) return { noop: true };
            if (op.items.length > MAX_INSERTER_FILTERS) {
                return { full: true, needed: op.items.length, available: MAX_INSERTER_FILTERS };
            }
            return { values: { use_filters: true, filters: op.items.map((item, at) => makeRow(at + 1, item)) } };
        }
        return { noop: true };
    }

    const prev = (record.filters ?? []) as readonly FilterRow[];
    switch (op.kind) {
        case 'add': {
            const index = lowestFreeIndex(prev);
            if (index === null) return { full: true, needed: 1, available: 0 };
            return { values: { use_filters: true, filters: [...prev, makeRow(index, op.item)] } };
        }
        case 'replace': {
            if (op.place < 0 || op.place >= prev.length) return { noop: true };
            if (sameRowValues(prev[op.place], op.item)) return { noop: true };
            const next = prev.map((row, place) =>
                place === op.place ? { ...row, name: op.item.name, quality: op.item.quality, comparator: '=' } : row,
            );
            return { values: { use_filters: true, filters: next } };
        }
        case 'replace_item': {
            const target_place = countedPlaceForItem(prev, op.item, op.occurrence);
            if (target_place === null) return { noop: true };
            if (sameRowValues(prev[target_place], op.next)) return { noop: true };
            const next = prev.map((row, place) =>
                place === target_place ? { ...row, name: op.next.name, quality: op.next.quality, comparator: '=' } : row,
            );
            return { values: { use_filters: true, filters: next } };
        }
        case 'remove': {
            if (op.place < 0 || op.place >= prev.length) return { noop: true };
            return { values: afterRemoval(prev.filter((_, place) => place !== op.place)) };
        }
        case 'remove_item': {
            const target_place = countedPlaceForItem(prev, op.item, op.occurrence);
            if (target_place === null) return { noop: true };
            return { values: afterRemoval(prev.filter((_, place) => place !== target_place)) };
        }
        case 'replace_counted': {
            const counted_places = sortedWithPlace(prev)
                .filter(({ row }) => inserterFilterRowStanding({ item: row.name, quality: row.quality, comparator: row.comparator }).kind === 'counts')
                .map(({ place }) => place);
            if (counted_places.length === 0 && op.items.length === 0) return { noop: true };
            const non_counting_count = prev.length - counted_places.length;
            const available = Math.max(0, MAX_INSERTER_FILTERS - non_counting_count);
            if (op.items.length > available) return { full: true, needed: op.items.length, available };
            const drop_places = new Set(counted_places.slice(op.items.length));
            const replace_by_place = new Map<number, ItemRef>();
            for (let i = 0; i < Math.min(counted_places.length, op.items.length); i++) {
                replace_by_place.set(counted_places[i], op.items[i]);
            }
            const next: FilterRow[] = [];
            prev.forEach((row, place) => {
                if (drop_places.has(place)) return;
                const replacement = replace_by_place.get(place);
                next.push(replacement !== undefined
                    ? { ...row, name: replacement.name, quality: replacement.quality, comparator: '=' }
                    : row);
            });
            for (let i = counted_places.length; i < op.items.length; i++) {
                const index = lowestFreeIndex(next);
                if (index === null) return { full: true, needed: op.items.length, available };
                next.push(makeRow(index, op.items[i]));
            }
            if (sameRowList(prev, next)) return { noop: true };
            return { values: afterRemoval(next) };
        }
    }
}

function applyCircuitItems(current: readonly ItemRef[], op: InserterFilterOp): ItemRef[] {
    switch (op.kind) {
        case 'add':
            return [...current, op.item];
        case 'replace_item': {
            let seen = 0;
            return current.map(entry => {
                if (!sameItem(entry, op.item)) return entry;
                const match = seen === op.occurrence;
                seen += 1;
                return match ? op.next : entry;
            });
        }
        case 'remove_item': {
            let seen = 0;
            return current.filter(entry => {
                if (!sameItem(entry, op.item)) return true;
                const match = seen === op.occurrence;
                seen += 1;
                return !match;
            });
        }
        case 'replace_counted':
            return [...op.items];
        case 'clear_all':
            return [];
        case 'replace':
        case 'remove':
            return [...current];
    }
}

/**
 * Edits blueprint filter rows for ordinary inserters and whole-list `circuit_set.filters` for circuit-set
 * inserters in one Undo step. Refuses the entire edit if any ordinary inserter lacks a free filter slot.
 */
export function editInserterFilterRows(
    targets: readonly InserterFilterTarget[],
    circuit_filters: ReadonlyMap<number, boolean>,
    op: InserterFilterOp,
): LayoutEdit {
    return (build, data, placed) => {
        const full_targets: FullTarget[] = [];
        const ordinary_groups = new Map<string, { numbers: number[]; values: EntityValues }>();
        const circuit_groups = new Map<string, { numbers: number[]; filters: ItemRef[] }>();

        for (const target of targets) {
            const record = recordOf(build, target.entity_number);
            if (record === undefined) {
                const key = '{}';
                const group = ordinary_groups.get(key) ?? { numbers: [], values: {} };
                group.numbers.push(target.entity_number);
                ordinary_groups.set(key, group);
                continue;
            }
            if (circuit_filters.has(target.entity_number)) {
                const has_answer = Array.isArray(record.circuit_set?.filters);
                const current = has_answer
                    ? record.circuit_set!.filters!
                    : inserterFilterRowsOf(build, target.entity_number).counted.map(row => row.item);
                const next = applyCircuitItems(current, op);
                if (next.length > MAX_INSERTER_FILTERS) {
                    full_targets.push({ target, needed: next.length, available: MAX_INSERTER_FILTERS });
                    continue;
                }
                if (has_answer && current.length === next.length && current.every((item, i) => sameItem(item, next[i]))) {
                    continue;
                }
                const key = JSON.stringify(next);
                const group = circuit_groups.get(key) ?? { numbers: [], filters: next };
                group.numbers.push(target.entity_number);
                circuit_groups.set(key, group);
                continue;
            }
            const outcome = applyOrdinary(record, op);
            if ('full' in outcome) {
                full_targets.push({ target, needed: outcome.needed, available: outcome.available });
            } else if (!('noop' in outcome)) {
                const key = JSON.stringify(outcome.values, (_, value: unknown) => value === undefined ? null : value);
                const group = ordinary_groups.get(key) ?? { numbers: [], values: outcome.values };
                group.numbers.push(target.entity_number);
                ordinary_groups.set(key, group);
            }
        }

        if (full_targets.length > 0) {
            return {
                kind: 'refused',
                code: 'wrong-value',
                entities: full_targets.map(entry => entry.target.entity_number),
                reason: fullReason(full_targets),
            };
        }

        const edits: LayoutEdit[] = [
            ...[...ordinary_groups.values()].map(({ numbers, values }) => setValues(numbers, values)),
            ...[...circuit_groups.values()].map(({ numbers, filters }) => setEntityAdditions(numbers, { filters })),
        ];
        if (edits.length === 0) return { kind: 'edited', build, placed: [], belt_notices: [] };
        return (edits.length === 1 ? edits[0] : editInOneStep(edits))(build, data, placed);
    };
}
