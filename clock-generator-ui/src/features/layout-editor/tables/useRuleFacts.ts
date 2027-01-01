import { EnableControlMode, entityLabel } from 'clock-generator/light';
import { useRuleTiming } from '@/components/RuleTimingContext';
import { useGameNames } from '@/hooks/useGameNames';
import { blueprintNoteOf, plannedLineOf, ruleSentenceOf, RULE_COPY, windowCycleLineOf } from '@/utils/ruleSentence';
import { entityKey } from '@/utils/ruleTiming';
import type { ShownEnableControl } from '../model/entityShown';

type Fact = readonly [label: string, value: string];

/** The whole enable rule of an inserter or a drill in the words of the rule editor: the column only has room for its kind */
export function useRuleFacts(kind: 'inserter' | 'drill'): (id: number, rule: ShownEnableControl) => Fact[] {
    const { itemLabel } = useGameNames();
    const timing = useRuleTiming();
    return (id, rule) => {
        const mode = rule?.mode ?? EnableControlMode.AUTO;
        const facts: Fact[] = [['Enabled', ruleSentenceOf(rule, { itemLabel })], [RULE_COPY.blueprintLabel, blueprintNoteOf(mode, kind)]];
        if (mode !== EnableControlMode.CLOCKED) return facts;
        const planned = plannedLineOf(entityLabel(kind, id), timing, entityKey(kind, id));
        return [...facts, ['Clock', windowCycleLineOf(timing)],
            ...(planned === null ? [] : [['On Results', planned] as const])];
    };
}
