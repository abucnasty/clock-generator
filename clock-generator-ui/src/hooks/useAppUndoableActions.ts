import { useCallback, useMemo } from 'react';
import type { ChestType } from 'clock-generator/browser';
import type { EntityKind } from '../utils/configForm/formData';
import { chestLabel } from '../utils/entityLabel';
import { describeChestSwitch, removalMessage, removedDeleteLabel, reorderMessage } from '../utils/undoSnapshot';
import type { InserterFormData, useConfigForm } from './useConfigForm';
import type { useUndo } from './useUndo';

type FormHook = ReturnType<typeof useConfigForm>;

interface UseAppUndoableActionsArgs {
    offerUndo: ReturnType<typeof useUndo>['offerUndo'];
    removeMachine: FormHook['removeMachine'];
    removeInserter: FormHook['removeInserter'];
    removeBelt: FormHook['removeBelt'];
    removeChest: FormHook['removeChest'];
    removeDrill: FormHook['removeDrill'];
    switchChestType: FormHook['switchChestType'];
    updateChest: FormHook['updateChest'];
    reorderMachines: FormHook['reorderMachines'];
    reorderInserters: FormHook['reorderInserters'];
    reorderBelts: FormHook['reorderBelts'];
    reorderChests: FormHook['reorderChests'];
    reorderDrills: FormHook['reorderDrills'];
    duplicateEntity: FormHook['duplicateEntity'];
    updateInserters: FormHook['updateInserters'];
}

export function useAppUndoableActions({
    offerUndo, removeMachine, removeInserter, removeBelt, removeChest, removeDrill,
    switchChestType, updateChest, reorderMachines, reorderInserters, reorderBelts,
    reorderChests, reorderDrills, duplicateEntity, updateInserters,
}: UseAppUndoableActionsArgs) {
    // the actions that throw part of the build away offer Undo, just before they are applied
    const undoable = useMemo(() => {
        // a delete offers Undo, which brings the deleted row's delete button back for focus to go to
        const removal = (kind: EntityKind, remove: (index: number) => void) => (index: number) => {
            offerUndo((form) => removalMessage(form, kind, index), { restoredLabel: (form) => removedDeleteLabel(form, kind, index) });
            remove(index);
        };
        const reorder = (kind: EntityKind, run: (from: number, to: number) => void) => (from: number, to: number) => {
            if (from === to) return;
            offerUndo(form => reorderMessage(form, kind, from, to));
            run(from, to);
        };
        return {
            reorderMachines: reorder('machines', reorderMachines),
            reorderInserters: reorder('inserters', reorderInserters),
            reorderBelts: reorder('belts', reorderBelts),
            reorderChests: reorder('chests', reorderChests),
            reorderDrills: reorder('drills', reorderDrills),
            removeMachine: removal('machines', removeMachine),
            removeInserter: removal('inserters', removeInserter),
            removeBelt: removal('belts', removeBelt),
            removeChest: removal('chests', removeChest),
            removeDrill: removal('drills', removeDrill),
            switchChestType: (index: number, type: ChestType, disposal = false) => { offerUndo((form) => describeChestSwitch(form, index, type)); switchChestType(index, type, disposal); },
            enableChestRemoval: (index: number) => {
                offerUndo(form => `Enabled output removal for ${chestLabel(form.chests[index])}.`);
                updateChest(index, { remove_unfiltered_items: true });
            },
        };
    }, [offerUndo, removeMachine, removeInserter, removeBelt, removeChest, removeDrill, switchChestType, updateChest, reorderMachines, reorderInserters, reorderBelts, reorderChests, reorderDrills]);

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
