import { canonicalRate, isItemRef, isRecipeRef } from 'clock-generator/light';
import { COPIES_DECIMAL_ERROR } from 'clock-generator/light';
import type { z } from 'zod';

/** The config in an imported file, not yet checked against the config schema */
export function readConfigFile(content: string): unknown {
    return JSON.parse(content);
}

const DRAFT_ITEM_FIELDS = new Set<PropertyKey>(['item', 'mined_item_name', 'item_filter', 'item_name']);
const ITEM_FIELDS = new Set([...DRAFT_ITEM_FIELDS, 'ingredient', 'fuel', 'filters']);

/** Applies the config schema's quality default to item references in editable drafts. */
export function withFormItemQualities(value: unknown, at_item = false, path: readonly PropertyKey[] = []): unknown {
    if (Array.isArray(value)) return value.map((entry, index) => withFormItemQualities(entry, at_item, [...path, index]));
    if (typeof value !== 'object' || value === null) return value;
    if (at_item && 'name' in value && typeof value.name === 'string' && !('quality' in value)) {
        return { ...value, quality: 'normal' };
    }
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, withFormItemQualities(entry, ITEM_FIELDS.has(key) || isMachineRecipePath([...path, key]), [...path, key])]));
}

/** Checks the saved form's item fields before it reaches an item reader. */
export function hasFormItemRefs(value: unknown, at_item = false, path: readonly PropertyKey[] = []): boolean {
    if (isMachineRecipePath(path)) return value === null || isRecipeRef(value);
    if (Array.isArray(value)) return value.every((member, index) => hasFormItemRefs(member, at_item, [...path, index]));
    if (value === null || value === undefined || typeof value !== 'object') return !at_item || value == null;
    if (at_item && !('item_name' in value)) return isItemRef(value);
    return Object.entries(value).every(([key, member]) => hasFormItemRefs(member, ITEM_FIELDS.has(key), [...path, key]));
}

function isMachineRecipePath(path: readonly PropertyKey[]): boolean {
    return path.length === 3 && path[0] === 'machines' && typeof path[1] === 'number' && path[2] === 'recipe';
}

function valueAt(config: unknown, path: readonly PropertyKey[]): unknown {
    let value = config;
    for (const key of path) {
        if (value === null || typeof value !== 'object') return undefined;
        value = Object.getOwnPropertyDescriptor(value, key)?.value;
    }
    return value;
}

/**
 * Checks the form state (saved in localStorage, or exported to a file) against a schema, accepting values out of
 * bounds: the form can hold values the generator rejects, e.g. 0 items per second or an inserter end left unset after
 * its entity was removed, and shows them to be fixed there. Only a broken structure is rejected.
 *
 * `saved` is the form as this page saved it: it keeps the supply length of a lane that no inserter takes from, which
 * `formDataToConfig` leaves out. A file with one is refused.
 *
 * The schema is given by the caller, as only the simulation worker loads the engine.
 */
export function parseFormConfig<T>(schema: z.ZodType<T>, config: unknown, { saved = false } = {}): z.ZodSafeParseResult<T> {
    const result = schema.safeParse(config);
    if (result.success) return { success: true, data: canonicalRate(result.data) };
    if (result.error.issues.some(issue => issue.path.at(-1) === 'name' && (issue.path.some(key => ITEM_FIELDS.has(key)) || isMachineRecipePath(issue.path.slice(0, -1))))) return result;
    if (result.error.issues.some(issue => issue.path[0] === 'setpoint' && issue.path[1] === 'items_per_second'
        && (issue.path.length > 2 || (issue.code === 'custom' && issue.params?.rate_precision !== true)))) return result;
    if (!result.error.issues.every((issue) => issue.code === 'too_small' || issue.code === 'too_big'
        || (issue.code === 'invalid_type' && (DRAFT_ITEM_FIELDS.has(issue.path[issue.path.length - 1]) || isMachineRecipePath(issue.path)) && valueAt(config, issue.path) === null)
        || (issue.code === 'custom' && issue.params?.rate_precision === true && issue.path.join('.') === 'setpoint.items_per_second')
        || (issue.code === 'custom' && issue.path.length === 2 && issue.path[0] === 'setpoint'
            && issue.path[1] === 'copies' && issue.message === COPIES_DECIMAL_ERROR)
        // a setpoint that names an output the engine does not count yet: the form shows it with the words, Check refuses it
        || (issue.code === 'custom' && issue.params?.reason !== undefined && issue.path.length === 2 && issue.path[0] === 'setpoint' && issue.path[1] === 'item')
        || (issue.code === 'custom' && issue.params?.editable_chest_settings === true
            && issue.path.length === 3 && issue.path[0] === 'chests' && issue.path[2] === 'item_filter')
        || (saved && issue.code === 'custom' && issue.path.length === 5 && issue.path[0] === 'belts' && issue.path[4] === 'supply_tiles')
        // Spatial cross-field issues are editable drafts, not broken saved structures. Check/Generate still parse
        // the strict schema. A bad drop shape/type is not a custom refinement and remains rejected here.
        || (issue.code === 'custom' && issue.path.length === 4 && issue.path[0] === 'inserters'
            && typeof issue.path[1] === 'number' && (issue.path[2] === 'source' || issue.path[2] === 'sink')
            && issue.path[3] === 'drop'))) {
        return result;
    }
    return { success: true, data: canonicalRate(withFormItemQualities(config)) as T };
}
