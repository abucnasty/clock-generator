import { Box, Checkbox, FormControlLabel } from '@mui/material';
import { useState } from 'react';
import type { InserterFormData } from '@/utils/configForm/formData';
import { effectiveInserterStackSize } from '@/utils/inserterMetadata';
import { StackSizeField } from '@/components/StackSizeField';

/** Inline override mode for the Layout editor (no checkbox; typing overrides directly and preserves unfinished text). */
interface OverrideModeProps {
    label?: string;
    input_aria_label: string;
    described_by?: string;
    shrink_label?: boolean;
    placeholder?: string;
    problem?: string;
    draft: {
        text: string;
        value: number | null;
        onChange: (text: string) => void;
        onBlur?: () => void;
    };
}

/** Uses the existing omitted stack_size contract when the override is off, or inline override mode in the Layout editor. */
export function InserterStackSizeControl({ value, label, id, compact = false, onChange, override_mode }: {
    value: Pick<InserterFormData, 'prototype' | 'stack_size'>;
    label: string;
    id?: string;
    compact?: boolean;
    onChange?: (stackSize: number | undefined) => void;
    override_mode?: OverrideModeProps;
}) {
    const automatic_size = effectiveInserterStackSize({ prototype: value.prototype });
    const known_capacity = Number.isFinite(automatic_size);
    // Unsupported imported types still allow entering an override, without inventing their capacity.
    const [editing_unknown, setEditingUnknown] = useState(false);
    const [empty_draft, setEmptyDraft] = useState(false);
    const [previous, setPrevious] = useState({ prototype: value.prototype, stackSize: value.stack_size });
    if (previous.prototype !== value.prototype || !Object.is(previous.stackSize, value.stack_size)) {
        setPrevious({ prototype: value.prototype, stackSize: value.stack_size });
        setEditingUnknown(false);
        setEmptyDraft(false);
    }
    if (override_mode !== undefined) {
        return <StackSizeField
            id={id}
            label={override_mode.label ?? 'Hand size'}
            min={1}
            shrink_label={override_mode.shrink_label}
            placeholder={override_mode.placeholder}
            input_aria_label={override_mode.input_aria_label}
            described_by={override_mode.described_by}
            problem={override_mode.problem}
            draft={override_mode.draft}
        />;
    }
    const overriding = value.stack_size !== undefined || editing_unknown;
    return <Box onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setEmptyDraft(false);
    }} sx={{ display: 'flex', flexDirection: compact ? 'row' : 'column', flexWrap: 'wrap', alignItems: compact ? 'flex-start' : 'stretch', gap: 1.5, minWidth: 0 }}>
        <FormControlLabel label="Override hand size" sx={{ m: 0 }} control={<Checkbox
            checked={overriding}
            slotProps={{ input: { 'aria-label': `Override hand size, ${label}` } }}
            onChange={(_, checked) => {
                setEditingUnknown(checked && !known_capacity);
                setEmptyDraft(false);
                if (!checked) onChange?.(undefined);
                else if (known_capacity) onChange?.(automatic_size);
            }} />} />
        <StackSizeField id={id} label="Hand size" disabled={!overriding}
            value={overriding ? empty_draft ? null : value.stack_size ?? null : known_capacity ? automatic_size : null}
            placeholder={known_capacity ? undefined : 'Unavailable'}
            helper_text={known_capacity ? undefined
                : overriding ? 'Capacity unavailable for this type. Enter a hand size.' : 'Capacity unavailable for this inserter type.'}
            onValueChange={n => {
                // Keep the field blank while replacing text, retaining the last committed override.
                setEmptyDraft(n === null);
                if (n !== null) onChange?.(n);
            }}
            min={1} sx={{ width: compact ? 160 : '100%', maxWidth: '100%', alignSelf: compact && known_capacity ? 'center' : undefined }} />
    </Box>;
}
