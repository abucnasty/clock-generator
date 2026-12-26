import { sortedJson } from './sortedJson';
import { EnableControlMode } from 'clock-generator/light';
import { createDefaultRuleSet } from '../components/ruleSetUtils';
import type { EnableControlOverride, RuleSet } from './configForm/formData';
import type { EnableControlRange } from 'clock-generator/browser';
import { decimalInputToken } from './numberText';

/** A wake window's two fields, as typed */
export interface DraftWindow {
    start: string;
    end: string;
}

/**
 * The rule form's state: every mode's fields, kept while another mode is picked so that switching back loses nothing.
 * Only the picked mode's fields reach the rule it saves.
 */
export interface EnableControlDraft {
    mode: EnableControlMode;
    /** As typed; only a window whose two fields are whole ticks, ending at or after its start, is saved */
    ranges: DraftWindow[];
    /** As typed; only a whole number above 0 is saved */
    window_cycle_duration: string;
    rule_set: RuleSet;
    latch_enabled: boolean;
    release_condition: RuleSet | undefined;
}

/** The clock's wake windows for the entity and its window cycle, which a Clocked rule starts from when it has none */
export interface PlannedWindows {
    ranges: EnableControlRange[];
    window_cycle_ticks: number;
}

export const draftWindowsOf = (ranges: readonly EnableControlRange[]): DraftWindow[] =>
    ranges.map((range) => ({ start: `${range.start}`, end: `${range.end}` }));

/** One wake window with nothing typed in it */
export const EMPTY_WINDOW: DraftWindow = { start: '', end: '' };

/**
 * The rule form's state for a stored rule, or for none (AUTO). A stored Clocked rule keeps its windows; any other starts
 * its Clocked fields from the clock's windows when there are some, else from one empty window.
 */
export function enableControlDraftOf(current?: EnableControlOverride, planned?: PlannedWindows | null): EnableControlDraft {
    const clocked = current?.mode === EnableControlMode.CLOCKED ? current : undefined;
    const conditional = current?.mode === EnableControlMode.CONDITIONAL ? current : undefined;
    const from_plan = !clocked && planned ? planned : undefined;
    return {
        mode: current?.mode ?? EnableControlMode.AUTO,
        ranges: clocked ? draftWindowsOf(clocked.ranges) : from_plan ? draftWindowsOf(from_plan.ranges) : [{ ...EMPTY_WINDOW }],
        window_cycle_duration: clocked?.window_cycle_ticks?.toString() ?? (from_plan ? `${from_plan.window_cycle_ticks}` : ''),
        rule_set: conditional?.rule_set ?? createDefaultRuleSet(),
        latch_enabled: !!conditional?.latch,
        release_condition: conditional?.latch?.release,
    };
}

/** A whole number of 0 or more, as typed (spaces around it allowed); null for anything else */
export function wholeTicksOf(text: string): number | null {
    const token = decimalInputToken(text.trim());
    const value = Number(token);
    return /^\d+$/.test(token) && Number.isSafeInteger(value) ? value : null;
}

/** "Repeat every" as a number of ticks: a whole number of 1 or more, else null */
export function repeatTicksOf(text: string): number | null {
    const ticks = wholeTicksOf(text);
    return ticks !== null && ticks >= 1 ? ticks : null;
}

/**
 * The rule the form saves: none for AUTO; for CLOCKED the windows whose ticks are whole numbers that end at or after
 * they start (a window of one tick is kept), and the window cycle only when it is a whole number above 0; for CONDITIONAL the
 * rule set, with a latch only when it is on and has a release condition. It never makes a value up: what it leaves out
 * is a problem the form shows (`ruleProblems.ts`), and the form does not save while there is one.
 */
export function buildEnableControlOverride(draft: EnableControlDraft): EnableControlOverride | undefined {
    switch (draft.mode) {
        case EnableControlMode.AUTO:
            return undefined;
        case EnableControlMode.CLOCKED: {
            const ranges: EnableControlRange[] = [];
            for (const window of draft.ranges) {
                const start = wholeTicksOf(window.start);
                const end = wholeTicksOf(window.end);
                if (start !== null && end !== null && end >= start) ranges.push({ start, end });
            }
            const override: EnableControlOverride = { mode: EnableControlMode.CLOCKED, ranges };
            const window_cycle_ticks = repeatTicksOf(draft.window_cycle_duration);
            if (window_cycle_ticks !== null) {
                override.window_cycle_ticks = window_cycle_ticks;
            }
            return override;
        }
        case EnableControlMode.CONDITIONAL:
            return {
                mode: EnableControlMode.CONDITIONAL,
                rule_set: draft.rule_set,
                ...(draft.latch_enabled && draft.release_condition && { latch: { release: draft.release_condition } }),
            };
        default:
            return { mode: draft.mode };
    }
}

/**
 * Whether the form holds something other than what it was opened with. Both are built into the rule they save, so a
 * field the save leaves out while another mode is picked (a range while ALWAYS is) does not count. While Clocked is
 * picked the windows and "Repeat every" count as typed, so a half-typed window, which the save would leave out, is
 * still a change that Esc asks about.
 */
export function enableControlDraftChanged(draft: EnableControlDraft, initial: EnableControlDraft): boolean {
    if (draft.mode !== initial.mode) return true;
    if (draft.mode === EnableControlMode.CLOCKED) {
        return draft.window_cycle_duration !== initial.window_cycle_duration || sortedJson(draft.ranges) !== sortedJson(initial.ranges);
    }
    return sortedJson(buildEnableControlOverride(draft)) !== sortedJson(buildEnableControlOverride(initial));
}

/** Only compare editable values. Keep even invalid windows so the form can show them for correction. */
export function editableRule(current?: EnableControlOverride): EnableControlOverride | undefined {
    if (current?.mode === EnableControlMode.AUTO) return undefined;
    if (current?.mode !== EnableControlMode.CLOCKED) return current;
    const { mode, ranges, window_cycle_ticks } = current;
    return { mode, ranges, window_cycle_ticks };
}

/**
 * Whether saving `override` (from Save, or none from Clear Override) would change the stored rule `current`, as the
 * form built it when it opened. A Save that changes nothing is a Cancel, so it does not make a forced ALWAYS the
 * player's own.
 */
export function enableControlOverrideChanged(
    override: EnableControlOverride | undefined,
    current: EnableControlOverride | undefined,
): boolean {
    return sortedJson(editableRule(override)) !== sortedJson(editableRule(current));
}
