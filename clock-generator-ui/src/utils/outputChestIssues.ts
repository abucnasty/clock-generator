import { sameItem } from "clock-generator/light";
import type { InserterCoverageIssue } from 'clock-generator/browser';
import { infinityBeltVerdict, isBeltChestOfNoItem, removedCargoProblem } from 'clock-generator/light';
import { chestLabel } from './entityLabel';
import { getsRocketPartIngredient, type Suppliers } from './inferInserterItems';
import { isBufferChest, isContainerChest, isInfinityChest, isRocketSilo, type BeltFormData, type ChestFormData, type InserterFormData } from './configForm/formData';

export interface OutputChestIssue {
    /** `silo-cargo`: a rocket silo that fills up, and whose cargo can be taken out continuously instead */
    kind: 'finite' | 'silo-cargo' | 'removal-disabled';
    chest: ChestFormData;
    index: number;
}

/**
 * Output needs either a drain for finite storage or acceptance enabled on an empty infinity chest. An empty infinity chest
 * with removal off that a belt pickup moves an item into is a chest of that item (the engine's belt-buffer.ts): it needs a
 * drain, not removal, which would refuse the belt pickup. `suppliers` is the build that fills them: a rocket silo that gets
 * an ingredient of rocket parts from it cannot have its cargo taken out, which the engine refuses.
 */
export function outputChestIssues(chests: ChestFormData[], inserters: InserterFormData[], belts: readonly Pick<BeltFormData, 'id' | 'lanes'>[], suppliers?: Suppliers): OutputChestIssue[] {
    const receives = new Set(inserters.filter(inserter => inserter.sink.type === 'chest').map(inserter => inserter.sink.id));
    const supplies = new Set(inserters.filter(inserter => inserter.source.type === 'chest').map(inserter => inserter.source.id));
    return chests.flatMap((chest, index): OutputChestIssue[] => {
        if (!receives.has(chest.id)) return [];
        // an infinity chest a belt pickup moves an item into: a chest of that item, or refused by the scope check (its own error)
        const verdict = isInfinityChest(chest) ? infinityBeltVerdict({ inserters, belts }, chest) : null;
        if (isRocketSilo(chest) && chest.remove_cargo === true) return [];
        if (isRocketSilo(chest) && !supplies.has(chest.id) && removedCargoProblem(inserters, chest.id) === null
            && !(suppliers && getsRocketPartIngredient(chest, suppliers)))
            return [{ kind: 'silo-cargo', chest, index }];
        // a buffer chest, a car, a tank, a cargo wagon, a rocket silo or a belt-fed infinity chest buffer that nothing takes from fills up
        if ((isBufferChest(chest) || isContainerChest(chest) || verdict?.kind === 'buffer') && !supplies.has(chest.id))
            return [{ kind: 'finite', chest, index }];
        // a belt pickup whose whitelist names only items its belt does not carry: the scope check refuses it, and removal would not fix it
        if (isInfinityChest(chest) && verdict === null && !chest.remove_unfiltered_items && !(chest.item_filter ?? []).some(filter => filter.item_name)
            && !isBeltChestOfNoItem({ inserters, belts }, chest))
            return [{ kind: 'removal-disabled', chest, index }];
        return [];
    });
}

/** The route exists: enabling removal fixes its destination without adding another inserter. */
export function coverageHandledByChestIssue(issue: Pick<InserterCoverageIssue, 'kind' | 'machine_id' | 'item_name'>, warnings: OutputChestIssue[], inserters: InserterFormData[]): boolean {
    return issue.kind === 'missing_output_inserter' && warnings.some(warning => warning.kind === 'removal-disabled'
        && inserters.some(inserter => inserter.source.type === 'machine' && inserter.source.id === issue.machine_id
            && inserter.sink.type === 'chest' && inserter.sink.id === warning.chest.id
            && (!inserter.filters?.length || inserter.filters.some(entry => sameItem(entry, issue.item_name)))));
}

export function outputChestIssueTitle({ kind, chest }: OutputChestIssue): string {
    return kind !== 'removal-disabled' ? `${chestLabel(chest)} can fill up and block output` : `${chestLabel(chest)} needs output removal enabled`;
}

export const outputChestIssueElementId = (id: number) => `output-chest-issue-${id}`;
