import { describe, expect, it } from 'vitest';
import { createDefaultRuleSet } from '../components/ruleSetUtils';
import { windowFieldName } from './a11yLabels';
import type { Condition, RuleSet } from './configForm/formData';
import { enableControlDraftOf, type EnableControlDraft } from './enableControlDraft';
import { blockedSummaryOf, itemFieldName, PROBLEM_TEXT, REPEAT_LABEL, ruleProblemsOf, ruleWindowCycleOf } from './ruleProblems';
import { NO_TIMING, type RuleTiming } from './ruleTiming';

const known: RuleTiming = { cycle_ticks: 132, window_cycle_ticks: 264, from: 'check', windows: null };
const ctx = { entity_type: 'inserter' as const, id_prefix: 'p' };
const { enterTick, wholeTick, endBeforeStart, pastWindowCycle } = PROBLEM_TEXT;

const clockedDraft = (ranges: [string, string][], window_cycle_duration = ''): EnableControlDraft => ({
    ...enableControlDraftOf(),
    mode: 'CLOCKED',
    ranges: ranges.map(([start, end]) => ({ start, end })),
    window_cycle_duration,
});

/** Each problem as its field and its text */
const texts = (draft: EnableControlDraft, context = ctx) => ruleProblemsOf(draft, context).map((p) => [p.field, p.text]);
/** The start or end field of wake window n */
const start = (n = 1) => windowFieldName('start', n);
const end = (n = 1) => windowFieldName('end', n);

describe('ruleProblemsOf, Clocked', () => {
    it('reports invalid rule fields and accepts supported rule shapes', () => {
        const cases: [string, [string, string][], string, string[][]][] = [
            ['asks for a tick in an empty field', [['', '20']], '', [[start(), enterTick]]],
            ['asks for a whole number instead of "abc"', [['0', 'abc']], '', [[end(), wholeTick]]],
            ['asks for a whole number instead of "-1"', [['0', '-1']], '', [[end(), wholeTick]]],
            ['asks for a whole number instead of "1.5"', [['0', '1.5']], '', [[end(), wholeTick]]],
            ['refuses an end before the start, and names the start', [['10', '5']], '', [[end(), endBeforeStart(10)]]],
            ['takes an end equal to the start (one tick)', [['12', '12']], '', []],
            ['accepts tick zero alone in a one-tick cycle', [['0', '0']], '1', []],
            ['rejects a positive start with end zero', [['1', '0']], '', [[end(), endBeforeStart(1)]]],
            ['takes any tick when there is no "Repeat every", as the window cycles of the clocks differ', [['0', '131'], ['140', '150'], ['300', '310']], '', []],
            // window 1 ends on the last tick of the repeat, window 2 one past it, window 3 starts past it
            ['checks the ticks against a valid "Repeat every"', [['0', '263'], ['0', '264'], ['264', '265']], '264',
                [[end(2), pastWindowCycle(264)], [start(3), pastWindowCycle(264)], [end(3), pastWindowCycle(264)]]],
            ['refuses a "Repeat every" of 0', [['0', '5']], '0', [[REPEAT_LABEL, PROBLEM_TEXT.repeat]]],
            ['refuses a negative "Repeat every"', [['0', '5']], '-3', [[REPEAT_LABEL, PROBLEM_TEXT.repeat]]],
            ['refuses a "Repeat every" of text', [['0', '5']], 'x', [[REPEAT_LABEL, PROBLEM_TEXT.repeat]]],
        ];
        for (const [, ranges, repeat, problems] of cases) {
            for (const entity_type of ['inserter', 'drill'] as const) {
                expect(ruleProblemsOf(clockedDraft(ranges, repeat), { entity_type, id_prefix: 'p' }).map((p) => [p.field, p.text])).toEqual(problems);
            }
        }
    });

    it('names the start an end is before, and tells the last tick of the period, one before its length', () => {
        expect(endBeforeStart(10)).toMatch(/ the start \(10\)\.$/);
        expect(pastWindowCycle(132)).toMatch(/ 132-tick window cycle: the last tick is 131\.$/);
    });

    it('draws the windows over the repeat, else over the window cycle of the clock, never over the output cycle', () => {
        expect(ruleWindowCycleOf({ window_cycle_duration: '100' }, known)).toBe(100);
        expect(ruleWindowCycleOf({ window_cycle_duration: '' }, known)).toBe(264);
        expect(ruleWindowCycleOf({ window_cycle_duration: '' }, NO_TIMING)).toBeNull();
        expect(ruleWindowCycleOf({ window_cycle_duration: '' }, { ...known, window_cycle_ticks: 137.739 })).toBeNull();
    });

    it('gives no problem to the fields of a mode that is not picked', () => {
        expect(texts({ ...clockedDraft([['', '']]), mode: 'ALWAYS' })).toEqual([]);
    });
});

