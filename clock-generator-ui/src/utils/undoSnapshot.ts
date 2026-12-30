import { canonicalRate, ChestType, type ItemRef, entityLabel, type LabelKind } from 'clock-generator/light';
import { selectionLabel } from './bulkEdit';
import { itemTitle } from './buildLibrary';
import { removeEntity, reorderEntity } from './configForm/rowEdits';
import { CHEST_TYPE_LABELS, type ConfigFormData, type EntityKind } from './configForm/formData';
import { chestLabel, entityListLabel, idList, nameInSentence, PLURAL_LABELS } from './entityLabel';
import { isFluidSetpoint } from './fluids';
import type { MessageInput } from './messages';
import type { ExampleBuild } from './exampleBuilds';

// Every text of the Undo messages, so that the copy changes in one place. An Undo message has no timer: it stays until
// the build is edited, another action offers Undo, or it is closed. The notice after it has one.
const UNDO_NOTICE_DURATION_MS = 8_000;
const UNDO_LABEL = 'Undo';
export const UNDO_RESET_MESSAGE = 'Configuration reset.';
export const UNDO_EMPTY_LAYOUT_MESSAGE = 'Empty layout opened.';
export const UNDO_IMPORT_MESSAGE = 'Configuration file opened.';
/** Read out when an editing dialog opening takes the offer away */
export const UNDO_WITHDRAWN_MESSAGE = 'Undo is no longer offered.';
/** Read out after an Undo message: the key that undoes too, on a Mac and elsewhere */
export const UNDO_KEY_HINT = { mac: 'Or press Cmd+Z to undo.', other: 'Or press Ctrl+Z to undo.' };
/** The same keys, for the Undo button's `aria-keyshortcuts` */
const UNDO_KEY_SHORTCUTS = 'Control+Z Meta+Z';

const KINDS: Record<EntityKind, LabelKind> = {
    machines: 'machine',
    inserters: 'inserter',
    belts: 'belt',
    chests: 'chest',
    drills: 'drill',
};

/** The name of one row of the form: "Machine 2", and a chest by what it is, "Car 1" */
function rowLabel(kind: EntityKind, row: { id: number; type?: unknown }): string {
    return kind === 'chests' ? chestLabel(row as { id: number; type?: ChestType }) : entityLabel(KINDS[kind], row.id);
}

/**
 * What one Undo message is about. `before` is the form when it was made; `snapshot` is that form when the message
 * offers Undo, and null when it does not (before the saved build is loaded, or the notice after an Undo). `settled`
 * records that the action has been observed, even if another build has identical values.
 */
export interface UndoEntry {
    id: number;
    message: string;
    before: ConfigFormData;
    snapshot: ConfigFormData | null;
    settled: boolean;
}

export function createUndoEntry(id: number, message: string, before: ConfigFormData, can_undo: boolean): UndoEntry {
    return { id, message, before, settled: false, snapshot: can_undo ? before : null };
}

/** Equal by value: a field that commits on blur may give a new object with the same values */
export function sameForm(a: ConfigFormData, b: ConfigFormData): boolean {
    // the rows of a build saved as its blueprint follow from it, and can still be on their way
    if (a._layout !== undefined || b._layout !== undefined) {
        return a._layout?.build === b._layout?.build || JSON.stringify(a._layout?.build) === JSON.stringify(b._layout?.build);
    }
    return a === b || JSON.stringify(canonicalRate(a)) === JSON.stringify(canonicalRate(b));
}

/**
 * The message of an entry: with Undo and no timer while it offers Undo, or a notice for 8 seconds. Its hint names the
 * Undo key; `onClose` hears when it goes, and `returnFocus` says where focus goes from inside it.
 */
export function undoMessageInput(
    entry: UndoEntry,
    { hint, onUndo, onClose, returnFocus }: { hint: string; onUndo: () => void; onClose: () => void; returnFocus: () => HTMLElement | null },
): MessageInput {
    const can_undo = entry.snapshot !== null;
    return {
        severity: 'info',
        text: entry.message,
        duration_ms: can_undo ? null : UNDO_NOTICE_DURATION_MS,
        action: can_undo ? { label: UNDO_LABEL, onClick: onUndo, key_shortcuts: UNDO_KEY_SHORTCUTS } : undefined,
        hint: can_undo ? hint : undefined,
        onClose,
        returnFocus,
    };
}

