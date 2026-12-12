import { describe, expect, it } from 'vitest';
import { createDefaultRuleSet, createDefaultStatusCondition } from '../components/ruleSetUtils';
import type { EnableControlOverride, RuleSet, Condition } from './configForm/formData';
import {
    buildEnableControlOverride,
    enableControlDraftChanged,
    enableControlDraftOf,
    enableControlOverrideChanged,
    type EnableControlDraft,
} from './enableControlDraft';
import { CONDITIONAL_CHIP_MAX_CHARS, ENABLE_CHIP_MAX_CHARS, describeEnableRule, enableChipAriaLabel, enableChipTooltip } from './enableRuleLabel';
import { InserterConfigSchema } from 'clock-generator/browser';
import { effectiveInserterStackSize } from './inserterMetadata';
import { defaultAmount, isDefaultRuleSet, replacedCount, templateRule, templatesFor, type RuleTemplateId } from './ruleTemplates';
import { entityKey, NO_TIMING, plannedWindowsOf, ruleTimingOf, ticksText, type RuleTiming } from './ruleTiming';

const ruleSet = { operator: 'OR', rules: [] } as unknown as RuleSet;
const release = { operator: 'AND', rules: [] } as unknown as RuleSet;

const clocked: EnableControlOverride = { mode: 'CLOCKED', ranges: [{ start: 0, end: 10 }, { start: 20, end: 30 }], window_cycle_ticks: 60 };
const clockedWindows = [{ start: '0', end: '10' }, { start: '20', end: '30' }];
const conditional: EnableControlOverride = { mode: 'CONDITIONAL', rule_set: ruleSet, latch: { release } };

/** The form as it opens on each stored rule; a row edits a copy */
const clockedDraft = enableControlDraftOf(clocked);
const conditionalDraft = enableControlDraftOf(conditional);
const alwaysDraft = enableControlDraftOf({ mode: 'ALWAYS' });

describe('enableControlDraftOf', () => {
    it('starts from AUTO, one empty enable window, no period and the default rule set when there is no rule', () => {
        expect(enableControlDraftOf()).toEqual({
            mode: 'AUTO',
            ranges: [{ start: '', end: '' }],
            windowCycleDuration: '',
            ruleSet: createDefaultRuleSet(),
            latchEnabled: false,
            releaseCondition: undefined,
        });
    });

    /** The clock's wake windows for the entity and its window cycle, and the same as the form shows them */
    const planned = { ranges: [{ start: 12, end: 20 }, { start: 80, end: 95 }], windowCycleTicks: 264 };
    const plannedWindows = [{ start: '12', end: '20' }, { start: '80', end: '95' }];

    it('initializes the draft from the saved rule or current plan', () => {
        const cases: { why: string; stored?: EnableControlOverride; plan?: typeof planned; draft: Partial<EnableControlDraft> }[] = [
            { why: 'takes the fields of a stored CLOCKED rule', stored: clocked, draft: { mode: 'CLOCKED', ranges: clockedWindows, windowCycleDuration: '60' } },
            { why: 'takes the fields of a stored CONDITIONAL rule', stored: conditional, draft: { mode: 'CONDITIONAL', ruleSet, latchEnabled: true, releaseCondition: release } },
            { why: 'starts the Clocked fields of no rule from the clock\'s windows and period', plan: planned, draft: { mode: 'AUTO', ranges: plannedWindows, windowCycleDuration: '264' } },
            { why: 'starts the Clocked fields of an ALWAYS rule from the clock\'s windows and period', stored: { mode: 'ALWAYS' }, plan: planned,
                draft: { mode: 'ALWAYS', ranges: plannedWindows, windowCycleDuration: '264' } },
            { why: 'starts the Clocked fields of a CONDITIONAL rule from the clock\'s windows and period', stored: conditional, plan: planned,
                draft: { mode: 'CONDITIONAL', ranges: plannedWindows, windowCycleDuration: '264' } },
            { why: 'keeps a stored Clocked rule\'s own windows and period over the clock\'s', stored: clocked, plan: planned,
                draft: { mode: 'CLOCKED', ranges: clockedWindows, windowCycleDuration: '60' } },
        ];
        for (const { stored, plan, draft } of cases) {
            expect(enableControlDraftOf(stored, plan)).toMatchObject(draft);
        }
    });
});