describe('ruleProblemsOf, Conditional', () => {
    const empty = (type: 'INVENTORY_ITEM' | 'AUTOMATED_INSERTION_LIMIT'): Condition => ({
        left: { type, entity: 'SINK', item_name: null },
        operator: '<',
        right: { type, entity: 'SINK', item_name: null },
    });
    const conditionalDraft = (rule_set: RuleSet, release?: RuleSet): EnableControlDraft => ({
        ...enableControlDraftOf(),
        mode: 'CONDITIONAL',
        rule_set,
        latch_enabled: release !== undefined,
        release_condition: release,
    });
    /** The problem of the item picker left empty on this side of the condition at this path */
    const pickItem = (path: string, side: 'left' | 'right' = 'left') => [itemFieldName(path, side), PROBLEM_TEXT.pickItem];

    it('asks for an item on each side of a condition, in a group and in the release', () => {
        const rule_set: RuleSet = { operator: 'AND', rules: [empty('INVENTORY_ITEM'), { operator: 'OR', rules: [empty('AUTOMATED_INSERTION_LIMIT')] }] };
        expect(texts(conditionalDraft(rule_set, createDefaultRuleSet()))).toEqual([
            pickItem('rule.0'), pickItem('rule.0', 'right'), pickItem('rule.1.0'), pickItem('rule.1.0', 'right'), pickItem('release.0'),
        ]);
    });

    it('lets an item in the hand be left empty', () => {
        const rule_set: RuleSet = { operator: 'AND', rules: [{ left: { type: 'HAND_QUANTITY' }, operator: '>', right: { type: 'CONSTANT', value: 0 } }] };
        expect(texts(conditionalDraft(rule_set))).toEqual([]);
    });

    it('leaves the release alone while the latch is off', () => {
        expect(texts({ ...conditionalDraft(createDefaultRuleSet(), createDefaultRuleSet()), latch_enabled: false })).toEqual([pickItem('rule.0')]);
    });

    it('refuses a Conditional rule on a drill, first', () => {
        const problems = ruleProblemsOf(conditionalDraft(createDefaultRuleSet()), { ...ctx, entity_type: 'drill' });
        expect(problems[0]).toEqual({ field_id: 'p-mode-CONDITIONAL', field: 'Mode', text: PROBLEM_TEXT.drillConditional });
    });

    it('gives every problem its own field id', () => {
        const rule_set: RuleSet = { operator: 'AND', rules: [empty('INVENTORY_ITEM'), { operator: 'OR', rules: [empty('INVENTORY_ITEM')] }] };
        const ids = ruleProblemsOf(conditionalDraft(rule_set, rule_set), { ...ctx, entity_type: 'drill' }).map((p) => p.field_id);
        expect(new Set(ids).size).toBe(ids.length);
        const window_ids = ruleProblemsOf(clockedDraft([['', ''], ['', '']], 'x'), ctx).map((p) => p.field_id);
        expect(new Set(window_ids).size).toBe(window_ids.length);
    });
});

describe('field names', () => {
    it('names an item picker by its side and the condition\'s place', () => {
        expect(itemFieldName('rule.1', 'left')).toBe('Item, condition 2');
        expect(itemFieldName('rule.1.0', 'right')).toBe('Second item, condition 2.1');
        expect(itemFieldName('release.0', 'left')).toBe('Item, release condition 1');
    });

    it('names a tick field by its side and its enable window', () => {
        expect([start(), end(2)]).toEqual(['Start tick, enable window 1', 'End tick, enable window 2']);
    });
});

describe('ruleProblemsOf, order', () => {
    it('is reading order: start then end, window by window, then "Repeat every"', () => {
        expect(ruleProblemsOf(clockedDraft([['', ''], ['9', '3']], '0'), ctx).map((p) => p.field_id)).toEqual([
            'p-start-0', 'p-end-0', 'p-end-1', 'p-repeat',
        ]);
    });
});

describe('blockedSummaryOf', () => {
    it('counts the problems and names the first', () => {
        const problems = ruleProblemsOf(clockedDraft([['10', '5']]), ctx);
        expect(blockedSummaryOf(problems)).toBe(`Can't save yet: 1 problem. ${end()}: ${endBeforeStart(10)}`);
        expect(blockedSummaryOf([...problems, ...problems])).toMatch(/^Can't save yet: 2 problems\. /);
    });
});
