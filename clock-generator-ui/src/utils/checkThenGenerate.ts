import type { Config, ConfigValidation } from 'clock-generator/browser';
import type { RepeatedUnitsRecovery } from '../worker/types';
import type { ValidationState } from '@/features/generation';
import type { Problem } from './firstProblem';
import { configKeyOf } from './resultsStaleness';

/** Every word this flow puts on screen: the buttons, their tooltips, the result chip, the alert and the transfer plan */
export const CHECK_TEXT = {
    generate: 'Generate',
    generating: 'Generating...',
    checking: 'Checking...',
    checkOnly: 'Check only',
    generateTooltip: 'Checks your build, then makes the clocks.',
    generateRefusedTooltip: "The build can't be clocked as it is. Change it as Build check says, then press Generate.",
    layoutGenerateRefusedTooltip: "The build can't be clocked as it is. Fix the problems shown, then press Generate.",
    layoutCheckBlockedTooltip: "The build can't be clocked as it is. Fix the problems shown, then press Check only.",
    layoutEmptyTooltip: 'Place a machine first, then press Generate.',
    layoutCheckEmptyTooltip: 'Place a machine first, then press Check only.',
    layoutUpdatingTooltip: 'Wait until the build finishes updating.',
    layoutReadFailedTooltip: 'The build could not be read. Press Generate to try reading it again.',
    loadingBuild: 'Loading build…',
    loadingBuildTooltip: 'Wait until the build finishes loading.',
    checkOnlyTooltip: 'Checks that your build can be clocked, without making any clocks.',
    chipPassed: 'Check passed',
    chipFailed: 'Check failed',
    errorTitle: "The build can't be clocked yet",
    planEmpty: 'Check your build to see its transfer plan. Generate does this too.',
    planFailed: 'The last check failed, so there is no transfer plan. See Build check in Configure.',
    layoutPlanFailed: 'The last check failed, so there is no transfer plan. See the problems shown above.',
    planOutOfDate: 'You changed the build since this plan was made. Check only (or Generate) makes a new one.',
    cancel: 'Cancel',
    cancelTooltip: 'Stops at once. No clocks you already have are lost.',
    cancelCheckTooltip: 'Stops the check.',
    checkingProgress: 'Checking your build…',
    crashTitle: 'The check stopped unexpectedly',
    crashText: 'This was not caused by your build. Press Generate or Check only to try again.',
    internalTitle: 'Something went wrong in the generator',
    internalText: 'This is a bug in the generator, not a problem with your build. Press Generate or Check only to try again. If it happens again, copy the details below into a bug report.',
    internalDataText: 'The game data this page loaded does not match this version of the generator, so the check could not run. This is not a problem with your build. Reload the page. If you run the page yourself, restart it so it copies the current game data, then try again.',
    internalDetails: 'Details for a bug report',
    internalCopy: 'Copy details',
    internalCopied: 'Copied',
    generationCrashed: 'Making clocks stopped unexpectedly. This was not caused by your build. Press Generate to try again.',
} as const;

/** Where the check stands for the build as it is now */
export type CheckStatus = 'none' | 'running' | 'valid' | 'invalid' | 'out-of-date';

// read only by the clock search after the plan, never by the check (`validateConfig`), so turning one does not
// make a check out of date
const GENERATION_ONLY_OVERRIDES = ['search_for_fewer_wake_ups'] as const;

/**
 * The key a check is for: the config's key without the settings only the clock search reads. A switch turned on and
 * off again gives the key it started with.
 */
export function checkKeyOf(config: Config): string {
    const { overrides, ...rest } = config;
    if (!overrides) {
        return configKeyOf(config);
    }
    const kept = Object.fromEntries(Object.entries(overrides).filter(([key, value]) =>
        value !== undefined && !(GENERATION_ONLY_OVERRIDES as readonly string[]).includes(key)));
    // the overrides go last on both sides of a comparison, wherever the config had them
    return configKeyOf((Object.keys(kept).length > 0 ? { ...rest, overrides: kept } : rest) as Config);
}

/** Where the last check stands for the build with `currentCheckKey` */
export function checkStatusOf(validation: ValidationState, current_check_key: string): CheckStatus {
    if (validation.status === 'none' || validation.status === 'running') {
        return validation.status;
    }
    return checkKeyOf(validation.config) !== current_check_key ? 'out-of-date' : validation.status;
}

/** How a check ended; `dropped` when Import, Paste, Reset or a newer check replaced it */
export type CheckOutcome =
    | { kind: 'valid'; validation: ConfigValidation }
    | { kind: 'invalid'; message: string; recovery?: RepeatedUnitsRecovery }
    | { kind: 'dropped' };