describe('buildEnableControlOverride', () => {
    type Saving = { why: string; draft: EnableControlDraft; saved: EnableControlOverride | undefined };
    it('saves the values required by the selected rule', () => {
        const cases: Saving[] = [
            { why: 'no rule for AUTO', draft: enableControlDraftOf(), saved: undefined },
            { why: 'no rule for a stored AUTO rule', draft: enableControlDraftOf({ mode: 'AUTO' }), saved: undefined },
            { why: 'only the mode for ALWAYS', draft: { ...clockedDraft, mode: 'ALWAYS' }, saved: { mode: 'ALWAYS' } },
            { why: 'a stored CLOCKED rule as it is', draft: clockedDraft, saved: clocked },
            { why: 'a CLOCKED window of one tick, leaving out one that ends before it starts',
                draft: { ...clockedDraft, ranges: [{ start: '0', end: '10' }, { start: '5', end: '5' }, { start: '9', end: '3' }] },
                saved: { mode: 'CLOCKED', ranges: [{ start: 0, end: 10 }, { start: 5, end: 5 }], window_cycle_ticks: 60 } },
            { why: 'no CLOCKED window with an empty or unwhole field, never making a value up',
                draft: { ...clockedDraft, ranges: [{ start: '', end: '10' }, { start: '1.5', end: '3' }, { start: ' 4 ', end: '6' }] },
                saved: { mode: 'CLOCKED', ranges: [{ start: 4, end: 6 }], window_cycle_ticks: 60 } },
            ...['', '0', '-5', 'abc', '1.5'].map((windowCycleDuration): Saving => ({ why: `no CLOCKED period of ${JSON.stringify(windowCycleDuration)}`,
                draft: { ...clockedDraft, windowCycleDuration }, saved: { mode: 'CLOCKED', ranges: clocked.ranges } })),
            { why: 'a CONDITIONAL rule with its latch', draft: conditionalDraft, saved: conditional },
            { why: 'no latch for a CONDITIONAL rule whose latch is off', draft: { ...conditionalDraft, latchEnabled: false }, saved: { mode: 'CONDITIONAL', rule_set: ruleSet } },
            { why: 'no latch for a CONDITIONAL rule without a release condition', draft: { ...conditionalDraft, releaseCondition: undefined },
                saved: { mode: 'CONDITIONAL', rule_set: ruleSet } },
        ];
        for (const { draft, saved } of cases) {
            // strict: a field left out is not there at all, not even as undefined
            expect(buildEnableControlOverride(draft)).toStrictEqual(saved);
        }
    });
});

describe('enableControlDraftChanged', () => {
    /** Clocked picked on a new rule, with nothing typed yet */
    const newClocked: EnableControlDraft = { ...enableControlDraftOf(), mode: 'CLOCKED' };
    const inverted: EnableControlOverride = { mode: 'CLOCKED', ranges: [{ start: 10, end: 0 }, { start: 20, end: 30 }] };

    it('compares edits to the initial draft', () => {
        const cases: { why: string; draft: EnableControlDraft; initial: EnableControlDraft; changed: boolean }[] = [
            { why: 'an untouched draft of no rule', draft: enableControlDraftOf(), initial: enableControlDraftOf(), changed: false },
            { why: 'an untouched draft of ALWAYS', draft: enableControlDraftOf({ mode: 'ALWAYS' }), initial: alwaysDraft, changed: false },
            { why: 'an untouched draft of CLOCKED with an inverted range', draft: enableControlDraftOf(inverted), initial: enableControlDraftOf(inverted), changed: false },
            { why: 'an untouched draft of CONDITIONAL', draft: enableControlDraftOf(conditional), initial: conditionalDraft, changed: false },
            { why: 'another mode', draft: { ...clockedDraft, mode: 'ALWAYS' }, initial: clockedDraft, changed: true },
            { why: 'another range end', draft: { ...clockedDraft, ranges: [{ start: '0', end: '11' }, { start: '20', end: '30' }] }, initial: clockedDraft, changed: true },
            { why: 'another rule set', draft: { ...conditionalDraft, ruleSet: createDefaultRuleSet() }, initial: conditionalDraft, changed: true },
            { why: 'the latch turned off', draft: { ...conditionalDraft, latchEnabled: false }, initial: conditionalDraft, changed: true },
            { why: 'another range while ALWAYS is picked, as the save leaves ranges out', draft: { ...alwaysDraft, ranges: [{ start: '5', end: '50' }] }, initial: alwaysDraft,
                changed: false },
            { why: 'another "Repeat every"', draft: { ...clockedDraft, windowCycleDuration: '61' }, initial: clockedDraft, changed: true },
            { why: 'a "Repeat every" changed back to what it was', draft: { ...clockedDraft, windowCycleDuration: '60' }, initial: clockedDraft, changed: false },
            { why: 'a half-typed window while Clocked is picked, which the save would leave out', draft: { ...clockedDraft, ranges: [...clockedDraft.ranges, { start: '5', end: '' }] },
                initial: clockedDraft, changed: true },
            { why: 'an unwhole "Repeat every" while Clocked is picked, which the save would leave out', draft: { ...clockedDraft, windowCycleDuration: 'x' }, initial: clockedDraft, changed: true },
            { why: 'a half-typed window in a new Clocked rule', draft: { ...newClocked, ranges: [{ start: '12', end: '' }] }, initial: newClocked, changed: true },
            { why: 'a new Clocked rule with nothing typed', draft: newClocked, initial: newClocked, changed: false },
        ];
        for (const { draft, initial, changed } of cases) {
            expect(enableControlDraftChanged(draft, initial)).toBe(changed);
        }
    });
});

