import { useTheme } from '@mui/material/styles';
import { useMemo } from 'react';
import { chartColorsFor } from '../theme/chartColors';

export function useChartColors() {
    const { palette: { mode } } = useTheme();
    return useMemo(() => chartColorsFor(mode), [mode]);
}
