import { Check, ContentCopy, Warning } from '@mui/icons-material';
import { Box, Button, ButtonBase, Chip, CircularProgress, LinearProgress, ToggleButton, ToggleButtonGroup, Toolbar, Tooltip, Typography, useMediaQuery, useTheme } from '@mui/material';
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useAnnounce } from '@/hooks/useMessages';
import { useGenerationProgress, type GenerationProgressStore } from '@/features/generation';
import { CHECK_TEXT, type CheckStatus } from '@/utils/checkThenGenerate';
import { ELEMENT_IDS, type Problem } from '@/utils/firstProblem';
import { validationCountLabel } from '@/utils/buildValidation';
import { STALE_COPY_TOOLTIP, type GeneratedFor } from '@/utils/resultsStaleness';
import { COPY_CURRENT_BEST_TOOLTIP } from '@/utils/rateWarning';
import type { RunStop } from '@/utils/resultsCache';
import { workflowAnnouncement, type WorkflowSnapshot } from '@/utils/workflowAnnouncement';
import type { NextStep } from '@/utils/nextStep';
import { PROGRESS_NAMES } from '@/utils/a11yLabels';

export type WorkflowView = 'configure' | 'results';

/** Before the selected clock's name in the bar */
const SELECTED_CLOCK_PREFIX = 'Selected clock: ';
/** The note's line in the bar: its button (23px) and the 8px under it */

interface WorkflowBarProps {
    identity?: ReactNode;
    entry_action?: ReactNode;
    menu?: ReactNode;
    setpoint_summary?: ReactNode;
    hide_start_note?: boolean;
    view: WorkflowView;
    onViewChange: (view: WorkflowView) => void;
    is_loading: boolean;
    /** The last generation stopped on an error */
    generation_failed: boolean;
    progress_store: GenerationProgressStore;
    /** Checks the build, then generates; or goes to what stops it */
    onGenerate: () => void;
    /** Checks the build without generating and without moving the page */
    onCheckOnly: () => void;
    invalid_rate?: boolean;
    /** The filled action; null when a current recovery offers the next step outside this toolbar. */
    primary_action: NextStep | null;
    /** A check or a generation is running: both buttons are off */
    busy: boolean;
    /** Which button's check is running, for its label; null when none is */
    checking: 'generate' | 'check-only' | null;
    /** Where the check stands for the build as it is now, for the announcements */
    check_status: CheckStatus;
    /** The running or last check was started by Generate, which leads on to the clocks or to the reason it failed */
    checked_for_generate: boolean;
    /** The result of the last check for this build, as a chip; null when there is none to show */
    chip: { label: string; color: 'success' | 'error' } | null;
    /** Blueprint the workflow bar copies */
    blueprint_string: string | null;
    /** Show the current-best action disabled while only a short clock is available */
    copy_disabled?: boolean;
    /** Name of the selected clock, its strategy and its chips ("Takt Batches · 2 output swings each output cycle") */
    selected_label: string | null;
    /** Where the strategy's name comes from, in a few words; shown when the name is pointed at */
    selected_line: string | null;
    /** Id of the selected clock, which tells apart two of the same name */
    selected_id: string | null;
    /** The selection last changed by the card's Back to recommended, whose focus on the name reads it: not announced */
    selection_quiet: boolean;
    /** Said when the blueprint is copied: the selected clock does not hold the target rate. Null when it does */
    rate_warning: string | null;
    /** What the Copy button says when it has not just been used: "Copy blueprint", "… below target", or "Copy old clock…" */
    copy_label: string;
    /** What the clocks were made for, while the build has changed since; copying then asks first. Null when not */
    stale_for: GeneratedFor | null;
    /** Every Copy button says "Copied" for a moment after any of them copied */
    copied: boolean;
    /** Copies the blueprint, or asks first for the clock of an earlier build (the copy every Copy button shares) */
    onCopy: () => void;
    /** Blocking validation errors, shared with the Build check panel. */
    problems: Problem[];
    /** The engine refused the build as it stands now: Generate is off until the build changes */
    refused: boolean;
    /** Guidance for an empty build; validation details stay in the panel. */
    note: Problem | null;
    /** Nothing has been entered yet: the note is the next step, not a problem, and there is no count */
    start_here: boolean;
    /** Shows and focuses where a problem is fixed */
    onGoToProblem: (problem: Problem) => void;
    /** A generation, or the check Generate starts first, is running: the progress row shows Cancel */
    running: boolean;
    /** Stops the generation, or Generate's check, at once */
    onCancel: () => void;
    /** The last Cancel, announced once */
    last_stop: RunStop | null;
    /** Bumped when kept clocks come back on an empty Results, announced */
    restored_id: number;
    /** The name of the picked clock the last run did not make; null when it did, or there was no pick */
    pick_gone: string | null;
}

