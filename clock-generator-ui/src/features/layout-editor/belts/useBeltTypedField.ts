import { useCallback, type FocusEvent } from 'react';
import type { LaneNumber } from '../model/belts';

export type BeltTypedFieldName = 'stack_size' | 'supply_rate' | 'secondary_setpoint';

/** Unique identifier matching a typed belt field to its own Reset, Clear, or Remove button via `data-field-action`. */
export const beltFieldActionKey = (entity_number: number, lane: LaneNumber, field: BeltTypedFieldName): string =>
    `${entity_number}:${lane}:${field}`;

/**
 * Shared blur rule for every typed field in the belt settings panel:
 * - Moving focus directly to this field's own Reset, Clear, or Remove (`data-field-action`) drops the draft.
 * - Moving focus anywhere else — including `null`, another field's action, or a "Held by" link — leaves it to commit or show its error.
 */
export function useBeltTypedField({
    entity_number,
    lane,
    field,
    dropDraft,
    commit,
}: {
    entity_number: number;
    lane: LaneNumber;
    field: BeltTypedFieldName;
    dropDraft: () => void;
    commit?: () => void;
}) {
    const action_key = beltFieldActionKey(entity_number, lane, field);

    const shouldDropDraftOnBlur = useCallback((event: FocusEvent<HTMLInputElement>): boolean => {
        const target = event.relatedTarget;
        return target instanceof HTMLElement && target.dataset.fieldAction === action_key;
    }, [action_key]);

    const handleInputBlur = useCallback((event: FocusEvent<HTMLInputElement>) => {
        if (shouldDropDraftOnBlur(event)) {
            dropDraft();
            return;
        }
        commit?.();
    }, [shouldDropDraftOnBlur, dropDraft, commit]);

    return { action_key, shouldDropDraftOnBlur, handleInputBlur };
}
