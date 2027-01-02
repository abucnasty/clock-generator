import { canonicalRate, ChestType, isItemRef, isRatePair, retiredPeriodSettingsOf, withConfigFormat } from 'clock-generator/light';
import { hasFormItemRefs, withFormItemQualities } from '@/utils/configForm/formConfig';
import type { LayoutBuild } from 'clock-generator/browser';
import type { BuildMeta, classifyStorageEvent, LibraryIndex, SavedBuildProblem, UnsavedReason } from '@/utils/buildLibrary';
import { layoutBuildOfText, layoutForm } from '@/utils/configForm/layoutForm';
import { formatProblemOf } from '@/utils/formatProblem';
import { createDefaultConfig, sanitizePickupPathPositions, type ConfigFormData, type GroundInserterNote } from '@/utils/configForm/formData';
import { sortedJson } from '@/utils/sortedJson';

// A saved build's text and the form it opens as: the format check, the migration of older saved fields, and the text
// saved back. No storage is read here; whoever holds the storage passes the text in.

function recordOf(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}


function withUuid(value: unknown): unknown {
    const row = recordOf(value);
    return row && (typeof row._uuid !== 'string' || row._uuid === '') ? { ...row, _uuid: crypto.randomUUID() } : value;
}


function chestRow(value: unknown): unknown {
    const row = recordOf(withUuid(value));
    if (!row) return value;
    if (row.type === ChestType.INFINITY_CHEST && row.item_filter === undefined) return { ...row, item_filter: [] };
    if (row.type !== ChestType.BUFFER_CHEST) return row;
    const { id, _uuid, prototype, position, entity_number } = row;
    // one that cannot be read must not keep the build from opening
    const memory = recordOf(withFormItemQualities(row._chest_settings));
    return {
        type: ChestType.BUFFER_CHEST, id, _uuid,
        storage_size: row.storage_size ?? 1,
        item_filter: row.item_filter ?? null,
        ...(prototype !== undefined && { prototype }),
        ...(position !== undefined && { position }),
        ...(entity_number !== undefined && { entity_number }),
        ...(memory && hasFormItemRefs(memory) && { _chest_settings: memory }),
    };
}


/**
 * Why a saved build is not read (made before this format, by a newer version of the site or by a preview, or stating a
 * setting this version removed), before any other test of it; null when it can be read, or is not a JSON object at all (then it is
 * not a build). A build that is not read stays listed as it is, to download or remove.
 */
