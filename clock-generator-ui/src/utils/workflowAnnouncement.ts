import type { CheckStatus } from './checkThenGenerate';
import type { RunStop } from '@/features/results/storage/keptResults';

/** What a screen reader is told as the workflow moves on; one place for the glossary pass (1.12) */
export const ANNOUNCEMENTS = {
    checking: 'Checking the build.',
    passed: 'Check passed.',
    failed: 'Check failed. The reason is at the top of Configure.',
    generating: 'Generating clocks.',
    finished: (selected_label: string) => `Finished generating. Selected clock: ${selected_label}.`,
    finishedNoLabel: 'Finished generating.',
    copied: 'Blueprint copied.',
    showing: (selected_label: string) => `Showing the clock: ${selected_label}.`,
    stoppedPrevious: 'Stopped. Your earlier clocks are back.',
    stoppedPartial: 'Stopped. The clocks made so far are kept.',
    stoppedNone: 'Stopped. No clocks were made.',
    stoppedCheck: 'Stopped the check.',
    clocksBack: (selected_label: string) => `Your clocks for this build are back. Selected clock: ${selected_label}.`,
    /** Before `pickGone` when kept results come back without the picked clock */
    clocksBackOnly: 'Your clocks for this build are back.',
    /** After "Opened build: …" when the build's kept clocks come back with it */
    itsClocksBack: 'Its clocks are back.',
    /** Also above Results while the clock the player picked is not in the list any more */
    pickGone: (label: string, clock_selected: boolean, selected_recommended = true) => `${label}, the clock you picked, is no longer in the list`
        + (clock_selected ? (selected_recommended ? ', so the recommended clock is selected.' : ', so the first clock is selected.') : '. Pick another clock.'),
    copiedCurrentBest: (selected_label: string) => `Copied the best clock so far: ${selected_label}. It stays selected.`,
    developerToolsOn: 'Developer logs on. They are at the end of Results.',
    developerToolsOff: 'Developer logs off.',
} as const;

/** What a Cancel says, by what it left on screen */
const STOPPED: Record<RunStop['kept'], string> = {
    previous: ANNOUNCEMENTS.stoppedPrevious,
    partial: ANNOUNCEMENTS.stoppedPartial,
    none: ANNOUNCEMENTS.stoppedNone,
    check: ANNOUNCEMENTS.stoppedCheck,
};

/** The parts of the workflow bar's state that are announced when they change */
export interface WorkflowSnapshot {
    check_status: CheckStatus;
    /**
     * The running or last check was started by Generate. Generate leads on by itself: to "Generating clocks.", or to the
     * reason it failed, which it moves the focus to (and the focus reads)
     */
    checked_for_generate: boolean;
    is_loading: boolean;
    /** The run stopped on an error; clocks that arrived before it may still be on screen */
    failed: boolean;
    has_blueprint: boolean;
    /** The selected clock's name, its strategy and chips ("Takt Batches · 2 output swings each output cycle") */
    selected_label: string | null;
    /** The selected clock's id, which tells apart two clocks of the same name */
    selected_id: string | null;
    /** Whether the selected clock is marked Recommended in the active ranking model */
    selected_recommended?: boolean;
    /**
     * The selection last changed by a press that moves the focus to the card's name (Back to recommended in the card),
     * which reads the name out itself
     */
    selection_quiet: boolean;
    /** The last Cancel; a new `id` is news */
    stop: RunStop | null;
    /** Bumped when results come back on an empty Results (an Undo of Import, Paste or Reset; a build switched back) */
    restored_id: number;
    /** The name of the picked clock that is no longer in the list; null when it is there, or there was no pick */
    pick_gone: string | null;
}

/**
 * The one message a change of the workflow's state is announced with, or null when it is not news. Generation is looked
 * at before the check, and at most one message comes from a change. Progress is not announced: the progress bar has a
 * name and a value, and one message per step would interrupt the player dozens of times. An edit that makes a check out
 * of date is not announced either: every edit would say it, and Generate checks again by itself.
 */
export function workflowAnnouncement(prev: WorkflowSnapshot, next: WorkflowSnapshot): string | null {
    const pick_gone = next.pick_gone === null ? null : ANNOUNCEMENTS.pickGone(next.pick_gone, next.selected_id !== null, next.selected_recommended ?? true);
    // a Cancel says what it left on screen, and nothing else of the same change (the run ending, another clock shown)
    if (next.stop !== null && next.stop.id !== prev.stop?.id) {
        return STOPPED[next.stop.kept];
    }
    if (next.restored_id !== prev.restored_id) {
        if (pick_gone !== null) {
            return `${ANNOUNCEMENTS.clocksBackOnly} ${pick_gone}`;
        }
        return next.selected_label ? ANNOUNCEMENTS.clocksBack(next.selected_label) : null;
    }
    if (!prev.is_loading && next.is_loading) {
        return ANNOUNCEMENTS.generating;
    }
    if (prev.is_loading && !next.is_loading) {
        // a run that failed says so in its error alert, even when some clocks came in first
        if (next.failed) {
            return null;
        }
        // a lost pick can leave no clock selected, or one without a blueprint
        if (pick_gone !== null) {
            return pick_gone;
        }
        // without a blueprint the run was cleared, which is not news
        if (!next.has_blueprint) {
            return null;
        }
        return next.selected_label ? ANNOUNCEMENTS.finished(next.selected_label) : ANNOUNCEMENTS.finishedNoLabel;
    }
    // another clock chosen in the table changes the card above it, out of sight of the row
    const other_clock = prev.selected_id !== next.selected_id || prev.selected_label !== next.selected_label;
    if (!next.is_loading && prev.has_blueprint && next.has_blueprint && other_clock && next.selected_label && !next.selection_quiet) {
        return ANNOUNCEMENTS.showing(next.selected_label);
    }
    if (prev.check_status === next.check_status || next.checked_for_generate) {
        return null;
    }
    if (next.check_status === 'running') {
        return ANNOUNCEMENTS.checking;
    }
    // only the end of a check is news: putting an edit back also makes the last check current again
    if (prev.check_status !== 'running') {
        return null;
    }
    switch (next.check_status) {
        case 'valid':
            return ANNOUNCEMENTS.passed;
        case 'invalid':
            return ANNOUNCEMENTS.failed;
        default:
            return null;
    }
}
