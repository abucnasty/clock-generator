import * as edits from './edits';
import type { ConfigFormData, EntityKind } from './formData';

// The live edit and the preview for its Undo message must renumber the same rows.
const rows = {
    machines: { remove: edits.removeMachine, reorder: edits.reorderMachines },
    inserters: { remove: edits.removeInserter, reorder: edits.reorderInserters },
    belts: { remove: edits.removeBelt, reorder: edits.reorderBelts },
    chests: { remove: edits.removeChest, reorder: edits.reorderChests },
    drills: { remove: edits.removeDrill, reorder: edits.reorderDrills },
};

export function removeEntity(form: ConfigFormData, kind: EntityKind, index: number): ConfigFormData {
    return rows[kind].remove(form, index);
}

export function reorderEntity(form: ConfigFormData, kind: EntityKind, from: number, to: number): ConfigFormData {
    return rows[kind].reorder(form, from, to);
}
