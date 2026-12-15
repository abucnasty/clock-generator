import type { SxProps, Theme } from '@mui/material/styles';
import { speedBonusOfPercent, speedBonusPercent } from '../utils/drillsSection';
import { NumberField } from './NumberField';

export function DrillSpeedField({ value, onChange, min, sx }: {
    value: number; onChange: (speedBonus: number) => void; min?: number; sx?: SxProps<Theme>;
}) {
    return <NumberField label="Mining speed bonus (%)" value={speedBonusPercent(value)} min={min} step={10} defaultValue={0}
        onValueChange={percent => onChange(speedBonusOfPercent(percent ?? 0))} size="small" sx={sx} />;
}