describe('enableControlOverrideChanged', () => {
    // false for a Save of the rule as it was opened, so that Save changes nothing
    it('compares the saved override to the stored rule', () => {
        const cases: { why: string; saved: EnableControlOverride | undefined; stored: EnableControlOverride | undefined; changed: boolean }[] = [
            { why: 'a Save of ALWAYS as it was opened', saved: { mode: 'ALWAYS' }, stored: { mode: 'ALWAYS' }, changed: false },
            { why: 'a Save of no rule over none', saved: undefined, stored: undefined, changed: false },
            { why: 'a Save of no rule over a stored AUTO rule', saved: undefined, stored: { mode: 'AUTO' }, changed: false },
            { why: 'a Save of a CLOCKED rule as the form built it', saved: buildEnableControlOverride(clockedDraft), stored: clocked, changed: false },
            { why: 'another rule', saved: clocked, stored: { mode: 'ALWAYS' }, changed: true },
            { why: 'Clear Override on a stored rule', saved: undefined, stored: { mode: 'ALWAYS' }, changed: true },
            { why: 'a rule where there was none', saved: { mode: 'ALWAYS' }, stored: undefined, changed: true },
        ];
        for (const { saved, stored, changed } of cases) {
            expect(enableControlOverrideChanged(saved, stored)).toBe(changed);
        }
    });
});

const ids = (source: 'machine' | 'belt' | 'chest', sink: 'machine' | 'belt' | 'chest') => templatesFor(source, sink).map((t) => t.id);

describe('templatesFor', () => {
    it('offers each template only where the machine it reads is', () => {
        expect(ids('machine', 'machine')).toEqual(['source-output-full', 'destination-below-limit', 'latched-output-drain']);
        expect(ids('belt', 'machine')).toEqual(['destination-below-limit']);
        expect(ids('machine', 'chest')).toEqual(['source-output-full', 'latched-output-drain']);
        expect(ids('chest', 'belt')).toEqual([]);
    });
});

