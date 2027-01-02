import { Box, FormControl, FormHelperText, InputLabel, MenuItem, Select, Typography, type FormControlProps, type SxProps, type Theme } from '@mui/material';
import { useId, type KeyboardEvent, type ReactNode, type Ref } from 'react';

interface SelectFieldProps<T extends string | number> extends Omit<FormControlProps, 'children' | 'onChange' | 'variant' | 'size' | 'disabled'> {
    /** Omit this for a compact field with an accessible name only. */
    label?: string;
    /** The choices, in order */
    options: readonly T[];
    /** How a choice shows, in the field and in the list */
    render?: (value: T) => ReactNode;
    /** How a choice shows in the list, when it says more there (a description) */
    renderOption?: (value: T) => ReactNode;
    onChange: (value: T) => void;
    /** The field's own value was picked again in the list, which is no change */
    onChooseAgain?: () => void;
    /** A choice shown in the list but not offered */
    disabled?: (value: T) => boolean;
    /** The field's value; without it the field is an action that shows `placeholder` and does what is chosen */
    value?: T;
    placeholder?: string;
    /** Element id on the focusable combobox display node, so focus links can land directly on it */
    select_id?: string;
    /** The field's name when its label alone does not say whose it is: "Belt type, Belt 2" */
    input_aria_label?: string;
    described_by?: string;
    helper_text?: ReactNode;
    helper_text_sx?: SxProps<Theme>;
    field_disabled?: boolean;
    onOpen?: () => void;
    onClose?: () => void;
    read_only?: boolean;
    /** The label always above the field, as for a field with a picture in it */
    shrink?: boolean;
    start_adornment?: ReactNode;
    /** The first field of a row of the build, which the focus goes to when the row is added */
    first?: boolean;
    input_ref?: Ref<HTMLInputElement>;
}

/** A choice in a dropdown's list with a line under it that says what it does */
export function OptionWithNote({ label, note }: { label: ReactNode; note: ReactNode }) {
    return <Box sx={{ whiteSpace: 'normal' }}>
        <Typography variant="body2">{label}</Typography>
        <Typography variant="caption" color="textSecondary" sx={{ display: 'block' }}>{note}</Typography>
    </Box>;
}

/** A letter typed on a closed dropdown changes nothing: MUI would choose the first option that starts with it */
function keepOnLetter(event: KeyboardEvent) {
    if (event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey) event.preventDefault();
}

/** A small dropdown of a few choices, with a visible label when supplied. */
export function SelectField<T extends string | number>({ label, options, render = String, renderOption = render, disabled, onChange, onChooseAgain, value, placeholder,
    select_id, input_aria_label, described_by, helper_text, helper_text_sx, field_disabled, onOpen, onClose, read_only = false,
    shrink = placeholder !== undefined, start_adornment, first = false, input_ref, ...root_props }: SelectFieldProps<T>) {
    const id = useId();
    const label_id = label ? `${id}-label` : undefined;
    const help_id = helper_text ? `${id}-help` : undefined;
    const described = [described_by, help_id].filter(Boolean).join(' ') || undefined;
    const action = value === undefined;
    return <FormControl {...root_props} data-row-first={first ? '' : undefined} size="small" disabled={field_disabled}>
        {label && <InputLabel id={label_id} shrink={shrink || undefined}>{label}</InputLabel>}
        <Select<T | ''> value={value ?? ''} label={label} labelId={label_id} readOnly={read_only} notched={shrink || undefined} inputRef={input_ref}
            onOpen={onOpen} onClose={onClose} onChange={event => {
                const selected = options.find(option => String(option) === String(event.target.value));
                if (selected !== undefined) onChange(selected);
            }}
            SelectDisplayProps={{ ...(select_id && { id: select_id }), ...(input_aria_label && { 'aria-labelledby': undefined, 'aria-label': input_aria_label }), ...(described && { 'aria-describedby': described }), onKeyDownCapture: keepOnLetter }}
            inputProps={{ 'aria-describedby': described }} startAdornment={start_adornment}
            displayEmpty={action} renderValue={selected => selected === ''
                ? action ? <Typography variant="body2" color="textSecondary">{placeholder}</Typography> : null
                : render(selected)}>
            {options.map(option => <MenuItem key={option} value={option} disabled={disabled?.(option)} onClick={option === value ? onChooseAgain : undefined}>{renderOption(option)}</MenuItem>)}
        </Select>
        {help_id && <FormHelperText id={help_id} sx={helper_text_sx}>{helper_text}</FormHelperText>}
    </FormControl>;
}
