import { configFormatProblem, withConfigFormat, itemRef as fixtureItem } from 'clock-generator/light';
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
import { CONDITIONAL_CHIP_MAX_CHARS, ENABLE_CHIP_MAX_CHARS, describeEnableRule } from './enableRuleLabel';
import { ruleProblemsOf } from './ruleProblems';
import { InserterConfigSchema, parseConfigFromJson } from 'clock-generator/browser';
import { effectiveInserterStackSize } from './inserterMetadata';
import { defaultAmount, isDefaultRuleSet, replacedCount, templateRule, templatesFor, type RuleTemplateId } from './ruleTemplates';
import { ruleSentenceOf, windowCycleLineOf } from './ruleSentence';
import { entityKey, NO_TIMING, plannedWindowsOf, ruleTimingOf, ticksText, type RuleTiming } from './ruleTiming';

const rule_set = { operator: 'OR', rules: [] } as unknown as RuleSet;
const release = { operator: 'AND', rules: [] } as unknown as RuleSet;

const clocked: EnableControlOverride = { mode: 'CLOCKED', ranges: [{ start: 0, end: 10 }, { start: 20, end: 30 }], window_cycle_ticks: 60 };
const clocked_windows = [{ start: '0', end: '10' }, { start: '20', end: '30' }];
const conditional: EnableControlOverride = { mode: 'CONDITIONAL', rule_set, latch: { release } };

/** The form as it opens on each stored rule; a row edits a copy */
const clocked_draft = enableControlDraftOf(clocked);
const conditional_draft = enableControlDraftOf(conditional);
const always_draft = enableControlDraftOf({ mode: 'ALWAYS' });

describe('enableControlDraftOf', () => {
    it('starts from AUTO, one empty enable window, no period and the default rule set when there is no rule', () => {
        expect(enableControlDraftOf()).toEqual({
            mode: 'AUTO',
            ranges: [{ start: '', end: '' }],
            window_cycle_duration: '',
            rule_set: createDefaultRuleSet(),
            latch_enabled: false,
            release_condition: undefined,
        });
    });

    /** The clock's wake windows for the entity and its window cycle, and the same as the form shows them */
    const planned = { ranges: [{ start: 12, end: 20 }, { start: 80, end: 95 }], window_cycle_ticks: 264 };
    const planned_windows = [{ start: '12', end: '20' }, { start: '80', end: '95' }];

    it('initializes the draft from the saved rule or current plan', () => {
        const cases: { why: string; stored?: EnableControlOverride; plan?: typeof planned; draft: Partial<EnableControlDraft> }[] = [
            { why: 'takes the fields of a stored CLOCKED rule', stored: clocked, draft: { mode: 'CLOCKED', ranges: clocked_windows, window_cycle_duration: '60' } },
            { why: 'takes the fields of a stored CONDITIONAL rule', stored: conditional, draft: { mode: 'CONDITIONAL', rule_set, latch_enabled: true, release_condition: release } },
            { why: 'starts the Clocked fields of no rule from the clock\'s windows and period', plan: planned, draft: { mode: 'AUTO', ranges: planned_windows, window_cycle_duration: '264' } },
            { why: 'starts the Clocked fields of an ALWAYS rule from the clock\'s windows and period', stored: { mode: 'ALWAYS' }, plan: planned,
                draft: { mode: 'ALWAYS', ranges: planned_windows, window_cycle_duration: '264' } },
            { why: 'starts the Clocked fields of a CONDITIONAL rule from the clock\'s windows and period', stored: conditional, plan: planned,
                draft: { mode: 'CONDITIONAL', ranges: planned_windows, window_cycle_duration: '264' } },
            { why: 'keeps a stored Clocked rule\'s own windows and period over the clock\'s', stored: clocked, plan: planned,
                draft: { mode: 'CLOCKED', ranges: clocked_windows, window_cycle_duration: '60' } },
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
            { why: 'only the mode for ALWAYS', draft: { ...clocked_draft, mode: 'ALWAYS' }, saved: { mode: 'ALWAYS' } },
            { why: 'a stored CLOCKED rule as it is', draft: clocked_draft, saved: clocked },
            { why: 'a CLOCKED window of one tick, leaving out one that ends before it starts',
                draft: { ...clocked_draft, ranges: [{ start: '0', end: '10' }, { start: '5', end: '5' }, { start: '9', end: '3' }] },
                saved: { mode: 'CLOCKED', ranges: [{ start: 0, end: 10 }, { start: 5, end: 5 }], window_cycle_ticks: 60 } },
            { why: 'no CLOCKED window with an empty or unwhole field, never making a value up',
                draft: { ...clocked_draft, ranges: [{ start: '', end: '10' }, { start: '1.5', end: '3' }, { start: ' 4 ', end: '6' }] },
                saved: { mode: 'CLOCKED', ranges: [{ start: 4, end: 6 }], window_cycle_ticks: 60 } },
            ...['', '0', '-5', 'abc', '1.5'].map((window_cycle_duration): Saving => ({ why: `no CLOCKED period of ${JSON.stringify(window_cycle_duration)}`,
                draft: { ...clocked_draft, window_cycle_duration }, saved: { mode: 'CLOCKED', ranges: clocked.ranges } })),
            { why: 'a CONDITIONAL rule with its latch', draft: conditional_draft, saved: conditional },
            { why: 'no latch for a CONDITIONAL rule whose latch is off', draft: { ...conditional_draft, latch_enabled: false }, saved: { mode: 'CONDITIONAL', rule_set } },
            { why: 'no latch for a CONDITIONAL rule without a release condition', draft: { ...conditional_draft, release_condition: undefined },
                saved: { mode: 'CONDITIONAL', rule_set } },
        ];
        for (const { draft, saved } of cases) {
            // strict: a field left out is not there at all, not even as undefined
            expect(buildEnableControlOverride(draft)).toStrictEqual(saved);
        }
    });
});

