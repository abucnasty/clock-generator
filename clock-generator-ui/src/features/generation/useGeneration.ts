import { featureContext } from '@/hooks/featureContext';
import type { checkChipOf } from '@/utils/checkThenGenerate';
import type { Problem } from '@/utils/firstProblem';
import type { GeneratedFor } from '@/utils/resultsStaleness';
import type { NextStep } from '@/utils/nextStep';
import type { WorkflowSnapshot } from '@/utils/workflowAnnouncement';
import type { GenerationProgressStore } from './progress/generationProgress';

/** Where checking, generating and copying stand, for the workflow bar; the fields it announces are the snapshot's */
export interface GenerationState extends Pick<WorkflowSnapshot,
    'check_status' | 'checked_for_generate' | 'is_loading' | 'selected_label' | 'selected_id' | 'selected_recommended' | 'selection_quiet' | 'restored_id' | 'pick_gone'> {
    /** The last generation stopped on an error */
    generation_failed: WorkflowSnapshot['failed'];
    progress_store: GenerationProgressStore;
    invalid_rate?: boolean;
    /** The filled action; null when a current recovery offers the next step outside this toolbar. */
    primary_action: NextStep | null;
    /** A check or a generation is running: both buttons are off */
    busy: boolean;
    /** Which button's check is running, for its label; null when none is */
    checking: 'generate' | 'check-only' | null;
    /** The result of the last check for this build, as a chip; null when there is none to show */
    chip: ReturnType<typeof checkChipOf>;
    /** Blueprint the workflow bar copies */
    blueprint_string: string | null;
    /** Where the strategy's name comes from, in a few words; shown when the name is pointed at */
    selected_line: string | null;
    /** Said when the blueprint is copied: the selected clock does not hold the target rate. Null when it does */
    rate_warning: string | null;
    /** What the Copy button says when it has not just been used: "Copy blueprint", "… below target", or "Copy old clock…" */
    copy_label: string;
    /** What the clocks were made for, while the build has changed since; copying then asks first. Null when not */
    stale_for: GeneratedFor | null;
    /** Every Copy button says "Copied" for a moment after any of them copied */
    copied: boolean;
    /** Blocking validation errors, shared with the Build check panel. */
    problems: Problem[];
    /** The engine refused the build as it stands now: Generate is off until the build changes */
    refused: boolean;
    /** In the Layout view, why Generate/Check only are off from the single build state; null when ready, retrying a failed read, or in the Form */
    layout_blocked_reason?: 'empty' | 'reading' | 'problems' | null;
    /** In the Layout view, the last read failed: Generate stays on to read again while Check only stays off */
    layout_read_failed?: boolean;
    /** An incoming build (example, file, paste, or saved build) is currently being read: Generate and Check only are off */
    incoming_loading?: boolean;
    /** True once an incoming load has lasted past the flicker delay and should show its toolbar status */
    incoming_loading_visible?: boolean;
    /** Guidance for an empty build; validation details stay in the panel. */
    note: Problem | null;
    /** Nothing has been entered yet: the note is the next step, not a problem, and there is no count */
    start_here: boolean;
    /** A generation, or the check Generate starts first, is running: the progress row shows Cancel */
    running: boolean;
    /** The last Cancel, announced once */
    last_stop: WorkflowSnapshot['stop'];
}

/** What the workflow's buttons do */
export interface GenerationActions {
    /** Checks the build, then generates; or goes to what stops it */
    generate: () => void;
    /** Checks the build without generating and without moving the page */
    checkOnly: () => void;
    /** Copies the blueprint, or asks first for the clock of an earlier build (the copy every Copy button shares) */
    copy: () => void;
    /** Shows and focuses where a problem is fixed */
    goToProblem: (problem: Problem) => void;
    /** Stops the generation, or Generate's check, at once */
    cancel: () => void;
}

export const [GenerationStateContext, useGenerationState] = featureContext<GenerationState>('Generation');
export const [GenerationActionsContext, useGenerationActions] = featureContext<GenerationActions>('Generation');
