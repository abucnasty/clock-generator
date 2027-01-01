import type { EntityOf } from '../model/entities';
import { SetpointLimitWarning } from '../setpointLimits/SetpointLimitWarning';

/** Slot inside machine and drill General settings for the setpoint capacity warning. */
export function SetpointWarningSlot({ entity }: { entity: EntityOf<'machine' | 'drill'> }) {
    return <SetpointLimitWarning entity={entity} />;
}
