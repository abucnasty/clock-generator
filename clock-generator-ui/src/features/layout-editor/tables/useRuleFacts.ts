import { EnableControlMode, entityLabel } from 'clock-generator/light';
import { useRuleTiming } from '@/components/RuleTimingContext';
import { useGameNames } from '@/hooks/useGameNames';
import type { InserterFormData } from '@/utils/configForm/formData';
import { blueprintNoteOf, plannedLineOf, ruleSentenceOf, RULE_COPY, windowCycleLineOf } from '@/utils/ruleSentence';
import { entityKey } from '@/utils/ruleTiming';

type Fact = readonly [label: string, value: string];
type RuleRow = { id: number; overrides?: Pick<NonNullable<InserterFormData['overrides']>, 'enable_control'> };

/** The whole enable rule of an inserter or a drill in the words of the rule editor: the column only has room for its kind */
export function useRuleFacts(kind: 'inserter' | 'drill'): (row: RuleRow) => Fact[] {
    const { itemLabel } = useGameNames();
    const timing = useRuleTiming();
    return ({ id, overrides }) => {
        const rule = overrides?.enable_control;
        const mode = rule?.mode ?? EnableControlMode.AUTO;
        const facts: Fact[] = [['Enabled', ruleSentenceOf(rule, { itemLabel })], [RULE_COPY.blueprintLabel, blueprintNoteOf(mode, kind)]];
        if (mode !== EnableControlMode.CLOCKED) return facts;
        const planned = plannedLineOf(entityLabel(kind, id), timing, entityKey(kind, id));
        return [...facts, ['Clock', windowCycleLineOf(timing)],
            ...(planned === null ? [] : [['On Results', planned] as const])];
    };
}