/**
 * The form an Undo puts back, and the message that follows it (none: an Undo of Import, Paste or Reset brings the
 * clocks back with the build, by its key); null for an entry without Undo
 */
export function undoOutcome(entry: UndoEntry): { form: ConfigFormData; next: UndoEntry | null } | null {
    if (entry.snapshot === null) {
        return null;
    }
    return { form: entry.snapshot, next: null };
}

const itemsOf = (form: ConfigFormData, kind: EntityKind): { id: number; _uuid: string }[] =>
    kind === 'drills' ? form.drills?.configs ?? [] : form[kind];

/** A fallback for ordinary form edits; destructive actions keep their more specific messages. */
export function describeConfigEdit(before: ConfigFormData, after: ConfigFormData): { message: string; key: string } {
    const changed = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);
    const TARGET_FIELDS = { item: 'setpoint item', items_per_second: isFluidSetpoint(after.setpoint) ? 'Fluid per Second' : 'Items per Second', copies: 'Copies', counts: 'Counts' } as const;
    for (const field of Object.keys(TARGET_FIELDS) as (keyof typeof TARGET_FIELDS)[]) {
        if (changed(canonicalRate(before).setpoint[field], canonicalRate(after).setpoint[field])) {
            return { message: `Updated ${TARGET_FIELDS[field]}.`, key: `target:${field}` };
        }
    }
    for (const kind of Object.keys(KINDS) as EntityKind[]) {
        const previous = itemsOf(before, kind);
        const next = itemsOf(after, kind);
        if (!changed(previous, next)) continue;
        const added = next.find(item => !previous.some(old => old._uuid === item._uuid));
        if (added) return { message: `Added ${rowLabel(kind, added)}.`, key: `${kind}:add` };
        const edited = next.find(item => changed(previous.find(old => old._uuid === item._uuid), item));
        if (edited) {
            return { message: `Updated ${rowLabel(kind, edited)}.`, key: `${kind}:${edited._uuid}` };
        }
        return { message: `Updated ${nameInSentence(PLURAL_LABELS[KINDS[kind]])}.`, key: kind };
    }
    return { message: 'Updated build settings.', key: 'build-settings' };
}

/** The Undo message after an example replaced the build: "Example loaded: Logistic science pack." */
export function exampleUndoMessage(example: Pick<ExampleBuild, 'item'>, name: (item: ItemRef) => string): string {
    return `Example loaded: ${itemTitle(example.item, name)}.`;
}

/** "3 machines", "1 machine" */
export const countOf = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "Inserter 3", "Inserters 1–2", "Inserters 1, 3" */
function named(kind: EntityKind, ids: number[]): string {
    return entityListLabel(KINDS[kind], ids);
}

const hasOrHave = (ids: number[]) => (ids.length === 1 ? 'has' : 'have');
const ascending = (ids: number[]) => [...ids].sort((a, b) => a - b);

/**
 * What deleting the entity at the index did, from the forms before and after it, in the form's words: which one went,
 * which of its kind were renumbered, and which inserters and drills lost what pointed at it, one sentence per kind.
 * "Deleted Machine 2. Machines 3–4 are now 2–3. Inserters 1–2 have no Source now. Drill 1 has no Target now."
 * Null when there is no entity at the index.
 */
