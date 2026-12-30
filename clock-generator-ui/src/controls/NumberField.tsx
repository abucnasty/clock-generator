import * as React from 'react';
import { NumberField as BaseNumberField } from '@base-ui/react/number-field';
import IconButton from '@mui/material/IconButton';
import FormControl from '@mui/material/FormControl';
import FormHelperText from '@mui/material/FormHelperText';
import OutlinedInput from '@mui/material/OutlinedInput';
import InputAdornment from '@mui/material/InputAdornment';
import InputLabel from '@mui/material/InputLabel';
import KeyboardArrowUpIcon from '@mui/icons-material/KeyboardArrowUp';
import KeyboardArrowDownIcon from '@mui/icons-material/KeyboardArrowDown';
import type { SxProps, Theme } from '@mui/material/styles';
import { FIELD_DECIMALS, NUMBER_FIELD_INPUT_FORMAT, decimalInputToken, formatNumberInput, isUneditedPrecisionLoss, shownNumberText } from '@/utils/numberText';
import { useLookOnly } from './lookOnly';

/**
 * This component is a placeholder for FormControl to correctly set the shrink label state on SSR.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function SSRInitialFilled(_props: BaseNumberField.Root.Props) {
    return null;
}
SSRInitialFilled.muiName = 'Input';

interface NumberFieldProps extends BaseNumberField.Root.Props {
    label?: React.ReactNode;
    size?: 'small' | 'medium';
    error?: boolean;
    helper_text?: string;
    placeholder?: string;
    /**
     * What is wrong with the value, under the helper text, which then stays as it is: the field is marked invalid and
     * the line is in the lighter red (the error red is 4.4:1 on a card, under the 4.5 text needs)
     */
    problem?: string | null;
    sx?: SxProps<Theme>;
    /** Decimals shown while the field is not focused; the full value shows on focus and is the one stored */
    display_decimals?: number;
    /** Keep an invalid value legible while blurred, without changing the stored number. */
    preserve_input_on_blur?: boolean;
    /** The input's name, for a field with no label of its own to show; `aria-label` would land on the wrapper */
    input_aria_label?: string;
    /** The label always above the field, so that the placeholder shows while the field is empty and not focused */
    shrink_label?: boolean;
    /** A form that owns its text and validates it alongside other fields. */
    draft?: {
        text?: string;
        /** The parsed value for a draft that uses its own grammar. */
        value?: number | null;
        onChange: (text: string) => void;
        onBlur?: () => void;
    };
    /** Keep fractional quantities visible and report them without writing them to the model. */
    whole?: boolean;
    /** Extra control beside the stepper, such as field help. */
    adornment?: React.ReactNode;
    /** The id of help rendered outside the field. */
    described_by?: string;
    onEnter?: () => void;
    select_on_focus?: boolean;
    onInputFocus?: () => void;
    /** Additional attributes for the input element. */
    input_attributes?: React.InputHTMLAttributes<HTMLInputElement> & { 'data-tick-input'?: string };
}

