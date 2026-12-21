import type { ConfigFormData, MachineFormData } from '@/utils/configForm/formData';
import { applyFields } from '../applyFields';

export function updateMachine<Field extends keyof MachineFormData>(
    prev: ConfigFormData,
    index: number,
    field: Field,
    value: MachineFormData[Field],
): ConfigFormData {
    return {
        ...prev,
        machines: prev.machines.map((m, i) =>
            i === index ? { ...m, [field]: value } : m
        ),
    };
}

export function patchMachine(prev: ConfigFormData, index: number, patch: Partial<MachineFormData>): ConfigFormData {
    return { ...prev, machines: prev.machines.map((m, i) => i === index ? applyFields(m, patch) : m) };
}