type GenerateDecision =
    | { kind: 'wait' }
    | { kind: 'go-to-problem'; problem: Problem }
    | { kind: 'go-to-check-error' }
    | { kind: 'generate' }
    | { kind: 'check-first' };

interface DecisionInput {
    initialized: boolean;
    /** A generation, or a check started by Generate, is running */
    generating: boolean;
    check_status: CheckStatus;
    problems: Problem[];
    /** The last check ended because its worker crashed, not because of the build: Generate checks again */
    last_check_crashed?: boolean;
}

/** What pressing Generate does. First match wins */
export function decideGenerate({ initialized, generating, check_status, problems, last_check_crashed = false }: DecisionInput): GenerateDecision {
    if (!initialized || generating || check_status === 'running') {
        return { kind: 'wait' };
    }
    if (problems.length > 0) {
        return { kind: 'go-to-problem', problem: problems[0] };
    }
    switch (check_status) {
        case 'invalid':
            return last_check_crashed ? { kind: 'check-first' } : { kind: 'go-to-check-error' };
        case 'valid':
            return { kind: 'generate' };
        case 'none':
        case 'out-of-date':
            return { kind: 'check-first' };
    }
}

type CheckOnlyDecision = { kind: 'wait' } | { kind: 'show-problems' } | { kind: 'check' };

/** What pressing Check only does; the page focuses blocking issues instead of starting an invalid check. */
export function decideCheckOnly({ initialized, generating, check_status, problems }: DecisionInput): CheckOnlyDecision {
    if (!initialized || generating || check_status === 'running') {
        return { kind: 'wait' };
    }
    if (problems.length > 0) {
        return { kind: 'show-problems' };
    }
    return { kind: 'check' };
}

const STARTS_RUN: Record<GenerateDecision['kind'] | CheckOnlyDecision['kind'], boolean> = {
    'generate': true,
    'check-first': true,
    'check': true,
    'wait': false,
    'go-to-problem': false,
    'go-to-check-error': false,
    'show-problems': false,
};

/**
 * Whether a press of Generate or Check only runs something, which ends an Undo offer: running the build accepts it.
 * Going to a problem, or waiting for a run already going, runs nothing.
 */
export function startsRun(decision: GenerateDecision | CheckOnlyDecision): boolean {
    return STARTS_RUN[decision.kind];
}

/** What Generate does once the check it started has ended */
export function afterCheck(outcome: CheckOutcome): 'generate' | 'go-to-check-error' | 'stop' {
    switch (outcome.kind) {
        case 'valid':
            return 'generate';
        case 'invalid':
            return 'go-to-check-error';
        case 'dropped':
            return 'stop';
    }
}

/**
 * The chip in the workflow bar: a failed check, or a passed one while no clocks for this build are on screen (with
 * them, the check has plainly passed). Null otherwise.
 */
export function checkChipOf({ check_status, clocks_are_for_this_build }: {
    check_status: CheckStatus;
    clocks_are_for_this_build: boolean;
}): { label: string; color: 'success' | 'error' } | null {
    if (check_status === 'invalid') {
        return { label: CHECK_TEXT.chipFailed, color: 'error' };
    }
    if (check_status === 'valid' && !clocks_are_for_this_build) {
        return { label: CHECK_TEXT.chipPassed, color: 'success' };
    }
    return null;
}

/**
 * Source of truth for which Check reply counts. Both the request and its current worker must match.
 * Starting a Check retires the previous one. Every promise resolves, including a cancelled Check.
 */
export class PendingChecks<W> {
    private next = 0;
    private pending: { request_id: number; config: Config; worker: W; resolve: (outcome: CheckOutcome) => void } | null = null;

    get current(): { readonly request_id: number; readonly config: Config; readonly worker: W } | null {
        return this.pending;
    }

    begin(worker: W, config: Config) {
        this.dropAll();
        const request_id = ++this.next;
        const outcome = new Promise<CheckOutcome>(resolve => {
            this.pending = { request_id, worker, config, resolve };
        });
        return { request_id, outcome };
    }

    // A replacement answers the same logical request. Its predecessor loses the right to answer.
    transfer(worker: W) {
        if (!this.pending || this.pending.worker === worker) return null;
        this.pending.worker = worker;
        return this.current;
    }

    settle(worker: W, request_id: number, outcome: CheckOutcome): Config | undefined {
        if (this.pending?.request_id !== request_id || this.pending.worker !== worker) return;
        const { config, resolve } = this.pending;
        this.pending = null;
        resolve(outcome);
        return config;
    }

    dropAll(): void {
        const waiting = this.pending;
        this.pending = null;
        waiting?.resolve({ kind: 'dropped' });
    }
}
