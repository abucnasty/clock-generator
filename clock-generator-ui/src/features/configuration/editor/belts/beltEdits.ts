import { beltGeometryEditProblem } from '@/utils/inserterMetadata';
import { type BeltFormData, type ConfigFormData, sanitizePickupPathPositions } from '@/utils/configForm/formData';
import { applyFields } from '../applyFields';

export function updateBelt(prev: ConfigFormData, index: number, updates: Partial<BeltFormData>): ConfigFormData {
    const belt = prev.belts[index];
    if (belt && beltGeometryEditProblem(prev.inserters, belt, updates)) return prev;
    return sanitizePickupPathPositions({
        ...prev,
        belts: prev.belts.map((b, i) =>
            i === index ? applyFields(b, updates) : b
        ),
    });
}
