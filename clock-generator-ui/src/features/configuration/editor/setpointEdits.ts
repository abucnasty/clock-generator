import { FLUIDS } from '@/utils/fluids';
import { sanitizePickupPathPositions, type ConfigFormData } from '@/utils/configForm/formData';

type Setpoint = ConfigFormData['setpoint'];

/**
 * Edits one setpoint field: clearing an optional field removes its key, switching back to the default `made` omits
 * `counts`, and switching to `destroyed` clears a fluid item because a fluid is never destroyed.
 */
export function updateSetpoint<Field extends keyof Setpoint>(
    prev: ConfigFormData,
    field: Field,
    value: Setpoint[Field],
): ConfigFormData {
    const target: Record<string, unknown> = { ...prev.setpoint };
    if (field === 'counts') {
        const counts = value as Setpoint['counts'];
        if (counts === undefined || counts === 'made') {
            delete target.counts;
        } else {
            target.counts = counts;
            // an item destroyed is never a fluid: the field asks for an item again
            if (prev.setpoint.item !== null && FLUIDS.has(prev.setpoint.item.name)) target.item = null;
        }
    } else if (value === undefined) {
        delete target[field];
    } else {
        target[field] = value;
    }
    return sanitizePickupPathPositions({ ...prev, setpoint: target as Setpoint });
}
