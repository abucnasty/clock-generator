import { FLUIDS } from '../fluids';
import { sanitizePickupPathPositions, type ConfigFormData } from './formData';

type Setpoint = ConfigFormData['setpoint'];

/** Omitted fields stay untouched. An explicit undefined removes a setting. */
function applyFields<T extends object>(row: T, patch: Partial<T>): T {
    const next = { ...row, ...patch };
    for (const key of Object.keys(patch) as (keyof T)[]) if (patch[key] === undefined) delete next[key];
    return next;
}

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

export function updateOverrides(
    prev: ConfigFormData,
    field: keyof NonNullable<ConfigFormData['overrides']>,
    value: NonNullable<ConfigFormData['overrides']>[keyof NonNullable<ConfigFormData['overrides']>],
): ConfigFormData {
    const new_overrides = {
        ...prev.overrides,
        [field]: value,
    };
    Object.keys(new_overrides).forEach((key) => {
        const val = new_overrides[key as keyof typeof new_overrides];
        if (val === undefined || val === null) {
            delete new_overrides[key as keyof typeof new_overrides];
        }
    });
    if (Object.keys(new_overrides).length === 0) {
        const { overrides: _overrides, ...rest } = prev;
        void _overrides;
        return rest as ConfigFormData;
    }
    return {
        ...prev,
        overrides: new_overrides,
    };
}
