import type { ItemRef } from 'clock-generator/light';

/** The most suggestions `ItemPickerSuggestions` shows as buttons; the rest are in the field's picker */
export const SUGGESTION_LIMIT = 8;

/** The suggestions as the first group of the field's picker, where they do not all fit as buttons; none where they do */
export const suggestionPriority = (options: readonly ItemRef[], label = 'Suggested items'): { label: string; items: readonly ItemRef[] } | undefined =>
    options.length > SUGGESTION_LIMIT ? { label, items: options } : undefined;
