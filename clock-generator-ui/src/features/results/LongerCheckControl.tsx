import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Box, Button, CircularProgress } from '@mui/material';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import type { GeneratedFor } from '@/utils/resultsStaleness';
import type { LongerCheckRun } from '@/features/generation';
import { useAnnounce } from '@/hooks/useMessages';
import { VISUALLY_HIDDEN } from '@/utils/visuallyHidden';
import { occurrenceOf, outputIdentity } from './selection';

interface LongerCheckControlProps {
    selected: ClockAlternativeView;
    selected_index: number;
    alternatives: readonly ClockAlternativeView[];
    generated_for: GeneratedFor | null;
    is_generating: boolean;
    is_validating?: boolean;
    is_stale?: boolean;
    longer_check_run: LongerCheckRun | null;
    onRun: (index: number) => void;
    onStop: () => void;
}

function outcomeOf(clock: Pick<ClockAlternativeView, 'longer_check' | 'assessment'>): string {
    return clock.longer_check?.answer ?? clock.assessment?.longer_run?.answer ?? 'unchecked';
}

function announcementForFinished(
    previous: LongerCheckRun,
    alternatives: readonly ClockAlternativeView[],
    generated_for: GeneratedFor | null,
): string {
    if (generated_for?.key !== previous.build_key) {
        return 'Stopped the longer stability check.';
    }
    const match = alternatives.find(clock => (
        clock.id === previous.clock_id && occurrenceOf(clock) === previous.occurrence
    ));
    const answer = match ? outcomeOf(match) : 'unchecked';
    switch (answer) {
        case 'holds':
            return `Longer stability check passed for ${previous.clock_label}.`;
        case 'falls_short':
            return `Longer stability check found ${previous.clock_label} unstable.`;
        case 'none':
            return `Longer stability check gave no answer for ${previous.clock_label}.`;
        default:
            return 'Stopped the longer stability check.';
    }
}

/**
 * Workspace-supplied header control for starting or stopping the independent longer stability check
 * on one unchecked clock after generation or reload.
 */
