import type { SxProps, Theme } from '@mui/material';
import { copiesProblem } from '../utils/copiesProblem';
import { NumberField } from '@/controls/NumberField';

/**
 * Copies: how many identical builds, whole or a short decimal (0.5, 2.25). A bad count stays in the field with what is
 * wrong with it. `onChange` follows each edit; `onCommit` gets the count when the field is left or Enter is pressed
 */
export function CopiesField({ id, value, onChange, onCommit, sx, disabled }: {
    id?: string; value: number; onChange: (value: number) => void; onCommit?: (value: number) => void; sx?: SxProps<Theme>;
    /** The count is fixed (a section imported as copies) */
    disabled?: boolean;
}) {
    const problem = copiesProblem(value);
    return <NumberField id={id} label="Copies" value={value} onValueChange={val => onChange(val ?? 0)}
        onValueCommitted={onCommit && (val => onCommit(val ?? 0))}
        min={0} step={0.5} sx={sx ?? { minWidth: 0 }} size="small" required disabled={disabled}
        error={Boolean(problem)} problem={problem} preserve_input_on_blur={Boolean(problem)} />;
}