export function describeRemoval(before: ConfigFormData, after: ConfigFormData, kind: EntityKind, index: number): string | null {
    const removed = itemsOf(before, kind)[index];
    if (!removed) {
        return null;
    }
    const sentences = [`Deleted ${rowLabel(kind, removed)}.`];

    const new_ids = new Map(itemsOf(after, kind).map((item) => [item._uuid, item.id]));
    const moved = itemsOf(before, kind).filter((item) => new_ids.has(item._uuid) && new_ids.get(item._uuid) !== item.id);
    if (moved.length > 0) {
        const to = idList(moved.map((item) => new_ids.get(item._uuid)!));
        sentences.push(`${named(kind, moved.map((item) => item.id))} ${moved.length === 1 ? 'is' : 'are'} now ${to}.`);
    }

    // the inserters and drills that pointed at something before and at nothing after, numbered as they are now
    const inserters_before = new Map(before.inserters.map((ins) => [ins._uuid, ins]));
    const lost = (end: 'source' | 'sink') => ascending(after.inserters.filter((ins) => {
        const was = inserters_before.get(ins._uuid);
        return was !== undefined && was[end].id !== 0 && ins[end].id === 0;
    }).map((ins) => ins.id));
    const ends = ([['Source', lost('source')], ['Destination', lost('sink')]] as const)
        .filter(([, ids]) => ids.length > 0)
        .map(([field, ids]) => `${named('inserters', ids)} ${hasOrHave(ids)} no ${field}`);
    if (ends.length > 0) {
        sentences.push(`${ends.join(' and ')} now.`);
    }
    const drills_before = new Map((before.drills?.configs ?? []).map((drill) => [drill._uuid, drill]));
    const unset = ascending((after.drills?.configs ?? []).filter((drill) => {
        const was = drills_before.get(drill._uuid);
        return was !== undefined && was.target.id !== 0 && drill.target.id === 0;
    }).map((drill) => drill.id));
    if (unset.length > 0) {
        sentences.push(`${named('drills', unset)} ${hasOrHave(unset)} no Target now.`);
    }
    // a machine that places its results itself, whose container went
    const machines_before = new Map(before.machines.map((machine) => [machine._uuid, machine]));
    const unset_results = ascending(after.machines.filter((machine) => {
        const was = machines_before.get(machine._uuid);
        return was?.result_target !== undefined && was.result_target.id !== 0 && machine.result_target?.id === 0;
    }).map((machine) => machine.id));
    if (unset_results.length > 0) {
        sentences.push(`${named('machines', unset_results)} ${hasOrHave(unset_results)} no Direct output target now.`);
    }
    return sentences.join(' ');
}

/** The message for deleting the entity at the index, made by the same edit the form applies; null if there is none */
export function removalMessage(form: ConfigFormData, kind: EntityKind, index: number): string | null {
    return describeRemoval(form, removeEntity(form, kind, index), kind, index);
}

/** The name of the deleted entity's delete button, which is back after an Undo, for focus to go to; null if none */
export function removedDeleteLabel(form: ConfigFormData, kind: EntityKind, index: number): string | null {
    const removed = itemsOf(form, kind)[index];
    return removed ? `Delete ${rowLabel(kind, removed)}` : null;
}

/** "Chest 2 changed to Infinity chest."; null when the chest is already of that type or there is none */
export function describeChestSwitch(form: ConfigFormData, index: number, new_type: ChestType): string | null {
    const chest = form.chests[index];
    if (!chest) {
        return null;
    }
    const type = chest.type ?? ChestType.BUFFER_CHEST;
    return type === new_type ? null : `${chestLabel(chest)} changed to ${CHEST_TYPE_LABELS[new_type]}.`;
}

/** "Imported 3 machines, 1 inserter from Factorio." */
export function describePaste(parts: string[]): string {
    return `Imported ${parts.join(', ')} from Factorio.`;
}

/** What a move renumbered, excluding the moved row from the following sentence. */
export function describeReorder(before: ConfigFormData, after: ConfigFormData, kind: EntityKind, from_index: number, to_index: number): string | null {
    const moved = itemsOf(before, kind)[from_index];
    if (from_index === to_index || !moved) return null;
    const new_ids = new Map(itemsOf(after, kind).map(item => [item._uuid, item.id]));
    const destination = new_ids.get(moved._uuid);
    if (destination === undefined || destination === moved.id) return null;
    const sentences = [`Moved ${rowLabel(kind, moved)} to ${destination}.`];
    const others = itemsOf(before, kind).filter(item => item._uuid !== moved._uuid && new_ids.has(item._uuid) && new_ids.get(item._uuid) !== item.id);
    if (others.length > 0) sentences.push(`${named(kind, others.map(item => item.id))} ${others.length === 1 ? 'is' : 'are'} now ${idList(others.map(item => new_ids.get(item._uuid)!))}.`);
    return sentences.join(' ');
}

export function reorderMessage(form: ConfigFormData, kind: EntityKind, from: number, to: number): string | null {
    if (from === to) return null;
    return describeReorder(form, reorderEntity(form, kind, from, to), kind, from, to);
}

export type BulkEditKind = 'stack' | 'filters' | 'auto-filters' | 'rule';

export function describeBulkEdit(kind: BulkEditKind, ids: number[], detail?: string | number): string {
    const rows = selectionLabel(ids);
    switch (kind) {
        case 'stack': return `Set Stack size to ${detail ?? 'Automatic'} on ${rows}.`;
        case 'filters': return `Set the filters of ${rows}.`;
        case 'auto-filters': return `${rows} now use automatic filters.`;
        case 'rule': return `Set the enable rule of ${rows} to ${detail}.`;
    }
}
