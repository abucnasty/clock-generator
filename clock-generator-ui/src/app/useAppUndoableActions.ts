import { useCallback, useMemo } from 'react';
import type { ChestType } from 'clock-generator/browser';
import type { EntityKind, InserterFormData } from '@/utils/configForm/formData';
import { chestLabel } from '@/utils/entityLabel';
import { describeChestSwitch, removalMessage, removedDeleteLabel, reorderMessage } from '@/utils/undoSnapshot';
import type { useConfigForm } from '@/hooks/useConfigForm';
import type { useUndo } from '@/hooks/useUndo';

type FormHook = ReturnType<typeof useConfigForm>;

type UseAppUndoableActionsArgs = Pick<FormHook,
    'removeEntity' | 'reorderEntity' | 'switchChestType' | 'updateChest' | 'duplicateEntity' | 'updateInserters'
> & { offerUndo: ReturnType<typeof useUndo>['offerUndo'] };

export function useAppUndoableActions({
    offerUndo, removeEntity, reorderEntity, switchChestType, updateChest, duplicateEntity, updateInserters,
}: UseAppUndoableActionsArgs) {
    // the actions that throw part of the build away offer Undo, just before they are applied
    const undoable = useMemo(() => {
        // a delete offers Undo, which brings the deleted row's delete button back for focus to go to
        const removal = (kind: EntityKind) => (index: number) => {
            offerUndo((form) => removalMessage(form, kind, index), { restoredLabel: (form) => removedDeleteLabel(form, kind, index) });
            removeEntity(kind, index);
        };
        const reorder = (kind: EntityKind) => (from: number, to: number) => {
            if (from === to) return;
            offerUndo(form => reorderMessage(form, kind, from, to));
            reorderEntity(kind, from, to);
        };
        return {
            reorderMachines: reorder('machines'),
            reorderInserters: reorder('inserters'),
            reorderBelts: reorder('belts'),
            reorderChests: reorder('chests'),
            reorderDrills: reorder('drills'),
            removeMachine: removal('machines'),
            removeInserter: removal('inserters'),
            removeBelt: removal('belts'),
            removeChest: removal('chests'),
            removeDrill: removal('drills'),
            switchChestType: (index: number, type: ChestType, disposal = false) => { offerUndo((form) => describeChestSwitch(form, index, type)); switchChestType(index, type, disposal); },
            enableChestRemoval: (index: number) => {
                offerUndo(form => `Enabled output removal for ${chestLabel(form.chests[index])}.`);
                updateChest(index, { remove_unfiltered_items: true });
            },
        };
    }, [offerUndo, removeEntity, reorderEntity, switchChestType, updateChest]);

    const duplicate = useMemo(() => ({
        machines: (index: number) => duplicateEntity('machines', index),
        inserters: (index: number) => duplicateEntity('inserters', index),
        belts: (index: number) => duplicateEntity('belts', index),
        chests: (index: number) => duplicateEntity('chests', index),
        drills: (index: number) => duplicateEntity('drills', index),
    }), [duplicateEntity]);

    const updateInsertersUndoable = useCallback((uuids: string[], updates: Partial<InserterFormData>, message: string) => {
        offerUndo(message);
        updateInserters(uuids, updates);
    }, [offerUndo, updateInserters]);

    return { undoable, duplicate, updateInsertersUndoable };
}
