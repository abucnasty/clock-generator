import { Box } from '@mui/material';
import type { SxProps, Theme } from '@mui/material/styles';
import type { Ref } from 'react';
import { FactorioIcon } from '@/controls/FactorioIcon';
import { SelectField } from '@/controls/SelectField';

/** Controlled type field. Draft ownership stays with the caller. */
export function EntityTypeField<T extends string>({ label, value, options, nameOf, iconOf = value => value, icons = true,
    onChange, input_aria_label = label, read_only = false, described_by, first = false, input_ref, sx,
}: {
    label: string; value: T; options: readonly { value: T }[]; nameOf: (value: T) => string;
    iconOf?: (value: T) => string; icons?: boolean; onChange: (value: T) => void;
    input_ref?: Ref<HTMLInputElement>; input_aria_label?: string; read_only?: boolean; described_by?: string; first?: boolean; sx?: SxProps<Theme>;
}) {
    const display = (value: T) => icons ? <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
        <FactorioIcon name={iconOf(value)} size={20} alt="" />
        <Box component="span" sx={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{nameOf(value)}</Box>
    </Box> : nameOf(value);
    return <SelectField label={label} value={value} options={options.map(option => option.value)} render={display} onChange={onChange}
        input_aria_label={input_aria_label} described_by={described_by} read_only={read_only} first={first} input_ref={input_ref} sx={sx} />;
}