/**
 * The second row of the app bar, so it stays in view with it: switches between configuring the build and its results,
 * and keeps the steps of the workflow (check, generate, copy the blueprint) one click away from either.
 */
export function WorkflowBar({
    identity,
    entry_action,
    menu,
    setpoint_summary,
    hide_start_note = false,
    view,
    onViewChange,
    is_loading,
    generation_failed,
    progress_store,
    onGenerate,
    onCheckOnly,
    invalid_rate = false,
    primary_action,
    busy,
    checking,
    check_status,
    checked_for_generate,
    chip,
    blueprint_string,
    copy_disabled = false,
    selected_label,
    selected_line,
    selected_id,
    selection_quiet,
    rate_warning,
    copy_label,
    stale_for,
    copied,
    onCopy,
    problems,
    refused,
    note,
    start_here,
    onGoToProblem,
    running,
    onCancel,
    last_stop,
    restored_id,
    pick_gone,
}: WorkflowBarProps) {
    const announce = useAnnounce();
    // Check only is off while its check runs, which takes the keyboard focus from it: it gets the focus back after
    // (unless the player has put it somewhere since), only for a check this button started: one from the swing plan in
    // Advanced leaves the focus to the plan
    const check_only_ref = useRef<HTMLButtonElement>(null);
    const pressed_at_ref = useRef<number | null>(null);
    const started_here_ref = useRef(false);
    const checking_ref = useRef(checking);
    useEffect(() => {
        const was = checking_ref.current;
        checking_ref.current = checking;
        if (was === null && checking === 'check-only') {
            // the check starts in the same update as the click, so a press just before it is this button's
            const pressed_at = pressed_at_ref.current;
            started_here_ref.current = pressed_at !== null && performance.now() - pressed_at < 1000;
            pressed_at_ref.current = null;
        } else if (was === 'check-only' && checking === null) {
            const focused = document.activeElement;
            if (started_here_ref.current && (focused === null || focused === document.body)) {
                check_only_ref.current?.focus({ preventScroll: true });
            }
            started_here_ref.current = false;
        }
    }, [checking]);
    // A run turns Generate off, which drops the keyboard focus to the page: it goes to Cancel. After Cancel it goes to
    // Generate; when a run ends with it on Cancel (which goes), to the bar's Copy, or Generate when there is none
    const cancel_ref = useRef<HTMLButtonElement>(null);
    const generate_ref = useRef<HTMLButtonElement>(null);
    const copy_ref = useRef<HTMLButtonElement>(null);
    const cancelled_ref = useRef(false);
    // Copy's warning opens when the player moves the pointer onto Copy or puts the focus on it. It does not open when Copy
    // comes in under a pointer that rests where Generate was, or when the bar moves the focus to it as a run ends: it
    // would then cover the result card until the pointer or the focus left Copy. The line under the bar has the warning too.
    const [copy_tooltip_open, setCopyTooltipOpen] = useState(false);
    const moved_to_copy_ref = useRef(false);
    const copyButtonRef = useCallback((node: HTMLButtonElement | null) => {
        copy_ref.current = node;
        if (node === null) setCopyTooltipOpen(false);
    }, []);
    const was_running_ref = useRef(running);
    useEffect(() => {
        const was = was_running_ref.current;
        was_running_ref.current = running;
        const focused = document.activeElement;
        const fell = focused === null || focused === document.body || (focused instanceof HTMLButtonElement && focused.disabled);
        if (!was && running) {
            if (fell) {
                cancel_ref.current?.focus({ preventScroll: true });
            }
        } else if (was && !running) {
            const target = cancelled_ref.current ? generate_ref.current : fell ? copy_ref.current ?? generate_ref.current : null;
            cancelled_ref.current = false;
            moved_to_copy_ref.current = target !== null && target === copy_ref.current;
            target?.focus({ preventScroll: true });
        }
    }, [running]);

    // any warning colours the button and gives it the warning icon. Filled when it is the next step: yellow when the
    // clock warns, green when not; the copy of an old clock is the one to think twice about, never filled
    const warns = rate_warning !== null || stale_for !== null;
    const copy_filled = primary_action === 'copy-bar' && stale_for === null;
    const copy_warning_id = useId();
    const short_copy_label = copy_label.split(' (')[0];
    // with problems Generate stays on but goes to the first one instead (2.3): nothing is ready to commit, so nothing is filled
    const generate_filled = primary_action === 'generate' && problems.length === 0;

    // what changed in the workflow is read out in the app's one announcements region (checking, generating)
    const has_blueprint = blueprint_string !== null;
    const last_snapshot = useRef<WorkflowSnapshot | null>(null);
    useEffect(() => {
        const snapshot: WorkflowSnapshot = {
            check_status, checked_for_generate, is_loading, failed: generation_failed, has_blueprint, selected_label, selected_id, selection_quiet,
            stop: last_stop, restored_id, pick_gone,
        };
        const previous = last_snapshot.current;
        last_snapshot.current = snapshot;
        const text = previous && workflowAnnouncement(previous, snapshot);
        if (text) {
            announce(text);
        }
    }, [check_status, checked_for_generate, is_loading, generation_failed, has_blueprint, selected_label, selected_id, selection_quiet, last_stop, restored_id, pick_gone, announce]);

    // while a run makes clocks, Copy takes the best so far
    const copy_tooltip = stale_for ? STALE_COPY_TOOLTIP
        : is_loading ? [COPY_CURRENT_BEST_TOOLTIP, rate_warning].filter(Boolean).join(' ')
        : rate_warning ?? '';

    // from md up the note is in the bar's row, left of the chips, cut with an ellipsis (its words are also the Check only and
    // Generate tooltips and their description); below md it has the line under the bar
    const theme = useTheme();
    const wide = useMediaQuery(theme.breakpoints.up('md'));
    const note_in_bar = false;
    const noteNode = (in_bar: boolean) => note && (
        note.target ? (
                        <Button
                            id={ELEMENT_IDS.blockReason}
                            variant="text"
                            size="small"
                            title={in_bar ? note.text : undefined}
                            color={start_here ? 'inherit' : 'error'}
                            onClick={() => onGoToProblem(note)}
                            // the ripple would tint the text's background on focus; an outline marks the focus instead
                            disableRipple
                            // the lighter red: the error red is 3.9:1 on the bar, under the 4.5 text needs. A link's
                            // underline on hover, not a tinted background, which would take the contrast under 4.5 again.
                            // The first step on a blank build is not a problem: in the bar's own text colour
                            sx={{
                                color: start_here ? 'text.primary' : 'error.light',
                                textTransform: 'none',
                                textAlign: 'inherit',
                                py: 0,
                                px: 0.5,
                                ml: -0.5,
                                minWidth: 0,
                                ...(in_bar && { display: 'block', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'left' }),
                                '&:hover': { bgcolor: 'transparent', textDecoration: 'underline' },
                                // on any focus, not only the keyboard's: Check only moves the focus here when the build has
                                // a problem, and a mouse click must show where it went
                                '&:focus, &.Mui-focusVisible': { outline: '2px solid', outlineColor: start_here ? 'primary.main' : 'error.light', outlineOffset: 2 },
                            }}
                        >
                            {note.text}
                        </Button>
                    ) : (
                        <Typography
                            id={ELEMENT_IDS.blockReason}
                            tabIndex={-1}
                            variant="body2"
                            color="text.secondary"
                            noWrap={in_bar}
                            title={in_bar ? note.text : undefined}
                            sx={{ '&:focus': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 2 } }}
                        >
                            {note.text}
                        </Typography>
                    )
    );

    const progress_node = (is_loading || checking === 'generate') ? (
        <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 2, flex: 1, minWidth: 0 }}>
            <Box sx={{ flex: 1, minWidth: 0 }}>
                {is_loading ? (
                    <GenerationProgressStatus store={progress_store} />
                ) : (
                    <>
                        <LinearProgress aria-label={CHECK_TEXT.checkingProgress} />
                        <Typography variant="body2" sx={{ mt: 1 }}>{CHECK_TEXT.checkingProgress}</Typography>
                    </>
                )}
            </Box>
            {/* described by its tooltip (describeChild); the progress beside it has a name of its own */}
            <Tooltip title={is_loading ? CHECK_TEXT.cancelTooltip : CHECK_TEXT.cancelCheckTooltip} arrow describeChild placement="bottom" slotProps={{ popper: { disablePortal: true } }}>
                <Button
                    ref={cancel_ref}
                    variant="text"
                    color="inherit"
                    size="small"
                    // named in its own case: the button's capitals are only CSS, which Chrome reads into the name
                    aria-label={CHECK_TEXT.cancel}
                    sx={{ flexShrink: 0, mt: -0.5 }}
                    onClick={() => {
                        cancelled_ref.current = true;
                        onCancel();
                    }}
                >
                    {CHECK_TEXT.cancel}
                </Button>
            </Tooltip>
        </Box>
    ) : null;

    return (
        <Box>
            <Toolbar variant="dense" sx={{
                display: 'grid', gap: 1, py: 0.65, px: 1.75, minHeight: 46,
                gridTemplateColumns: { xs: 'minmax(0, 1fr) auto', sm: 'minmax(0, 1fr) auto auto', lg: 'auto auto auto minmax(0, 1fr) auto auto' },
                gridTemplateAreas: {
                    xs: '"identity menu" "navigation entry" "actions actions"',
                    sm: '"identity entry menu" "navigation actions actions"',
                    lg: '"identity entry navigation spacer actions menu"',
                },
            }}>
                <Box sx={{ gridArea: 'identity', minWidth: 0 }}>{identity}</Box>
                <Box sx={{ gridArea: 'entry', justifySelf: 'end' }}>{entry_action}</Box>
                <ToggleButtonGroup
                    value={view}
                    exclusive
                    onChange={(_, value) => { if (value) onViewChange(value); }}
                    size="small"
                    sx={{ gridArea: 'navigation', justifySelf: 'start', '& .MuiToggleButton-root': { py: 0.35, px: 1.25, fontSize: 12.5 } }}
                    aria-label="Configure the build or look at its results"
                    // always in the header: where focus goes back to when what it was on has gone
                    data-focus-fallback=""
                >
                    <ToggleButton value="configure">Configure</ToggleButton>
                    <ToggleButton value="results">Results</ToggleButton>
                </ToggleButtonGroup>

                {setpoint_summary && view === 'results' && (
                    <Box sx={{ gridArea: 'spacer', display: { xs: 'none', lg: 'flex' }, alignItems: 'center', minWidth: 0, px: 0.5 }}>
                        <ButtonBase onClick={() => onViewChange('configure')} title="Edit setpoint and build in Configure"
                            data-header-setpoint="" sx={{
                                gap: 0.75, px: 1.1, py: 0.35, borderRadius: 1, bgcolor: 'var(--studio-bar)',
                                border: '1px solid var(--studio-control)', color: 'var(--studio-detail)',
                                whiteSpace: 'nowrap', maxWidth: '100%', overflow: 'hidden',
                                '&:hover, &:focus-visible': { borderColor: 'var(--studio-accent)', bgcolor: 'var(--studio-badge)' },
                            }}>
                            {setpoint_summary}
                        </ButtonBase>
                    </Box>
                )}

                {note_in_bar && <Box sx={{ flex: '1 1 0', minWidth: 0 }}>{noteNode(true)}</Box>}

                {/* the actions wrap together and stay on the right, instead of one dropping to a row of its own */}
                <Box sx={{ gridArea: 'actions', display: 'flex', flexWrap: { xs: 'wrap', sm: 'nowrap' }, alignItems: 'center', justifyContent: 'flex-end', gap: 1,
                    '& .MuiButton-root': { whiteSpace: 'nowrap' } }}>
                    {/* the note under the buttons says where they go instead of checking; it describes both, and is their
                        tooltip too. Above the buttons, so that the tooltip does not cover the note it repeats */}
                    <Tooltip title={note?.text ?? CHECK_TEXT.checkOnlyTooltip} arrow describeChild placement="top" slotProps={{ popper: { disablePortal: true } }}>
                        {/* a disabled button fires no events, so the tooltip listens on the wrapper */}
                        <Box component="span" sx={{ display: { xs: 'none', lg: 'inline-flex' } }}>
                            <Button
                                ref={check_only_ref}
                                variant="text"
                                color="inherit"
                                size="small"
                                onClick={() => {
                                    pressed_at_ref.current = performance.now();
                                    onCheckOnly();
                                }}
                                disabled={busy || invalid_rate}
                                aria-describedby={note ? ELEMENT_IDS.blockReason : undefined}
                                startIcon={checking === 'check-only' ? <CircularProgress size={16} color="inherit" aria-hidden /> : undefined}
                            >
                                {checking === 'check-only' ? CHECK_TEXT.checking : CHECK_TEXT.checkOnly}
                            </Button>
                        </Box>
                    </Tooltip>
                    <Tooltip title={refused ? CHECK_TEXT.generateRefusedTooltip : note?.text ?? CHECK_TEXT.generateTooltip} arrow describeChild placement="top" slotProps={{ popper: { disablePortal: true } }}>
                        <span>
                            {/* filled only when it is the next step (generateFilled); a blank build has problems, so there
                                the next step is the recipe (or the intro card's Paste) and Generate is outlined */}
                            <Button
                                ref={generate_ref}
                                variant={generate_filled ? 'contained' : 'outlined'}
                                size="small"
                                onClick={onGenerate}
                                color={generate_filled ? 'secondary' : 'inherit'}
                                // refused: the count chip beside the buttons says what, and the tooltip why it is off
                                disabled={busy || refused || invalid_rate}
                                aria-describedby={note || refused ? ELEMENT_IDS.blockReason : undefined}
                                startIcon={is_loading || checking === 'generate' ? <CircularProgress size={16} color="inherit" aria-hidden /> : undefined}
                            >
                                {is_loading ? CHECK_TEXT.generating : checking === 'generate' ? CHECK_TEXT.checking : CHECK_TEXT.generate}
                            </Button>
                        </span>
                    </Tooltip>
                    {(blueprint_string || copy_disabled) && (
                        <>
                            {selected_label && !identity && !note_in_bar && (
                                <Typography
                                    variant="body2"
                                    color="text.secondary"
                                    noWrap
                                    title={selected_line ?? undefined}
                                    sx={{ maxWidth: 320, minWidth: 0, flex: '1 1 0', display: { xs: 'none', md: 'block' } }}
                                    data-selected-clock
                                >
                                    {SELECTED_CLOCK_PREFIX}{selected_label}
                                </Typography>
                            )}
                            {/* describeChild keeps the button's label as its name. Below it when the actions wrap, so
                                the help leaves Configure/Results reachable; above it when wide, clear of the messages.
                                It stays open under the pointer (WCAG 1.4.13), inside the banner (disablePortal). */}
                            <Tooltip title={copy_tooltip} arrow describeChild placement={wide ? 'top' : 'bottom'} slotProps={{ popper: { disablePortal: true } }}
                                open={copy_tooltip_open}
                                onOpen={event => {
                                    if (copy_tooltip && event.type !== 'mouseover' && !(event.type === 'focus' && moved_to_copy_ref.current)) setCopyTooltipOpen(true);
                                }}
                                onClose={() => setCopyTooltipOpen(false)}>
                                <Button
                                    ref={copyButtonRef}
                                    // a pointer move, not a mouse move: a tap gives a mouse move too, and a touch opens it only when held
                                    onPointerMove={event => { if (event.pointerType !== 'touch' && copy_tooltip && !copy_tooltip_open) setCopyTooltipOpen(true); }}
                                    onMouseLeave={() => { if (!copy_tooltip) setCopyTooltipOpen(false); }}
                                    onBlur={() => { moved_to_copy_ref.current = false; }}
                                    variant={copy_filled ? 'contained' : 'outlined'}
                                    size="small"
                                    disabled={copy_disabled}
                                    onClick={onCopy}
                                    aria-describedby={warns ? copy_warning_id : undefined}
                                    // "Copied" keeps the colour it had
                                    color={warns ? 'warning' : copy_filled ? 'secondary' : 'inherit'}
                                    startIcon={copied ? <Check /> : warns ? <Warning /> : <ContentCopy />}
                                >
                                    {copied ? 'Copied' : short_copy_label}
                                </Button>
                            </Tooltip>
                        </>
                    )}
                </Box>
                <Box sx={{ gridArea: 'menu', justifySelf: 'end' }}>{menu}</Box>
            </Toolbar>
            {(problems.length > 0 && !start_here || chip || blueprint_string && (stale_for || rate_warning)) && (
                <Box sx={{ px: 2, pb: 1, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
                    {problems.length > 0 && !start_here && (
                        <Chip
                            size="small"
                            variant="outlined"
                            color="error"
                            id={!note ? ELEMENT_IDS.blockReason : undefined}
                            label={validationCountLabel(problems.length)}
                            onClick={() => onGoToProblem({ text: 'Build check', target: { kind: 'validation-panel' } })}
                            aria-label={`${validationCountLabel(problems.length)}. Show the build check.`}
                            // outlined as "Check failed" is, which takes the same place: one look for red in the bar. A
                            // tint under the red would take its words under 4.5:1; hovered, they are underlined
                            sx={{
                                '&:hover, &.Mui-focusVisible': { bgcolor: 'transparent' },
                                '&:hover .MuiChip-label': { textDecoration: 'underline' },
                            }}
                        />
                    )}
                    {chip && !(chip.color === 'error' && problems.length > 0) && (
                        <Chip
                            size="small"
                            variant="outlined"
                            label={chip.label}
                            color={chip.color}
                        />
                    )}
                    {blueprint_string && (stale_for || rate_warning) && <Typography id={copy_warning_id} variant="body2" color="warning.main">
                        {stale_for ? STALE_COPY_TOOLTIP : rate_warning}
                    </Typography>}
                </Box>
            )}
            {/* Only empty-build guidance gets a line below the toolbar. Errors are summarized by the count above. */}
            {note && !(hide_start_note && start_here) && (
                <Box
                    sx={{
                        px: { xs: 2, sm: 3 },
                        pb: 1,
                        mt: -0.5,
                        // one line of the note's button (23px) and the padding under it
                        minWidth: 0,
                        display: 'flex',
                        justifyContent: 'flex-start',
                        textAlign: 'left',
                    }}
                >
                    {noteNode(false)}
                </Box>
            )}
            {progress_node && (
                <Box sx={{ px: { xs: 2, sm: 3 }, pb: 1 }}>
                    {progress_node}
                </Box>
            )}
        </Box>
    );
}

function GenerationProgressStatus({ store }: { store: GenerationProgressStore }) {
    const progress = useGenerationProgress(store);
    return (
        <Box>
            <LinearProgress
                aria-label={PROGRESS_NAMES.generating}
                variant={progress?.total ? 'determinate' : 'indeterminate'}
                value={progress?.total ? (progress.completed / progress.total) * 100 : undefined}
            />
            <Typography variant="body2" sx={{ mt: 1 }}>
                {progress
                    ? `${progress.total ? `${progress.completed} of ${progress.total} clocks done, running: ` : ''}${progress.step}`
                    : 'Starting the simulator...'}
            </Typography>
            {progress?.detail && (
                <Typography variant="caption" color="text.secondary">
                    {progress.detail}
                </Typography>
            )}
        </Box>
    );
}