export function LongerCheckControl({
    selected,
    selected_index,
    alternatives,
    generated_for,
    is_generating,
    is_validating = false,
    is_stale = false,
    longer_check_run,
    onRun,
    onStop,
}: LongerCheckControlProps) {
    const announce = useAnnounce();
    const run_ref = useRef<HTMLButtonElement>(null);
    const stop_ref = useRef<HTMLButtonElement>(null);
    const header_controls_ref = useRef<HTMLElement | null>(null);
    const stop_focused_ref = useRef(false);
    const focus_intent_ref = useRef<{ target: 'run' | 'stop'; clock_key: string } | null>(null);
    const [focus_attempt, setFocusAttempt] = useState(0);
    const previous_run_ref = useRef<LongerCheckRun | null>(null);

    const active_run = longer_check_run !== null && generated_for !== null
        && longer_check_run.build_key === generated_for.key
        ? longer_check_run
        : null;
    const is_running_check = !is_generating && active_run?.status === 'running';
    const selected_occurrence = occurrenceOf(selected);
    const selected_output = outputIdentity(selected);
    const clock_key = `${generated_for?.key ?? ''}\0${selected.id}\0${selected_occurrence ?? ''}\0${selected_output}`;
    const matches_selected = active_run !== null
        && active_run.clock_id === selected.id
        && active_run.occurrence === selected_occurrence
        && active_run.output === selected_output;
    const is_unchecked = !is_generating && outcomeOf(selected) === 'unchecked';
    const has_clock_input = selected.finished !== undefined;
    const has_build_input = generated_for?.config !== undefined;
    const has_check_inputs = has_clock_input && has_build_input;
    const can_run_selected = is_unchecked && has_check_inputs;
    const run_blocked = is_validating || is_stale;

    useEffect(() => {
        const previous = previous_run_ref.current;
        previous_run_ref.current = active_run;
        if (previous?.status === 'running' && active_run === null) {
            announce(announcementForFinished(previous, alternatives, generated_for));
        } else if (previous?.status !== 'failed' && active_run?.status === 'failed') {
            announce(`Longer stability check did not finish for ${active_run.clock_label}.`);
        }
    }, [active_run, alternatives, announce, generated_for]);

    useLayoutEffect(() => {
        const intent = focus_intent_ref.current;
        const lost_stop_focus = !is_running_check && stop_focused_ref.current;
        if (intent === null && !lost_stop_focus) return;
        focus_intent_ref.current = null;
        if (!is_running_check) stop_focused_ref.current = false;
        if (is_generating) return;

        if (intent !== null && intent.clock_key === clock_key) {
            if (intent.target === 'stop') {
                if (is_running_check && matches_selected && stop_ref.current) {
                    stop_ref.current.focus();
                }
                return;
            }
            if (!is_running_check && !run_blocked && can_run_selected && run_ref.current) {
                run_ref.current.focus();
                return;
            }
            if (!is_running_check && lost_stop_focus && (!document.activeElement || document.activeElement === document.body)) {
                header_controls_ref.current?.querySelector<HTMLElement>('button:not([disabled])')?.focus();
            }
            return;
        }

        if (lost_stop_focus && (!document.activeElement || document.activeElement === document.body)) {
            if (!run_blocked && can_run_selected && run_ref.current) {
                run_ref.current.focus();
            } else {
                header_controls_ref.current?.querySelector<HTMLElement>('button:not([disabled])')?.focus();
            }
        }
    }, [is_running_check, run_blocked, is_generating, can_run_selected, matches_selected, clock_key, active_run?.status, focus_attempt]);

    if (is_generating) return null;

    if (is_running_check && active_run) {
        return (
            <Box
                data-longer-check-control="running"
                sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.65, flexWrap: 'wrap' }}
            >
                <Box
                    role="status"
                    aria-live="polite"
                    data-longer-check-progress=""
                    title={matches_selected ? `Checking ${active_run.clock_label}` : `Checking ${active_run.clock_label}`}
                    sx={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 0.55,
                        px: 0.75,
                        py: 0.2,
                        borderRadius: '4px',
                        fontSize: 12,
                        fontWeight: 600,
                        lineHeight: 1.3,
                        color: 'var(--studio-overlay)',
                        bgcolor: 'color-mix(in srgb, var(--studio-accent) 12%, transparent)',
                        border: '1px solid color-mix(in srgb, var(--studio-accent) 55%, transparent)',
                    }}
                >
                    <CircularProgress size={13} thickness={5} aria-hidden="true" sx={{ color: 'var(--studio-accent)', flexShrink: 0 }} />
                    {matches_selected ? (
                        <>
                            <span>Checking…</span>
                            <Box component="span" sx={VISUALLY_HIDDEN}>
                                {` longer stability for ${active_run.clock_label}`}
                            </Box>
                        </>
                    ) : (
                        <>
                            <span>Checking another clock…</span>
                            <Box component="span" sx={VISUALLY_HIDDEN}>
                                {` (${active_run.clock_label})`}
                            </Box>
                        </>
                    )}
                </Box>
                {!matches_selected && can_run_selected && (
                    <Button
                        size="small"
                        variant="outlined"
                        color="inherit"
                        disabled
                        data-longer-check-run=""
                        title="Wait for the running longer check to finish, or stop it first"
                        sx={{ borderColor: 'var(--studio-control)', py: 0.15, px: 1, fontSize: 12, fontWeight: 600 }}
                    >
                        Run longer check
                    </Button>
                )}
                <Button
                    ref={stop_ref}
                    size="small"
                    variant="outlined"
                    color="inherit"
                    aria-label="Stop longer check"
                    data-longer-check-stop=""
                    onFocus={() => {
                        stop_focused_ref.current = true;
                        header_controls_ref.current = stop_ref.current?.closest<HTMLElement>('[data-clock-controls]') ?? null;
                    }}
                    onBlur={() => {
                        stop_focused_ref.current = false;
                    }}
                    onClick={() => {
                        focus_intent_ref.current = { target: 'run', clock_key };
                        setFocusAttempt(count => count + 1);
                        onStop();
                    }}
                    sx={{
                        borderColor: 'var(--studio-warning)',
                        color: 'var(--studio-overlay)',
                        bgcolor: 'color-mix(in srgb, var(--studio-warning) 12%, transparent)',
                        py: 0.15,
                        px: 1,
                        fontSize: 12,
                        fontWeight: 600,
                        '&:hover': {
                            borderColor: 'var(--studio-warning)',
                            bgcolor: 'color-mix(in srgb, var(--studio-warning) 22%, transparent)',
                        },
                    }}
                >
                    Stop
                </Button>
            </Box>
        );
    }

    if (!is_unchecked) return null;

    if (!has_check_inputs) {
        const reason = !has_clock_input ? 'clock' : 'build';
        return (
            <Box
                data-longer-check-control="unavailable"
                sx={{ display: 'inline-flex', alignItems: 'center', maxWidth: '100%' }}
            >
                <Box
                    component="span"
                    role="note"
                    data-longer-check-unavailable={reason}
                    sx={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        px: 0.7,
                        py: 0.2,
                        borderRadius: '4px',
                        fontSize: 11.5,
                        fontWeight: 500,
                        lineHeight: 1.3,
                        color: 'var(--studio-label)',
                        bgcolor: 'color-mix(in srgb, var(--studio-frame) 45%, transparent)',
                        border: '1px solid var(--studio-control)',
                        maxWidth: '100%',
                    }}
                >
                    {reason === 'clock'
                        ? 'Longer check unavailable for this clock'
                        : 'Generate again to check this saved build'}
                </Box>
            </Box>
        );
    }

    const run_title = is_validating
        ? 'Wait for the build check to finish before running a longer check'
        : is_stale
            ? 'Generate for the edited build or undo your edit before running a longer check'
            : 'Run the longer stability check from the judged start and a full build';

    return (
        <Box
            data-longer-check-control="idle"
            sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.65, flexWrap: 'wrap' }}
        >
            {active_run?.status === 'failed' && matches_selected && (
                <Box
                    role="status"
                    aria-live="polite"
                    data-longer-check-failed=""
                    title={active_run.message}
                    sx={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        px: 0.65,
                        py: 0.15,
                        borderRadius: '4px',
                        fontSize: 11.5,
                        fontWeight: 600,
                        lineHeight: 1.3,
                        color: 'var(--studio-overlay)',
                        bgcolor: 'color-mix(in srgb, var(--studio-warning) 14%, transparent)',
                        border: '1px solid color-mix(in srgb, var(--studio-warning) 55%, transparent)',
                    }}
                >
                    Check did not finish
                </Box>
            )}
            <Button
                ref={run_ref}
                size="small"
                variant="outlined"
                color="inherit"
                disabled={run_blocked}
                data-longer-check-run=""
                title={run_title}
                onClick={() => {
                    if (run_blocked) return;
                    focus_intent_ref.current = { target: 'stop', clock_key };
                    setFocusAttempt(count => count + 1);
                    onRun(selected_index);
                }}
                sx={{
                    borderColor: run_blocked ? 'var(--studio-control)' : 'var(--studio-accent)',
                    color: 'var(--studio-overlay)',
                    bgcolor: run_blocked ? 'transparent' : 'color-mix(in srgb, var(--studio-accent) 10%, transparent)',
                    py: 0.15,
                    px: 1,
                    fontSize: 12,
                    fontWeight: 600,
                    '&:hover': {
                        borderColor: 'var(--studio-accent)',
                        bgcolor: 'color-mix(in srgb, var(--studio-accent) 18%, transparent)',
                    },
                }}
            >
                Run longer check
            </Button>
        </Box>
    );
}