export function NumberField({
    id: id_prop,
    label,
    error,
    helper_text,
    placeholder,
    problem,
    size = 'medium',
    sx,
    min,
    max,
    onValueChange,
    format,
    display_decimals = FIELD_DECIMALS,
    preserve_input_on_blur = false,
    input_aria_label,
    shrink_label,
    draft,
    whole = false,
    adornment,
    described_by: external_description,
    onEnter,
    onValueCommitted,
    select_on_focus = false,
    onInputFocus,
    input_attributes,
    disabled = false,
    ...other
}: NumberFieldProps) {
    // its steppers listen to the pointer, which a disabled fieldset around them does not stop
    const look_only = useLookOnly();
    let id = React.useId();
    if (id_prop) {
        id = id_prop;
    }

    const effective_format = format ?? NUMBER_FIELD_INPUT_FORMAT;
    let value = other.value;
    if (draft?.value !== undefined) {
        value = draft.value;
    } else if (draft?.text !== undefined) {
        const number = Number(decimalInputToken(draft.text, other.locale));
        value = draft.text.trim() && Number.isFinite(number) ? number : null;
    }
    const edited_since_focus = React.useRef(false);

    const [validation_error, setValidationError] = React.useState<string | null>(null);
    const [rejected, setRejected] = React.useState<{ text: string; value: typeof value } | null>(null);
    const rejected_text = whole && rejected?.value === value ? rejected?.text : undefined;
    // the rounding is of the shown text only: the value and the text typed keep every decimal
    const [focused, setFocused] = React.useState(false);
    // Tab selects the whole rounded text; the full text that replaces it on focus is then selected too, so typing replaces it
    const select_on_focus_ref = React.useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
    React.useLayoutEffect(() => {
        if (focused && select_on_focus_ref.current) {
            select_on_focus_ref.current.select();
        }
        select_on_focus_ref.current = null;
    }, [focused]);

    const handleValueChange = React.useCallback<NonNullable<BaseNumberField.Root.Props['onValueChange']>>(
        (next: number | null, event_details) => {
            if (draft) {
                draft.onChange(next === null ? '' : formatNumberInput(next, other.locale));
                return;
            }
            if (isUneditedPrecisionLoss({
                value, next_value: next, reason: event_details.reason,
                edited: edited_since_focus.current, custom_format: format !== undefined, min, max,
            })) {
                // Cancel only Base UI's no-edit blur quantization; its controlled-value sync restores the full input text.
                event_details.cancel();
                return;
            }
            const range_error = next !== null && min !== undefined && next < min ? `Minimum value is ${min}`
                : next !== null && max !== undefined && next > max ? `Maximum value is ${max}` : null;
            setRejected(null);
            const whole_error = whole && next !== null && !Number.isSafeInteger(next);
            setValidationError(whole_error ? 'Enter a whole number.' : range_error);
            if (!whole_error) onValueChange?.(next, event_details);
        },
        [draft, min, max, onValueChange, value, format, whole, other.locale]
    );

    const rejectNonWholeText = (text: string): boolean => {
        if (!whole) return false;
        const token = decimalInputToken(text, other.locale);
        if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(token) || Number.isSafeInteger(Number(token))) return false;
        setRejected({ text, value });
        return true;
    };

    const input_problem = rejected_text === undefined ? validation_error : 'Enter a whole number.';
    const has_error = error || Boolean(input_problem) || Boolean(problem);
    const display_helper_text = input_problem || helper_text;
    const described_by = [external_description, display_helper_text && `${id}-helper`, problem && `${id}-problem`].filter(Boolean).join(' ') || undefined;

    return (
        <BaseNumberField.Root
            {...other}
            disabled={disabled || look_only}
            value={value}
            // the steppers' aria-controls point at the input by this id
            id={id}
            min={min}
            max={max}
            format={effective_format}
            onValueChange={handleValueChange}
            onValueCommitted={onValueCommitted}
            render={(props, state) => (
                <FormControl
                    size={size}
                    ref={props.ref}
                    disabled={state.disabled}
                    required={state.required}
                    error={has_error}
                    variant="outlined"
                    sx={sx}
                >
                    {props.children}
                </FormControl>
            )}
        >
            <SSRInitialFilled {...other} min={min} max={max} />
            {label && <InputLabel htmlFor={id} shrink={shrink_label || undefined}>{label}</InputLabel>}
            <BaseNumberField.Input
                id={id}
                placeholder={placeholder}
                render={(props, state) => {
                    const shown = draft?.text ?? rejected_text ?? shownNumberText({
                        focused,
                        preserve_input_on_blur: preserve_input_on_blur || (whole && Boolean(validation_error)),
                        value: state.value,
                        input_value: state.inputValue,
                        max_decimals: display_decimals,
                        locale: other.locale,
                    });
                    const current = state.value;
                    const value_now = shown.trim() && !input_problem && current !== null && Number.isFinite(current)
                        && (min === undefined || current >= min) && (max === undefined || current <= max)
                        ? current : undefined;
                    return (
                        <OutlinedInput
                            label={label}
                            notched={shrink_label || undefined}
                            inputRef={props.ref}
                            value={shown}
                            onBlur={(e: React.FocusEvent<HTMLInputElement>) => {
                                // the base handler reads the full text, so it runs before the shown text is rounded again
                                if (draft) draft.onBlur?.();
                                else if (rejected_text === undefined) props.onBlur?.(e);
                                setFocused(false);
                            }}
                            onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                                edited_since_focus.current = true;
                                const text = e.target.value;
                                if (draft) {
                                    draft.onChange(text);
                                    return;
                                }
                                if (rejectNonWholeText(text)) return;
                                setRejected(null);
                                props.onChange?.(e);
                            }}
                            onFocus={(e: React.FocusEvent<HTMLInputElement>) => {
                                edited_since_focus.current = false;
                                props.onFocus?.(e);
                                onInputFocus?.();
                                const input = e.currentTarget;
                                const all_selected = input.value !== ''
                                    && input.selectionStart === 0
                                    && input.selectionEnd === input.value.length;
                                select_on_focus_ref.current = select_on_focus || (all_selected && input.value !== state.inputValue) ? input : null;
                                setFocused(true);
                            }}
                            slotProps={{
                                input: {
                                    ...props,
                                    // the handlers above call these; the input slot would call them once more
                                    onBlur: undefined,
                                    onChange: undefined,
                                    onFocus: undefined,
                                    onPaste: draft ? undefined : event => {
                                        edited_since_focus.current = true;
                                        const text = event.clipboardData.getData('text/plain');
                                        if (rejectNonWholeText(text)) event.preventDefault();
                                        else {
                                            setRejected(null);
                                            props.onPaste?.(event);
                                        }
                                    },
                                    onKeyDown: event => {
                                        if (event.key === 'Enter' && !event.nativeEvent.isComposing && (onEnter || onValueCommitted)) {
                                            event.preventDefault();
                                            if (onEnter) onEnter();
                                            else event.currentTarget.blur();
                                        } else if (!draft || event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                                            props.onKeyDown?.(event);
                                        }
                                    },
                                    // the input slot's props are spread over the value above, so it is set again here
                                    value: shown,
                                    title: shown !== state.inputValue ? state.inputValue : undefined,
                                    // Keep the editable text and expose the range semantics of the number control.
                                    role: 'spinbutton',
                                    'aria-roledescription': undefined,
                                    'aria-valuemin': min,
                                    'aria-valuemax': max,
                                    'aria-valuenow': value_now,
                                    'aria-label': input_aria_label,
                                    'aria-describedby': described_by,
                                    // the input slot's props come from the number field, which does not say it is invalid
                                    'aria-invalid': has_error || undefined,
                                    ...input_attributes,
                                },
                            }}
                            endAdornment={<>
                                {adornment}
                                <InputAdornment
                                    position="end"
                                    sx={{
                                        flexDirection: 'column',
                                        maxHeight: 'unset',
                                        alignSelf: 'stretch',
                                        borderLeft: '1px solid',
                                        borderColor: 'divider',
                                        ml: 0,
                                        '& button': {
                                            py: 0,
                                            flex: 1,
                                            borderRadius: 0.5,
                                        },
                                    }}
                                >
                                    <BaseNumberField.Increment
                                        render={<IconButton size={size} aria-label="Increase" />}
                                    >
                                        <KeyboardArrowUpIcon
                                            fontSize={size}
                                            sx={{ transform: 'translateY(2px)' }}
                                        />
                                    </BaseNumberField.Increment>

                                    <BaseNumberField.Decrement
                                        render={<IconButton size={size} aria-label="Decrease" />}
                                    >
                                        <KeyboardArrowDownIcon
                                            fontSize={size}
                                            sx={{ transform: 'translateY(-2px)' }}
                                        />
                                    </BaseNumberField.Decrement>
                                </InputAdornment>
                            </>}
                            sx={{ pr: 0 }}
                        />
                    );
                }}
            />
            {display_helper_text && (
                <FormHelperText
                    id={`${id}-helper`}
                    // with a problem line of its own the helper text is not the problem: it keeps its colour
                    error={problem && !error && !input_problem ? false : undefined}
                    sx={{ ml: 0, '&:empty': { mt: 0 } }}
                >
                    {display_helper_text}
                </FormHelperText>
            )}
            {problem && (
                // not a live region: it is read with the field, and the workflow bar's note names it too
                <FormHelperText id={`${id}-problem`} sx={{ ml: 0, mt: 0.5, '&, &.Mui-error': { color: 'error.light' } }}>
                    {problem}
                </FormHelperText>
            )}
        </BaseNumberField.Root>
    );
}
