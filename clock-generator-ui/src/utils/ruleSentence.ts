import type { ItemRef } from "clock-generator/light";
/**
 * An enable rule in plain words, as the rule editor shows it while it is edited, and what of it reaches the blueprint.
 * Pure: items are named by the `itemLabel` the caller passes (2.8 a's in-game names).
 */
import {
    ComparisonOperator,
    EnableControlMode,
    EntityReference,
    MachineStatus,
    RuleOperator,
    ValueReferenceType,
} from 'clock-generator/light';
import { isCondition } from '../components/ruleSetUtils';
import type { Condition, EnableControlOverride, RuleSet, ValueReference } from './configForm/formData';
import { plannedWindowsOf, ticksText, type RuleTiming } from './ruleTiming';
import { nameInSentence } from './entityLabel';

type EntityType = 'inserter' | 'drill';

/** "inserter" or "mining drill", as the rule editor's sentences name the entity */
export function entityNoun(entity_type: EntityType): string {
    return entity_type === 'drill' ? 'mining drill' : 'inserter';
}

/** The words the rule editor shows, besides the problems (`ruleProblems.ts`) */
export const RULE_COPY = {
    legend: (entity_type: EntityType) => `Choose when this ${entityNoun(entity_type)} is switched on.`,
    sentenceLabel: 'In words',
    blueprintLabel: 'In the blueprint',
    auto: 'Auto: the generator decides when it is on.',
    always: 'On all the time.',
    noWindows: 'No enable windows yet.',
    noWindowsTyped: 'No enable windows yet: enter a start and an end tick.',
    leftOut: (numbers: number[]) =>
        numbers.length === 1
            ? ` Enable window ${numbers[0]} is left out until its problem is fixed.`
            : ` Enable windows ${joinList(numbers.map(String))} are left out until their problems are fixed.`,
    blueprint: {
        [EnableControlMode.AUTO]: (entity: string) =>
            `The generator finds this ${entity}'s enable windows, and the blueprint switches it on in them.`,
        [EnableControlMode.ALWAYS]: () => 'Not wired to the clock: no combinator.',
        [EnableControlMode.CLOCKED]: (entity: string) =>
            `The blueprint switches this ${entity} on in exactly these enable windows. The generator does not change them.`,
        [EnableControlMode.CONDITIONAL]: (entity: string) =>
            `No blueprint: Conditional rules are not supported. Check only and Generate refuse the build. Choose another mode for this ${entity}.`,
    },
    windowCycleUnknown: 'Run Check only or Generate to see the period.',
    fromResults: ' From the clock on Results.',
    fromCheck: ' From your last check.',
    noItem: '(no item)',
} as const;

