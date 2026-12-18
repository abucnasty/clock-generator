import { Box, Checkbox, FormControlLabel } from '@mui/material';
import { useState, type ComponentProps } from 'react';
import type { InserterFormData } from '../utils/configForm/formData';
import { effectiveInserterStackSize } from '../utils/inserterMetadata';
import { NumberField } from './NumberField';

/** Uses the existing omitted stack_size contract when the override is off. */
export function StackSizeField({ defer_validation = false, ...props }: Omit<ComponentProps<typeof NumberField>, 'label' | 'step' | 'size' | 'whole'> & {
    defer_validation?: boolean;
}) {
    return <NumberField label="Stack size" step={1} size="small" whole={!defer_validation} {...props} />;
}

export function InserterStackSizeControl({ value, label, id, compact = false, onChange }: {
    value: Pick<InserterFormData, 'prototype' | 'stack_size'>;
    label: string;
    id: string;
    compact?: boolean;
    onChange: (stackSize: number | undefined) => void;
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
    const overriding = value.stack_size !== undefined || editing_unknown;
    return <Box onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setEmptyDraft(false);
    }} sx={{ display: 'flex', flexDirection: compact ? 'row' : 'column', flexWrap: 'wrap', alignItems: compact ? 'flex-start' : 'stretch', gap: 1.5, minWidth: 0 }}>
        <FormControlLabel label="Override stack size" sx={{ m: 0 }} control={<Checkbox
            checked={overriding}
            slotProps={{ input: { 'aria-label': `Override stack size, ${label}` } }}
            onChange={(_, checked) => {
                setEditingUnknown(checked && !known_capacity);
                setEmptyDraft(false);
                if (!checked) onChange(undefined);
                else if (known_capacity) onChange(automatic_size);
            }} />} />
        <StackSizeField id={id} disabled={!overriding}
            value={overriding ? empty_draft ? null : value.stack_size ?? null : known_capacity ? automatic_size : null}
            placeholder={known_capacity ? undefined : 'Unavailable'}
            helper_text={known_capacity ? undefined
                : overriding ? 'Capacity unavailable for this type. Enter a stack size.' : 'Capacity unavailable for this inserter type.'}
            onValueChange={n => {
                // Keep the field blank while replacing text, retaining the last committed override.
                setEmptyDraft(n === null);
                if (n !== null) onChange(n);
            }}
            min={1} sx={{ width: compact ? 160 : '100%', maxWidth: '100%', alignSelf: compact && known_capacity ? 'center' : undefined }} />
    </Box>;
}
