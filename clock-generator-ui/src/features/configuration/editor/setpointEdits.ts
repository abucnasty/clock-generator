import { FLUIDS } from '@/utils/fluids';
import { sanitizePickupPathPositions, type ConfigFormData } from '@/utils/configForm/formData';
import { applyFields } from './applyFields';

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
    const counts = value as Setpoint['counts'];
    const patch: Partial<Setpoint> = field === 'counts'
        ? counts === undefined || counts === 'made'
            ? { counts: undefined }
            : {
                counts,
                // an item destroyed is never a fluid: the field asks for an item again
                ...(prev.setpoint.item !== null && FLUIDS.has(prev.setpoint.item.name) ? { item: null } : {}),
            }
        : { [field]: value } as Partial<Setpoint>;
    return sanitizePickupPathPositions({ ...prev, setpoint: applyFields(prev.setpoint, patch) });
}
