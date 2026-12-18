/**
 * What stops an enable rule from being saved, field by field, and the one thing worth a warning. Pure: the rule form
 * shows each problem under its field and refuses Save while there is one, so the saved rule never has a value the
 * player did not type.
 */
import { EnableControlMode, ValueReferenceType } from 'clock-generator/light';
import { isCondition } from '../components/ruleSetUtils';
import { windowFieldName } from './a11yLabels';
import type { RuleSet, ValueReference } from './configForm/formData';
import { repeatTicksOf, wholeTicksOf, type EnableControlDraft } from './enableControlDraft';
import type { RuleTiming } from './ruleTiming';

export interface RuleProblem {
    /** The DOM id of the field it belongs to, which Save moves the focus to */
    field_id: string;
    /** The field's visible label and its place: "End tick, wake window 1" */
    field: string;
    text: string;
}

export const PROBLEM_TEXT = {
    enterTick: 'Enter a tick.',
    wholeTick: 'Enter a whole number, 0 or more.',
    endBeforeStart: (start: number) => `The end must not be before the start (${start}).`,
    // the config file holds a window's end as a number above 0, so a window can't end at tick 0
    endAtZero: "The end must be tick 1 or later: an enable window can't end at tick 0.",
    pastWindowCycle: (window_cycle_ticks: number) => `Past the end of the ${window_cycle_ticks}-tick window cycle: the last tick is ${window_cycle_ticks - 1}.`,
    repeat: 'Enter a whole number of ticks, 1 or more, or leave it empty.',
    pickItem: 'Pick an item.',
    drillConditional: "Mining drills can't use a Conditional rule. Pick another mode.",
} as const;

/** The non-blocking warning of a "Repeat every" that the window cycle is not a whole number of */
const repeatWarning = (repeat: number, window_cycle_ticks: number) =>
    `${repeat} ticks doesn't fit a whole number of times into the ${window_cycle_ticks}-tick window cycle, so the clock can't follow this rule exactly.`;

/** The DOM id of one of the rule form's fields: the form's prefix, then its place ("start", 0) */
export function ruleFieldId(id_prefix: string, ...place: (string | number)[]): string {
    return [id_prefix, ...place].join('-');
}

/** The id of a condition's item picker: the condition's path ("rule.0.1") and its side */
export function itemFieldId(id_prefix: string, condition_path: string, side: 'left' | 'right'): string {
    return ruleFieldId(id_prefix, condition_path, side, 'item');
}

/** The id of a mode's radio button */
export function modeFieldId(id_prefix: string, mode: EnableControlMode): string {
    return ruleFieldId(id_prefix, 'mode', mode);
}

export const REPEAT_LABEL = 'Repeat every (ticks)';

/** "Can't save yet: 1 problem. End tick, wake window 1: The end must not be before the start (10)." */
export function blockedSummaryOf(problems: readonly RuleProblem[]): string {
    const count = `${problems.length} ${problems.length === 1 ? 'problem' : 'problems'}`;
    return `Can't save yet: ${count}. ${problems[0].field}: ${problems[0].text}`;
}

interface ProblemContext {
    entity_type: 'inserter' | 'drill';
    timing: RuleTiming;
    /** The prefix of the form's field ids */
    id_prefix: string;
}

/**
 * The window cycle the wake windows must fit in: "Repeat every" when it is valid, else the output cycle. None when neither
 * is known, or the cycle is not a whole number of ticks: the engine places a fractional window cycle's ticks itself
 * (`clockPosition` in `enable-control.ts`), so no window can be said to be past its end
 */
export function ruleWindowCycleOf(draft: Pick<EnableControlDraft, 'window_cycle_duration'>, timing: RuleTiming): number | null {
    const repeat = repeatTicksOf(draft.window_cycle_duration);
    if (repeat !== null) return repeat;
    const cycle = timing.cycle_ticks;
    return cycle !== null && Number.isInteger(cycle) ? cycle : null;
}

function tickProblem(text: string): string | null {
    if (text.trim() === '') return PROBLEM_TEXT.enterTick;
    return wholeTicksOf(text) === null ? PROBLEM_TEXT.wholeTick : null;
}