describe('templateRule', () => {
    const item = 'electromagnetic-science-pack';
    /** On while all of the conditions hold, as each template's rule sets are */
    const allOf = (...rules: Condition[]): RuleSet => ({ operator: 'AND', rules });

    it('builds templates accepted by the engine', () => {
        const cases: { id: RuleTemplateId; why: string; amount: number; made: ReturnType<typeof templateRule> }[] = [
            { id: 'source-output-full', why: 'when the source is Output full', amount: 32, made: {
                ruleSet: allOf({ left: { type: 'MACHINE_STATUS', entity: 'SOURCE', status: 'OUTPUT_FULL' }, operator: '==', right: { type: 'CONSTANT', value: 1 } }),
            } },
            { id: 'destination-below-limit', why: 'for the item', amount: 32, made: {
                ruleSet: allOf({
                    left: { type: 'INVENTORY_ITEM', entity: 'SINK', item_name: item },
                    operator: '<',
                    right: { type: 'AUTOMATED_INSERTION_LIMIT', entity: 'SINK', item_name: item },
                }),
            } },
            { id: 'latched-output-drain', why: 'at the amount, until the output block', amount: 24, made: {
                ruleSet: allOf({ left: { type: 'INVENTORY_ITEM', entity: 'SOURCE', item_name: item }, operator: '>=', right: { type: 'CONSTANT', value: 24 } }),
                release: allOf({ left: { type: 'INVENTORY_ITEM', entity: 'SOURCE', item_name: item }, operator: '<', right: { type: 'OUTPUT_BLOCK', entity: 'SOURCE' } }),
            } },
        ];
        for (const { id, amount, made } of cases) {
            const rule = templateRule(id, { item, amount });
            expect(rule).toEqual(made);
            const enable_control = { mode: 'CONDITIONAL' as const, rule_set: rule.ruleSet, ...(rule.release && { latch: { release: rule.release } }) };
            const inserter = { source: { type: 'machine', id: 1 }, sink: { type: 'machine', id: 2 }, stack_size: 16, overrides: { enable_control } };
            expect(InserterConfigSchema.safeParse(inserter).success).toBe(true);
        }
    });
});

describe('defaultAmount', () => {
    it('uses two effective hands when the selected template needs them', () => {
        const cases = [
            [{ prototype: 'bulk-inserter', quality: 'normal' }, 24],
            [{ prototype: 'fast-inserter', quality: 'normal' }, 8],
            [{ prototype: 'bulk-inserter', stack_size: 8 }, 16],
        ] as const;
        for (const [inserter, expected] of cases) {
            expect(defaultAmount(effectiveInserterStackSize(inserter))).toBe(expected);
        }
    });

    it('is two hands of the inserter', () => {
        expect(defaultAmount(16)).toBe(32);
        expect(defaultAmount(12)).toBe(24);
        expect(defaultAmount(undefined)).toBe(32);
    });
});

describe('replacedCount and isDefaultRuleSet', () => {
    it('counts the conditions in groups too', () => {
        const ruleSet: RuleSet = { operator: 'OR', rules: [createDefaultStatusCondition(), { operator: 'AND', rules: [createDefaultStatusCondition(), createDefaultStatusCondition()] }] };
        expect(replacedCount(ruleSet)).toBe(3);
        expect(replacedCount(createDefaultRuleSet())).toBe(1);
    });

    it('knows the rule set a new Conditional rule starts with', () => {
        expect(isDefaultRuleSet(createDefaultRuleSet())).toBe(true);
        expect(isDefaultRuleSet({ operator: 'AND', rules: [createDefaultStatusCondition()] })).toBe(false);
        expect(isDefaultRuleSet({ ...createDefaultRuleSet(), operator: 'OR' })).toBe(false);
    });
});

const windows = { 'inserter:1': [{ start: 12, end: 20 }, { start: 80, end: 95 }], 'inserter:2': [] };
const results = { cycleTicks: 132, windowCycleTicks: 264, windows };
const check = { cycleTicks: 130, windowCycleTicks: 260 };

describe('ruleTimingOf', () => {
    it('takes the clock on Results before the check', () => {
        expect(ruleTimingOf({ results, check })).toEqual({ cycleTicks: 132, windowCycleTicks: 264, from: 'results', windows });
    });

    it('takes the check alone, with no windows', () => {
        expect(ruleTimingOf({ results: null, check })).toEqual({ cycleTicks: 130, windowCycleTicks: 260, from: 'check', windows: null });
    });

    it('knows nothing with neither', () => {
        expect(ruleTimingOf({ results: null, check: null })).toEqual(NO_TIMING);
    });
});

describe('entityKey', () => {
    it('keys inserters and drills as the engine does', () => {
        expect(entityKey('inserter', 3)).toBe('inserter:3');
        expect(entityKey('drill', 1)).toBe('drill:1');
    });
});

