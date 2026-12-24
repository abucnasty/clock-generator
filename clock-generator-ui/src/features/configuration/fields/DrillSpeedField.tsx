import type { SxProps, Theme } from '@mui/material/styles';
import { speedBonusOfPercent, speedBonusPercent } from '@/utils/drillsSection';
import { NumberField } from '@/controls/NumberField';

/** The game takes a drill's speed bonus down to -80% */
const LOWEST_PERCENT = -80;

export function DrillSpeedField({ value, onChange, sx }: {
    value: number; onChange: (speedBonus: number) => void; sx?: SxProps<Theme>;
}) {
    return <NumberField label="Mining speed bonus (%)" value={speedBonusPercent(value)} min={LOWEST_PERCENT} step={10} defaultValue={0}
        onValueChange={percent => onChange(speedBonusOfPercent(percent ?? 0))} size="small" sx={sx} />;
}