function needsItem(value: ValueReference): boolean {
    return (
        (value.type === ValueReferenceType.INVENTORY_ITEM || value.type === ValueReferenceType.AUTOMATED_INSERTION_LIMIT) &&
        !value.item_name
    );
}

/**
 * The name of a condition's item picker, from the condition's path: "Item, condition 2" for "rule.1", "Second item,
 * condition 2.1" for the right side of "rule.1.0", "Item, release condition 1" for "release.0"
 */
export function itemFieldName(condition_path: string, side: 'left' | 'right'): string {
    const [root, ...indexes] = condition_path.split('.');
    const number = indexes.map((index) => Number(index) + 1).join('.');
    const where = root === 'release' ? `release condition ${number}` : `condition ${number}`;
    return `${side === 'left' ? 'Item' : 'Second item'}, ${where}`;
}

/** Conditions depth first, left before right: an item picker left empty in each */
function itemProblems(rule_set: RuleSet, path: string, id_prefix: string): RuleProblem[] {
    return rule_set.rules.flatMap((rule, index) => {
        const child_path = `${path}.${index}`;
        if (!isCondition(rule)) return itemProblems(rule, child_path, id_prefix);
        return (['left', 'right'] as const)
            .filter((side) => needsItem(rule[side]))
            .map((side) => ({ field_id: itemFieldId(id_prefix, child_path, side), field: itemFieldName(child_path, side), text: PROBLEM_TEXT.pickItem }));
    });
}

/** Every problem of the picked mode's fields, in reading order */
export function ruleProblemsOf(draft: EnableControlDraft, { entity_type, timing, id_prefix }: ProblemContext): RuleProblem[] {
    const problems: RuleProblem[] = [];
    if (draft.mode === EnableControlMode.CLOCKED) {
        const window_cycle_ticks = ruleWindowCycleOf(draft, timing);
        draft.ranges.forEach((window, index) => {
            const n = index + 1;
            const add = (side: 'start' | 'end', text: string) =>
                problems.push({ field_id: ruleFieldId(id_prefix, side, index), field: windowFieldName(side, n), text });
            const start_problem = tickProblem(window.start);
            const start = wholeTicksOf(window.start);
            if (start_problem) add('start', start_problem);
            else if (window_cycle_ticks !== null && start !== null && start > window_cycle_ticks - 1) add('start', PROBLEM_TEXT.pastWindowCycle(window_cycle_ticks));

            const end_problem = tickProblem(window.end);
            const end = wholeTicksOf(window.end);
            if (end_problem) add('end', end_problem);
            else if (end !== null && start !== null && end < start) add('end', PROBLEM_TEXT.endBeforeStart(start));
            else if (end === 0) add('end', PROBLEM_TEXT.endAtZero);
            else if (window_cycle_ticks !== null && end !== null && end > window_cycle_ticks - 1) add('end', PROBLEM_TEXT.pastWindowCycle(window_cycle_ticks));
        });
        if (draft.window_cycle_duration.trim() !== '' && repeatTicksOf(draft.window_cycle_duration) === null) {
            problems.push({ field_id: ruleFieldId(id_prefix, 'repeat'), field: REPEAT_LABEL, text: PROBLEM_TEXT.repeat });
        }
    } else if (draft.mode === EnableControlMode.CONDITIONAL) {
        if (entity_type === 'drill') {
            problems.push({ field_id: modeFieldId(id_prefix, EnableControlMode.CONDITIONAL), field: 'Mode', text: PROBLEM_TEXT.drillConditional });
        }
        problems.push(...itemProblems(draft.rule_set, 'rule', id_prefix));
        if (draft.latch_enabled && draft.release_condition) {
            problems.push(...itemProblems(draft.release_condition, 'release', id_prefix));
        }
    }
    return problems;
}

/** The warnings that do not stop Save: a "Repeat every" the window cycle is not a whole number of */
export function ruleWarningsOf(draft: EnableControlDraft, timing: RuleTiming): string[] {
    if (draft.mode !== EnableControlMode.CLOCKED) return [];
    const repeat = repeatTicksOf(draft.window_cycle_duration);
    const window_cycle_ticks = timing.window_cycle_ticks;
    if (repeat === null || window_cycle_ticks === null || !Number.isInteger(window_cycle_ticks) || window_cycle_ticks % repeat === 0) return [];
    return [repeatWarning(repeat, window_cycle_ticks)];
}
