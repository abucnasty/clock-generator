import type { ComponentProps } from 'react';
import type { SxProps, Theme } from '@mui/material/styles';
import { speedBonusOfPercent, speedBonusPercent } from '@/utils/drillsSection';
import { NumberField } from '@/controls/NumberField';

/** The game takes a drill's speed bonus down to -80% */
const LOWEST_PERCENT = -80;

export function DrillSpeedField({ value, onChange, onValueChange, described_by, placeholder, problem, draft, input_aria_label, sx }: {
    value: number | null;
    onChange?: (speedBonus: number) => void;
    onValueChange?: (speedBonus: number | null) => void;
    described_by?: string;
    placeholder?: string;
    problem?: string | null;
    draft?: ComponentProps<typeof NumberField>['draft'];
    input_aria_label?: string;
    sx?: SxProps<Theme>;
}) {
    return <NumberField
        label="Mining speed bonus (%)"
        value={value === null ? null : speedBonusPercent(value)}
        min={LOWEST_PERCENT}
        step={10}
        defaultValue={onValueChange ? undefined : 0}
        described_by={described_by}
        placeholder={placeholder}
        problem={problem}
        draft={draft}
        input_aria_label={input_aria_label}
        onValueChange={percent => {
            if (onValueChange) onValueChange(percent === null ? null : speedBonusOfPercent(percent));
            else onChange?.(speedBonusOfPercent(percent ?? 0));
        }}
        size="small"
        sx={sx}
    />;
}