describe('enableControlDraftChanged', () => {
    /** Clocked picked on a new rule, with nothing typed yet */
    const new_clocked: EnableControlDraft = { ...enableControlDraftOf(), mode: 'CLOCKED' };
    const inverted: EnableControlOverride = { mode: 'CLOCKED', ranges: [{ start: 10, end: 0 }, { start: 20, end: 30 }] };

    it('compares edits to the initial draft', () => {
        const cases: { why: string; draft: EnableControlDraft; initial: EnableControlDraft; changed: boolean }[] = [
            { why: 'an untouched draft of no rule', draft: enableControlDraftOf(), initial: enableControlDraftOf(), changed: false },
            { why: 'an untouched draft of ALWAYS', draft: enableControlDraftOf({ mode: 'ALWAYS' }), initial: always_draft, changed: false },
            { why: 'an untouched draft of CLOCKED with an inverted range', draft: enableControlDraftOf(inverted), initial: enableControlDraftOf(inverted), changed: false },
            { why: 'an untouched draft of CONDITIONAL', draft: enableControlDraftOf(conditional), initial: conditional_draft, changed: false },
            { why: 'another mode', draft: { ...clocked_draft, mode: 'ALWAYS' }, initial: clocked_draft, changed: true },
            { why: 'another range end', draft: { ...clocked_draft, ranges: [{ start: '0', end: '11' }, { start: '20', end: '30' }] }, initial: clocked_draft, changed: true },
            { why: 'another rule set', draft: { ...conditional_draft, rule_set: createDefaultRuleSet() }, initial: conditional_draft, changed: true },
            { why: 'the latch turned off', draft: { ...conditional_draft, latch_enabled: false }, initial: conditional_draft, changed: true },
            { why: 'another range while ALWAYS is picked, as the save leaves ranges out', draft: { ...always_draft, ranges: [{ start: '5', end: '50' }] }, initial: always_draft,
                changed: false },
            { why: 'another "Repeat every"', draft: { ...clocked_draft, window_cycle_duration: '61' }, initial: clocked_draft, changed: true },
            { why: 'a "Repeat every" changed back to what it was', draft: { ...clocked_draft, window_cycle_duration: '60' }, initial: clocked_draft, changed: false },
            { why: 'a half-typed window while Clocked is picked, which the save would leave out', draft: { ...clocked_draft, ranges: [...clocked_draft.ranges, { start: '5', end: '' }] },
                initial: clocked_draft, changed: true },
            { why: 'an unwhole "Repeat every" while Clocked is picked, which the save would leave out', draft: { ...clocked_draft, window_cycle_duration: 'x' }, initial: clocked_draft, changed: true },
            { why: 'a half-typed window in a new Clocked rule', draft: { ...new_clocked, ranges: [{ start: '12', end: '' }] }, initial: new_clocked, changed: true },
            { why: 'a new Clocked rule with nothing typed', draft: new_clocked, initial: new_clocked, changed: false },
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
            { why: 'a Save of a CLOCKED rule as the form built it', saved: buildEnableControlOverride(clocked_draft), stored: clocked, changed: false },
            { why: 'only reordered latch keys', saved: { ...conditional, latch: { release: { rules: [], operator: release.operator } } }, stored: conditional, changed: false },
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
    const item = fixtureItem('electromagnetic-science-pack');
    /** On while all of the conditions hold, as each template's rule sets are */
    const allOf = (...rules: Condition[]): RuleSet => ({ operator: 'AND', rules });

    it('builds templates accepted by the engine', () => {
        const cases: { id: RuleTemplateId; why: string; amount: number; made: ReturnType<typeof templateRule> }[] = [
            { id: 'source-output-full', why: 'when the source is Output full', amount: 32, made: {
                rule_set: allOf({ left: { type: 'MACHINE_STATUS', entity: 'SOURCE', status: 'OUTPUT_FULL' }, operator: '==', right: { type: 'CONSTANT', value: 1 } }),
            } },
            { id: 'destination-below-limit', why: 'for the item', amount: 32, made: {
                rule_set: allOf({
                    left: { type: 'INVENTORY_ITEM', entity: 'SINK', item_name: item },
                    operator: '<',
                    right: { type: 'AUTOMATED_INSERTION_LIMIT', entity: 'SINK', item_name: item },
                }),
            } },
            { id: 'latched-output-drain', why: 'at the amount, until the output block', amount: 24, made: {
                rule_set: allOf({ left: { type: 'INVENTORY_ITEM', entity: 'SOURCE', item_name: item }, operator: '>=', right: { type: 'CONSTANT', value: 24 } }),
                release: allOf({ left: { type: 'INVENTORY_ITEM', entity: 'SOURCE', item_name: item }, operator: '<', right: { type: 'OUTPUT_BLOCK', entity: 'SOURCE' } }),
            } },
        ];
        for (const { id, amount, made } of cases) {
            const rule = templateRule(id, { item, amount });
            expect(rule).toEqual(made);
            const enable_control = { mode: 'CONDITIONAL' as const, rule_set: rule.rule_set, ...(rule.release && { latch: { release: rule.release } }) };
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
        const rule_set: RuleSet = { operator: 'OR', rules: [createDefaultStatusCondition(), { operator: 'AND', rules: [createDefaultStatusCondition(), createDefaultStatusCondition()] }] };
        expect(replacedCount(rule_set)).toBe(3);
        expect(replacedCount(createDefaultRuleSet())).toBe(1);
    });

    it('knows the rule set a new Conditional rule starts with', () => {
        expect(isDefaultRuleSet(createDefaultRuleSet())).toBe(true);
        expect(isDefaultRuleSet({ operator: 'AND', rules: [createDefaultStatusCondition()] })).toBe(false);
        expect(isDefaultRuleSet({ ...createDefaultRuleSet(), operator: 'OR' })).toBe(false);
    });
});

const windows = { 'inserter:1': [{ start: 12, end: 20 }, { start: 80, end: 95 }], 'inserter:2': [] };
const results = { cycle_ticks: 132, window_cycle_ticks: 264, windows };
const check = { cycle_ticks: 130, window_cycle_ticks: 260 };

describe('ruleTimingOf', () => {
    it('takes the clock on Results before the check', () => {
        expect(ruleTimingOf({ results, check })).toEqual({ cycle_ticks: 132, window_cycle_ticks: 264, from: 'results', windows });
    });

    it('divides the period of a rounded clock, not the length that was planned', () => {
        const rounded = ruleTimingOf({ results: { cycle_ticks: 108.25, window_cycle_ticks: 216, windows }, check: null });
        expect(windowCycleLineOf(rounded)).toContain('Period: 216 ticks, in 2 output cycles of 108 ticks.');
    });

    it('takes the check alone, with no windows', () => {
        expect(ruleTimingOf({ results: null, check })).toEqual({ cycle_ticks: 130, window_cycle_ticks: 260, from: 'check', windows: null });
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
        expect(plannedWindowsOf(timing, 'inserter:1')).toEqual({ ranges: [{ start: 12, end: 20 }, { start: 80, end: 95 }], window_cycle_ticks: 264 });
    });

    it.each(['inserter:1', 'drill:1'])('gives %s on a counter of its own its windows with their repeat', key => {
        const own = (own_clock: boolean) => ({ [key]: { kind: 'own-windows' as const, modulus: 100, own_clock,
            window: { start: 0, end: 5 }, windows: [{ start: 0, end: 5 }, { start: 40, end: 40 }] } });
        const ranges = [{ start: 0, end: 5 }, { start: 40, end: 40 }];
        const planned = plannedWindowsOf(ruleTimingOf({ results: { ...results, windows: {}, inserter_clocks: own(true) }, check: null }), key);
        expect(planned).toEqual({ ranges, window_cycle_ticks: 100 });
        expect(enableControlDraftOf(undefined, planned)).toMatchObject({ window_cycle_duration: '100' });
        // the clock's own cycle need not be whole for it
        expect(plannedWindowsOf(ruleTimingOf({ results: { ...results, window_cycle_ticks: 550.957, inserter_clocks: own(true) }, check: null }), key)).toEqual(planned);
        // one on the counter of the clock is in the windows of the clock
        expect(plannedWindowsOf(ruleTimingOf({ results: { ...results, windows: {}, inserter_clocks: own(false) }, check: null }), key)).toBeNull();
    });

    it('keeps a window that wraps past the end of the period as two ranges', () => {
        const wrapped: RuleTiming = { ...timing, windows: { 'inserter:1': [{ start: 250, end: 263 }, { start: 0, end: 5 }] } };
        expect(plannedWindowsOf(wrapped, 'inserter:1')).toEqual({ ranges: [{ start: 0, end: 5 }, { start: 250, end: 263 }], window_cycle_ticks: 264 });
    });

    it.each(['inserter', 'drill'] as const)('preserves tick zero through %s rule edits, copying and reopening', entity_type => {
        const key = entityKey(entity_type, 1);
        const zero = { start: 0, end: 0 };
        const ore = fixtureItem('iron-ore');
        for (const ranges of [[zero], [zero, { start: 250, end: 263 }]]) {
            const results_timing = { ...timing, windows: { [key]: [...ranges].reverse() } };
            const copied = plannedWindowsOf(results_timing, key);
            expect(copied).toEqual({ ranges, window_cycle_ticks: 264 });
            const typed = ranges.map(({ start, end }) => ({ start: String(start), end: String(end) }));
            for (const draft of [
                { ...clocked_draft, ranges: typed, window_cycle_duration: '264' },
                { ...enableControlDraftOf(undefined, copied), mode: 'CLOCKED' as const },
            ]) {
                expect(ruleProblemsOf(draft, { entity_type, id_prefix: 'test' })).toEqual([]);
                const overrides = { enable_control: buildEnableControlOverride(draft) };
                const saved = JSON.stringify(withConfigFormat({
                    setpoint: { item: ore, items_per_second: 1, copies: 1 }, machines: [], belts: [],
                    chests: [{ id: 1, type: 'buffer-chest', storage_size: 48, item_filter: ore }],
                    drills: { configs: [{ id: 1, type: 'electric-mining-drill', mined_item_name: ore, speed_bonus: 0, productivity: 0,
                        target: { type: 'chest', id: 1 }, overrides }] },
                    inserters: [{ source: { id: 1, type: 'chest' }, sink: { id: 1, type: 'machine' }, stack_size: 4, overrides }],
                }));
                expect(configFormatProblem(JSON.parse(saved))).toBeNull();
                const config = parseConfigFromJson(saved);
                const row = entity_type === 'drill' ? config.drills?.configs[0] : config.inserters[0];
                const control = row?.overrides?.enable_control;
                if (control?.mode !== 'CLOCKED') throw new Error('Expected a clocked override');
                expect(enableControlDraftOf(control)).toMatchObject({ ranges: typed, window_cycle_duration: '264' });
            }
        }
    });

    it('is null for a missing key, an entity with no window, a fractional period, or a check', () => {
        expect(plannedWindowsOf(timing, 'inserter:9')).toBeNull();
        expect(plannedWindowsOf(timing, 'inserter:2')).toBeNull();
        expect(plannedWindowsOf({ ...timing, window_cycle_ticks: 550.957 }, 'inserter:1')).toBeNull();
        expect(plannedWindowsOf({ ...timing, from: 'check' }, 'inserter:1')).toBeNull();
        expect(plannedWindowsOf(NO_TIMING, 'inserter:1')).toBeNull();
    });
});

describe('ruleSentenceOf', () => {
    it('lists enable windows, and those left out, with commas and a last "and"', () => {
        const ranges = [{ start: 12, end: 20 }, { start: 40, end: 40 }, { start: 80, end: 95 }];
        const sentence = (count: number) => ruleSentenceOf(
            { mode: 'CLOCKED', ranges: ranges.slice(0, count), window_cycle_ticks: 264 },
            { itemLabel: String, invalid_windows: [4, 5, 6].slice(0, count) },
        );
        expect([1, 2, 3].map(sentence)).toEqual([
            'On at ticks 12–20 of every 264 ticks. Enable window 4 is left out until its problem is fixed.',
            'On at ticks 12–20 and 40 of every 264 ticks. Enable windows 4 and 5 are left out until their problems are fixed.',
            'On at ticks 12–20, 40 and 80–95 of every 264 ticks. Enable windows 4, 5 and 6 are left out until their problems are fixed.',
        ]);
    });
});

describe('ticksText', () => {
    it('prints whole ticks as they are and others with 3 decimals', () => {
        expect(ticksText(264)).toBe('264');
        expect(ticksText(264.5)).toBe('264.500');
    });
});

describe('Enable rule chips', () => {
    it('keeps the chip within its limit and the full rule in the summary', () => {
        const long_clocked: EnableControlOverride = {
            mode: 'CLOCKED', ranges: [{ start: 1234567890, end: 12345678901234 }, { start: 1, end: 2 }],
        };
        const long_conditional: EnableControlOverride = {
            mode: 'CONDITIONAL', rule_set: { ...rule_set, rules: Array.from({ length: 1000 }, () => createDefaultStatusCondition()) },
            latch: { release },
        };
        for (const override of [undefined, clocked, conditional, { mode: 'ALWAYS' } as const, long_clocked, long_conditional]) {
            const description = describeEnableRule(override);
            const limit = override?.mode === 'CONDITIONAL' ? CONDITIONAL_CHIP_MAX_CHARS : ENABLE_CHIP_MAX_CHARS;
            expect(description.chip.length).toBeLessThanOrEqual(limit);
        }

        const shortened = describeEnableRule(long_clocked);
        expect(shortened.chip).toHaveLength(ENABLE_CHIP_MAX_CHARS);
        expect(shortened.chip).toMatch(/…$/);
        expect(shortened.summary).toBe('Clocked 1234567890–12345678901234, 1–2 ticks');
        expect(describeEnableRule({ mode: 'ALWAYS' }).summary).toBe('Always on');
        expect(describeEnableRule(undefined).chip).toBe('Enable: Automatic');
    });
});