export function savedFormatProblem(stored: string): SavedBuildProblem | null {
    if (layoutBuildOfText(stored) !== null) return null;
    let parsed: unknown;
    try {
        parsed = JSON.parse(stored);
    } catch {
        return null;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    return formatProblemOf(parsed) ?? (retiredPeriodSettingsOf(parsed).length > 0 ? 'retired' : null);
}


function isSavedGroundInserter(value: unknown): value is GroundInserterNote {
    if (value === null || typeof value !== 'object') return false;
    const { entity_number, name, quality, end, chained, connected } = value as Partial<GroundInserterNote>;
    if (!Number.isInteger(entity_number) || typeof name !== 'string' || name.length === 0
        || (quality !== undefined && typeof quality !== 'string')
        || (end !== 'drop' && end !== 'pickup' && end !== 'both') || typeof chained !== 'boolean') return false;
    return connected === undefined || (connected !== null && typeof connected === 'object'
        && ['machines', 'drills', 'inserters', 'belts', 'chests'].includes(connected.list) && Number.isInteger(connected.id));
}


function isSavedPoint(value: unknown): boolean {
    return value !== null && typeof value === 'object' && 'x' in value && 'y' in value
        && Number.isFinite(value.x) && Number.isFinite(value.y);
}


/** Supplies UI row identities before the worker checks a saved build against the config schema. */
export function prepareSavedConfig(stored: string): Record<string, unknown> | null {
    try {
        const parsed = recordOf(JSON.parse(stored));
        const target = recordOf(parsed?.setpoint);
        if (!parsed || !target || !Array.isArray(parsed.machines) || !Array.isArray(parsed.chests)
            || (typeof target.items_per_second !== 'number' && !isRatePair(target.items_per_second))) return null;
        parsed.chests = parsed.chests.map(chestRow);
        parsed.machines = parsed.machines.map(withUuid);
        // `_forced_always` marked an Always rule that the retired "Exclude from LCM" wrote: the rule stays, the mark goes
        if (Array.isArray(parsed.inserters)) parsed.inserters = parsed.inserters.map(row => {
            const inserter = withUuid(row);
            const fields = recordOf(inserter);
            if (fields) delete fields._forced_always;
            return inserter;
        });
        if (Array.isArray(parsed.belts)) parsed.belts = parsed.belts.map(withUuid);
        const drills = recordOf(parsed.drills);
        if (drills && Array.isArray(drills.configs)) drills.configs = drills.configs.map(withUuid);
        const notes = parsed._ground_inserters;
        if (Array.isArray(notes) && notes.every(isSavedGroundInserter)) {
            parsed._ground_inserters = notes.map(({ position, pickup, drop, ...note }) =>
                isSavedPoint(position) && isSavedPoint(pickup) && isSavedPoint(drop) ? { ...note, position, pickup, drop } : note);
        } else {
            delete parsed._ground_inserters;
        }
        delete parsed.next_ids;
        delete parsed.format;
        return recordOf(canonicalRate(withFormItemQualities(parsed)));
    } catch (error) {
        console.warn('Failed to load config from localStorage:', error);
        return null;
    }
}


/** The structure needed to display or download an editable saved form. The worker checks the config itself. */
export function isPreparedForm(value: unknown): value is ConfigFormData {
    const form = recordOf(value);
    if (!form) return false;
    const target = recordOf(form.setpoint);
    if (!target || (target.item !== null && !isItemRef(target.item))
        || (typeof target.items_per_second !== 'number' && !isRatePair(target.items_per_second))
        || typeof target.copies !== 'number') return false;
    return Array.isArray(form.machines) && Array.isArray(form.inserters) && Array.isArray(form.belts)
        && Array.isArray(form.chests) && hasFormItemRefs(form);
}


/** A saved form can be exported while the worker validates it. */
export function readSavedConfig(stored: string): ConfigFormData | null {
    const prepared = prepareSavedConfig(stored);
    if (prepared && prepared.belts === undefined) prepared.belts = [];
    if (prepared && prepared.inserters === undefined) prepared.inserters = [];
    return isPreparedForm(prepared) ? prepared : null;
}


/** `form`, read from the saved `text`, as the worker's 'saved-config' check takes it: with the `format` the text holds */
export function withSavedFormat(text: string, form: object): unknown {
    let format: unknown;
    try {
        format = (JSON.parse(text) as { format?: unknown }).format;
    } catch {
        format = undefined;
    }
    return format === undefined ? form : { format, ...form };
}


/** The form state as saved in localStorage, its `format` first */
export function serializeConfig(config: ConfigFormData): string {
    // its rows are read from it each time, and its steps are of this opening
    if (config._layout !== undefined) return JSON.stringify(config._layout.build);
    // Strip internal _uuid fields — they are UI-only and shouldn't be in the exported config.
    return JSON.stringify(withConfigFormat(canonicalRate(sanitizePickupPathPositions(config))), (key, value) =>
        key === '_uuid' ? undefined : value
    );
}


/** Whether a form is saved as a fresh one is, so that nothing of the user's is lost when another build takes its place */
export function isUntouchedForm(form: ConfigFormData): boolean {
    return form._layout === undefined && sortedJson(JSON.parse(serializeConfig(form))) === sortedJson(JSON.parse(serializeConfig(createDefaultConfig())));
}

/** Whether a Layout build is empty: it has no entities and no setpoint item */
export function isEmptyLayout(form: ConfigFormData): boolean {
    const build = form._layout?.build;
    return build !== undefined && build.entities.length === 0 && build.setpoint.item === null;
}

/** Whether a Layout build is saved as a fresh empty one is, so no entities or settings of its own are lost */
export function isUntouchedLayout(form: ConfigFormData, fresh_empty: ConfigFormData): boolean {
    return form._layout !== undefined && sortedJson(JSON.parse(serializeConfig(form))) === sortedJson(JSON.parse(serializeConfig(fresh_empty)));
}


interface StoredBuild {
    /** As saved */
    text: string;
    /** Null when it cannot be read as the form state, or is refused */
    config: Record<string, unknown> | null;
    /** The build when it is saved as its entities, which has no form state until it is read */
    layout: LayoutBuild | null;
    /** Not read for its format: kept as it is, listed, and never loaded or saved over */
    refused: SavedBuildProblem | null;
}

/** Interprets a saved build's text before the worker validates it; null when nothing is saved */
export function readStoredBuild(text: string | null): StoredBuild | null {
    if (!text) return null;
    const refused = savedFormatProblem(text);
    const layout = layoutBuildOfText(text);
    return { text, config: refused === null && layout === null ? prepareSavedConfig(text) : null, layout, refused };
}

/** The form that a stored build is exported from while the worker checks it; null when it has not even the parts of one */
export function uncheckedFormOf(stored: StoredBuild | null): ConfigFormData | null {
    if (!stored?.layout) return isPreparedForm(stored?.config) ? stored.config : null;
    const own_values = { setpoint: stored.layout.setpoint, machines: [], inserters: [], belts: [], chests: [] };
    return isPreparedForm(own_values) ? layoutForm(stored.layout, null) : null;
}

/** Browser storage port for Your builds; the shell supplies the localStorage/sessionStorage adapter. */
export interface BuildStorage {
    openLibrary(now: number): { index: LibraryIndex; active_id: string; writable: boolean };
    /** Why this page cannot save builds at all (blocked storage or a list written by a newer site); null when saving is allowed. */
    unsavedReason(): UnsavedReason | null;
    readBuild(id: string): string | null;
    saveBuild(id: string, text: string): 'written' | 'unchanged' | 'failed';
    removeBuild(id: string): void;
    backUpBuild(id: string, text: string): string;
    readIndex(): LibraryIndex | null;
    indexNow(memory: LibraryIndex): LibraryIndex;
    /** False when the index could not be saved. */
    writeIndex(index: LibraryIndex): boolean;
    rememberTabBuild(id: string): void;
    subscribeOtherTabs(listener: (event: Parameters<typeof classifyStorageEvent>[0]) => void): () => void;
}

export interface BuildMutationSnapshot {
    build_id: string;
    revision: number;
    form: ConfigFormData;
    /** Its name in the list, which is no part of the revision */
    name: string | null;
}


export const newBuildMeta = (id: string, form: ConfigFormData, name: string | null, now: number): BuildMeta => ({
    id,
    name,
    item: form.setpoint.item,
    createdAt: now,
    openedAt: now,
});
