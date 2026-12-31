import { Box } from '@mui/material';
import WarningAmber from '@mui/icons-material/WarningAmber';
import { useConfigurationState } from '@/features/configuration';
import { productKindOf } from '@/utils/fluids';
import { useBuildEditor } from '../editorPart';
import type { EditorEntity } from '../model/entities';
import { highestSetpointText } from './whySlower';

/** Warning sign mark shown in the register, List tables, and settings header for a machine or drill that limits the setpoint. */
export function SetpointLimitMark({ entity }: { entity: EditorEntity }) {
    const { setpoint_limits } = useBuildEditor();
    const { config } = useConfigurationState();
    const limit = setpoint_limits.by_entity.get(entity.entity_number);
    if (limit === undefined) return null;
    const shown_highest = setpoint_limits.highest_setpoint ?? limit.highest_setpoint;
    const is_fluid = config.setpoint.item !== null && productKindOf(config.setpoint.item) === 'fluid';
    const label = `Limits the setpoint (highest setpoint ${highestSetpointText(shown_highest, is_fluid)})`;
    return <Box component="span" role="img" aria-label={label} title={label}
        data-setpoint-limit-mark={entity.entity_number}
        sx={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, color: 'warning.main' }}>
        <WarningAmber aria-hidden sx={{ fontSize: 18 }} />
    </Box>;
}