/** "a", "a and b", "a, b and c" */
function joinList(parts: string[]): string {
    if (parts.length <= 1) return parts.join('');
    return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

const OPERATOR_TEXT: Record<ComparisonOperator, string> = {
    [ComparisonOperator.GREATER_THAN]: '>',
    [ComparisonOperator.LESS_THAN]: '<',
    [ComparisonOperator.GREATER_THAN_OR_EQUAL]: '≥',
    [ComparisonOperator.LESS_THAN_OR_EQUAL]: '≤',
    [ComparisonOperator.EQUAL]: '=',
    [ComparisonOperator.NOT_EQUAL]: '≠',
};

/** The statuses as the editor lists them */
export const STATUS_LABELS: Record<MachineStatus, string> = {
    [MachineStatus.INGREDIENT_SHORTAGE]: 'Ingredient shortage',
    [MachineStatus.WORKING]: 'Working',
    [MachineStatus.OUTPUT_FULL]: 'Output full',
    [MachineStatus.NO_FUEL]: 'No fuel',
};

const END_NAMES: Record<EntityReference, { the: string; whose: string }> = {
    [EntityReference.SOURCE]: { the: 'the source', whose: "the source's" },
    [EntityReference.SINK]: { the: 'the destination', whose: "the destination's" },
};

type ItemLabel = (item: ItemRef) => string;

function valueText(value: ValueReference, itemLabel: ItemLabel): string {
    const item = (id: ItemRef | null | undefined) => (id ? nameInSentence(itemLabel(id)) : RULE_COPY.noItem);
    switch (value.type) {
        case ValueReferenceType.CONSTANT:
            return `${value.value}`;
        case ValueReferenceType.INVENTORY_ITEM:
            return `${item(value.item_name)} in ${END_NAMES[value.entity].the}`;
        case ValueReferenceType.AUTOMATED_INSERTION_LIMIT:
            return `${END_NAMES[value.entity].whose} insertion limit for ${item(value.item_name)}`;
        case ValueReferenceType.OUTPUT_BLOCK:
            return `${END_NAMES[value.entity].whose} output block`;
        case ValueReferenceType.CRAFTING_PROGRESS:
            return `${END_NAMES[value.entity].whose} crafting progress (%)`;
        case ValueReferenceType.BONUS_PROGRESS:
            return `${END_NAMES[value.entity].whose} bonus progress (%)`;
        case ValueReferenceType.HAND_QUANTITY:
            return value.item_name ? `${nameInSentence(itemLabel(value.item_name))} in its hand` : 'items in its hand';
        case ValueReferenceType.INSERTER_STACK_SIZE:
            return 'its stack size';
        case ValueReferenceType.MACHINE_STATUS:
            return `${END_NAMES[value.entity].the} status`;
    }
}

function conditionText(condition: Condition, itemLabel: ItemLabel): string {
    const { left } = condition;
    if (left.type === ValueReferenceType.MACHINE_STATUS) {
        const verb = condition.operator === ComparisonOperator.NOT_EQUAL ? 'is not' : 'is';
        return `${END_NAMES[left.entity].the} ${verb} ${STATUS_LABELS[left.status]}`;
    }
    return `${valueText(left, itemLabel)} ${OPERATOR_TEXT[condition.operator]} ${valueText(condition.right, itemLabel)}`;
}

function ruleSetText(rule_set: RuleSet, itemLabel: ItemLabel): string {
    const join = rule_set.operator === RuleOperator.OR ? ' or ' : ' and ';
    return rule_set.rules
        .map((rule) => (isCondition(rule) ? conditionText(rule, itemLabel) : `(${ruleSetText(rule, itemLabel)})`))
        .join(join);
}

function windowsText(ranges: readonly { start: number; end: number }[]): string {
    if (ranges.length === 1 && ranges[0].start === ranges[0].end) return `tick ${ranges[0].start}`;
    return `ticks ${joinList(ranges.map((r) => (r.start === r.end ? `${r.start}` : `${r.start}–${r.end}`)))}`;
}

interface SentenceContext {
    itemLabel: ItemLabel;
    /** Numbers (from 1) of the wake windows left out of the rule for a problem; a window with nothing typed in it is not one */
    invalid_windows?: number[];
}

/** The rule as the player would say it: "On at ticks 12–20 and 80–95 of every 264 ticks." */
export function ruleSentenceOf(override: EnableControlOverride | undefined, ctx: SentenceContext): string {
    switch (override?.mode ?? EnableControlMode.AUTO) {
        case EnableControlMode.ALWAYS:
            return RULE_COPY.always;
        case EnableControlMode.CLOCKED: {
            const clocked = override as Extract<EnableControlOverride, { mode: 'CLOCKED' }>;
            const every = clocked.window_cycle_ticks !== undefined
                ? `${clocked.window_cycle_ticks} ticks`
                : 'period';
            const invalid = ctx.invalid_windows ?? [];
            if (clocked.ranges.length === 0 && invalid.length === 0) return RULE_COPY.noWindowsTyped;
            const on = clocked.ranges.length > 0 ? `On at ${windowsText(clocked.ranges)} of every ${every}.` : RULE_COPY.noWindows;
            return invalid.length > 0 ? `${on}${RULE_COPY.leftOut(invalid)}` : on;
        }
        case EnableControlMode.CONDITIONAL: {
            const conditional = override as Extract<EnableControlOverride, { mode: 'CONDITIONAL' }>;
            const on = `On while ${ruleSetText(conditional.rule_set, ctx.itemLabel)}.`;
            return conditional.latch
                ? `${on} Once on, it stays on until ${ruleSetText(conditional.latch.release, ctx.itemLabel)}.`
                : on;
        }
        default:
            return RULE_COPY.auto;
    }
}

/** What of the rule reaches the blueprint, for a mode */
export function blueprintNoteOf(mode: EnableControlMode, entity_type: EntityType): string {
    return RULE_COPY.blueprint[mode](entityNoun(entity_type));
}

/** When the clock on Results has an inserter or a drill on, by its `entityKey`; null while Results has no clock for the build */
export function plannedLineOf(label: string, timing: RuleTiming, key: string): string | null {
    const planned = plannedWindowsOf(timing, key);
    if (planned === null) {
        return timing.from === 'results' && timing.window_cycle_ticks !== null && Number.isInteger(timing.window_cycle_ticks)
            ? `The clock on Results has no enable windows for ${label}.` : null;
    }
    // it repeats by itself only where it has a counter of its own
    const every = planned.window_cycle_ticks === timing.window_cycle_ticks ? '' : ` of every ${planned.window_cycle_ticks} ticks`;
    return `In the clock on Results, ${label} is on at ${windowsText(planned.ranges)}${every}.`;
}

/** The clock's period, its equal parts (one for each group of output swings in a row), and where they come from */
export function windowCycleLineOf(timing: RuleTiming): string {
    const { cycle_ticks, window_cycle_ticks, from } = timing;
    if (from === null || cycle_ticks === null || window_cycle_ticks === null) return RULE_COPY.windowCycleUnknown;
    const source = from === 'results' ? RULE_COPY.fromResults : RULE_COPY.fromCheck;
    if (!Number.isInteger(window_cycle_ticks)) {
        return `The period is ${ticksText(window_cycle_ticks)} ticks, not a whole number. To repeat with it, leave Repeat every empty.${source}`;
    }
    const parts = Math.round(window_cycle_ticks / cycle_ticks);
    return `Period: ${window_cycle_ticks} ticks${parts === 1 ? '' : `, in ${parts} parts of ${ticksText(window_cycle_ticks / parts)} ticks`}.${source}`;
}
