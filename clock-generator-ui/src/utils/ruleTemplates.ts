import type { ItemRef } from "clock-generator/light";
/**
 * The Conditional rule's quick templates: which fit an inserter's two ends, and the rule each makes from the item and
 * amount the player picks. Pure; `QuickTemplateSelect` asks for those and confirms before it replaces anything.
 */
import {
    ComparisonOperator,
    EntityReference,
    MachineStatus,
    RuleOperator,
    TargetType,
    ValueReferenceType,
} from 'clock-generator/light';
import { createDefaultRuleSet, isCondition } from '../components/ruleSetUtils';
import type { RuleSet } from './configForm/formData';

export type RuleTemplateId = 'source-output-full' | 'destination-below-limit' | 'latched-output-drain';

export interface RuleTemplate {
    id: RuleTemplateId;
    name: string;
    description: string;
    needs_item: boolean;
    needs_amount: boolean;
}

type EndType = typeof TargetType[keyof typeof TargetType];

const TEMPLATES: Record<RuleTemplateId, RuleTemplate> = {
    'source-output-full': {
        id: 'source-output-full',
        name: 'Source output full',
        description: 'On while the source machine is Output full.',
        needs_item: false,
        needs_amount: false,
    },
    'destination-below-limit': {
        id: 'destination-below-limit',
        name: 'Destination below its insertion limit',
        description: 'On while the destination machine holds less of the item than its insertion limit.',
        needs_item: true,
        needs_amount: false,
    },
    'latched-output-drain': {
        id: 'latched-output-drain',
        name: 'Latched output drain',
        description:
            'Switches on when the source machine holds at least an amount of the item, and stays on until it holds less than its output block.',
        needs_item: true,
        needs_amount: true,
    },
};

/** The templates that can work for an inserter between these two ends: each reads a machine at the end it names */
export function templatesFor(source_type: EndType, sink_type: EndType): RuleTemplate[] {
    const list: RuleTemplate[] = [];
    if (source_type === TargetType.MACHINE) list.push(TEMPLATES['source-output-full']);
    if (sink_type === TargetType.MACHINE) list.push(TEMPLATES['destination-below-limit']);
    if (source_type === TargetType.MACHINE) list.push(TEMPLATES['latched-output-drain']);
    return list;
}

/**
 * The rule a template makes. The latched drain is the repo's own electromagnetic-science sample: on at `amount` of the
 * item in the source, off again once the source holds less than its output block (decided 2026-10-14)
 */
export function templateRule(id: RuleTemplateId, { item, amount }: { item: ItemRef | null; amount: number }): { rule_set: RuleSet; release?: RuleSet } {
    switch (id) {
        case 'source-output-full':
            return {
                rule_set: {
                    operator: RuleOperator.AND,
                    rules: [{
                        left: { type: ValueReferenceType.MACHINE_STATUS, entity: EntityReference.SOURCE, status: MachineStatus.OUTPUT_FULL },
                        operator: ComparisonOperator.EQUAL,
                        right: { type: ValueReferenceType.CONSTANT, value: 1 },
                    }],
                },
            };
        case 'destination-below-limit':
            if (item === null) throw new Error('Choose an item for the insertion limit');
            return {
                rule_set: {
                    operator: RuleOperator.AND,
                    rules: [{
                        left: { type: ValueReferenceType.INVENTORY_ITEM, entity: EntityReference.SINK, item_name: item },
                        operator: ComparisonOperator.LESS_THAN,
                        right: { type: ValueReferenceType.AUTOMATED_INSERTION_LIMIT, entity: EntityReference.SINK, item_name: item },
                    }],
                },
            };
        case 'latched-output-drain':
            if (item === null) throw new Error('Choose an item for the output drain');
            return {
                rule_set: {
                    operator: RuleOperator.AND,
                    rules: [{
                        left: { type: ValueReferenceType.INVENTORY_ITEM, entity: EntityReference.SOURCE, item_name: item },
                        operator: ComparisonOperator.GREATER_THAN_OR_EQUAL,
                        right: { type: ValueReferenceType.CONSTANT, value: amount },
                    }],
                },
                release: {
                    operator: RuleOperator.AND,
                    rules: [{
                        left: { type: ValueReferenceType.INVENTORY_ITEM, entity: EntityReference.SOURCE, item_name: item },
                        operator: ComparisonOperator.LESS_THAN,
                        right: { type: ValueReferenceType.OUTPUT_BLOCK, entity: EntityReference.SOURCE },
                    }],
                },
            };
    }
}

/** The latched drain's amount to start from: two hands of the inserter (32 at stack size 16, as the sample has) */
export function defaultAmount(stack_size: number | undefined): number {
    return 2 * (stack_size ?? 16);
}

/** How many conditions a rule set holds, in its groups too */
export function replacedCount(rule_set: RuleSet): number {
    return rule_set.rules.reduce((count, rule) => count + (isCondition(rule) ? 1 : replacedCount(rule)), 0);
}

/** Whether a rule set is the one a new Conditional rule starts with, untouched */
export function isDefaultRuleSet(rule_set: RuleSet): boolean {
    return JSON.stringify(rule_set) === JSON.stringify(createDefaultRuleSet());
}