describe('plannedWindowsOf', () => {
    const timing = ruleTimingOf({ results, check: null });

    it('gives the entity\'s windows from Results', () => {
        expect(plannedWindowsOf(timing, 'inserter:1')).toEqual([{ start: 12, end: 20 }, { start: 80, end: 95 }]);
    });

    it('keeps a window that wraps past the end of the period as two ranges', () => {
        const wrapped: RuleTiming = { ...timing, windows: { 'inserter:1': [{ start: 250, end: 263 }, { start: 0, end: 5 }] } };
        expect(plannedWindowsOf(wrapped, 'inserter:1')).toEqual([{ start: 0, end: 5 }, { start: 250, end: 263 }]);
    });

    it('widens a part that ends at tick 0 to ticks 0–1, which a rule can hold', () => {
        const atZero: RuleTiming = { ...timing, windows: { 'inserter:1': [{ start: 250, end: 263 }, { start: 0, end: 0 }] } };
        expect(plannedWindowsOf(atZero, 'inserter:1')).toEqual([{ start: 0, end: 1 }, { start: 250, end: 263 }]);
        const single: RuleTiming = { ...timing, windows: { 'inserter:1': [{ start: 0, end: 0 }] } };
        expect(plannedWindowsOf(single, 'inserter:1')).toEqual([{ start: 0, end: 1 }]);
    });

    it('is null for a missing key, an entity with no window, a fractional period, or a check', () => {
        expect(plannedWindowsOf(timing, 'inserter:9')).toBeNull();
        expect(plannedWindowsOf(timing, 'inserter:2')).toBeNull();
        expect(plannedWindowsOf({ ...timing, windowCycleTicks: 550.957 }, 'inserter:1')).toBeNull();
        expect(plannedWindowsOf({ ...timing, from: 'check' }, 'inserter:1')).toBeNull();
        expect(plannedWindowsOf(NO_TIMING, 'inserter:1')).toBeNull();
    });
});

describe('ticksText', () => {
    it('prints whole ticks as they are and others with 3 decimals', () => {
        expect(ticksText(264)).toBe('264');
        expect(ticksText(264.5)).toBe('264.500');
    });
});

describe('accessible Enable rule labels', () => {
    it('includes the visible text in the edit action and keeps the full rule in the tooltip', () => {
        const longClocked: EnableControlOverride = {
            mode: 'CLOCKED', ranges: [{ start: 1234567890, end: 12345678901234 }, { start: 1, end: 2 }],
        };
        const longConditional: EnableControlOverride = {
            mode: 'CONDITIONAL', rule_set: { ...ruleSet, rules: Array.from({ length: 1000 }, () => createDefaultStatusCondition()) },
            latch: { release },
        };
        for (const override of [undefined, clocked, conditional, { mode: 'ALWAYS' } as const, longClocked, longConditional]) {
            const description = describeEnableRule(override);
            const limit = override?.mode === 'CONDITIONAL' ? CONDITIONAL_CHIP_MAX_CHARS : ENABLE_CHIP_MAX_CHARS;
            expect(description.chip.length).toBeLessThanOrEqual(limit);
            expect(enableChipAriaLabel('Inserter 3', description)).toBe(`${description.chip}, Inserter 3. Edit rule`);
        }

        const shortened = describeEnableRule(longClocked);
        expect(shortened.chip).toHaveLength(ENABLE_CHIP_MAX_CHARS);
        expect(shortened.chip).toMatch(/…$/);
        expect(enableChipTooltip('inserter', shortened)).toBe('Clocked 1234567890–12345678901234, 1–2 ticks');
        expect(enableChipTooltip('inserter', describeEnableRule({ mode: 'ALWAYS' }, { forcedAlways: true }))).toBe('Always on (set by Exclude from LCM)');
    });

    it('explains Auto for both kinds of entity without hiding the rule editor', () => {
        const description = describeEnableRule(undefined);
        expect(enableChipAriaLabel('Drill 2', description)).toBe('Enable: Auto, Drill 2. Edit rule');
        for (const entity of ['inserter', 'drill'] as const) {
            expect(enableChipTooltip(entity, description))
                .toBe(`Auto: the generator decides when this ${entity} runs. You don't need to change it. Click to set your own rule.`);
        }
    });
});
