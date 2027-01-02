import Check from '@mui/icons-material/Check';
import ContentCopy from '@mui/icons-material/ContentCopy';
import Warning from '@mui/icons-material/Warning';
import { Box, Button, ButtonBase, Chip, CircularProgress, LinearProgress, ToggleButton, ToggleButtonGroup, Toolbar, Tooltip, Typography, useMediaQuery, useTheme } from '@mui/material';
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useAnnounce } from '@/hooks/useMessages';
import { useGenerationActions, useGenerationProgress, useGenerationState, type GenerationProgressStore } from '@/features/generation';
import { CHECK_TEXT } from '@/utils/checkThenGenerate';
import { ELEMENT_IDS } from '@/utils/firstProblem';
import { validationCountLabel } from '@/utils/buildValidation';
import { STALE_COPY_TOOLTIP } from '@/utils/resultsStaleness';
import { COPY_CURRENT_BEST_LABEL, COPY_CURRENT_BEST_TOOLTIP } from '@/utils/rateWarning';
import { workflowAnnouncement, type WorkflowSnapshot } from '@/utils/workflowAnnouncement';
import { PROGRESS_NAMES } from '@/utils/a11yLabels';
import { VISUALLY_HIDDEN } from '@/utils/visuallyHidden';

export type WorkflowView = 'configure' | 'results';

/** Before the selected clock's name in the bar */
const SELECTED_CLOCK_PREFIX = 'Selected clock: ';

const focusFell = (focused: Element | null) =>
    focused === null || focused === document.body || (focused instanceof HTMLButtonElement && focused.disabled);

interface WorkflowBarProps {
    identity?: ReactNode;
    entry_action?: ReactNode;
    menu?: ReactNode;
    setpoint_summary?: ReactNode;
    hide_start_note?: boolean;
    /** How the build is shown, where the bar has that choice */
    view_switch?: ReactNode;
    /** What the build lacks, in the bar itself; it takes the place of the count of check errors under the bar */
    build_state?: ReactNode;
    view: WorkflowView;
    onViewChange: (view: WorkflowView) => void;
}

/**
 * The second row of the app bar, so it stays in view with it: switches between configuring the build and its results,
 * and keeps the steps of the workflow (check, generate, copy the blueprint) one click away from either.
 * The workflow's state and actions come from the GenerationProvider around it.
 */
export function WorkflowBar({ identity, entry_action, menu, setpoint_summary, hide_start_note = false, view_switch, build_state, view, onViewChange }: WorkflowBarProps) {
    const {
        is_loading, generation_failed, progress_store, invalid_rate = false, primary_action, busy, checking, check_status,
        checked_for_generate, chip, blueprint_string, selected_label, selected_line, selected_id, selected_recommended,
        selection_quiet, rate_warning, copy_label, stale_for, copied, problems, refused, layout_blocked_reason = null,
        layout_read_failed = false, incoming_loading = false, incoming_loading_visible = incoming_loading, note, start_here, running,
        last_stop, restored_id, pick_gone,
    } = useGenerationState();
    const loading_reason_id = useId();
    const { generate: onGenerate, checkOnly: onCheckOnly, copy: onCopy, goToProblem: onGoToProblem, cancel: onCancel } = useGenerationActions();
    const announce = useAnnounce();
    // Check only is off while its check runs, which takes the keyboard focus from it: it gets the focus back after
    // (unless the user has put it somewhere since), only for a check this button started: one from the transfer plan in
    // Advanced leaves the focus to the plan. If an incoming load keeps the button off, wait until the load finishes.
    const check_only_ref = useRef<HTMLButtonElement>(null);
    const pressed_at_ref = useRef<number | null>(null);
    const started_here_ref = useRef(false);
    const checking_ref = useRef(checking);
    const pending_focus_ref = useRef<{ target: 'check-only' | 'generate'; before: Element | null } | null>(null);
    useEffect(() => {
        const clearPending = () => { pending_focus_ref.current = null; };
        const onFocusIn = (event: FocusEvent) => {
            if (pending_focus_ref.current === null) return;
            const target = event.target;
            if (target instanceof HTMLElement && target !== document.body && target !== document.documentElement) {
                pending_focus_ref.current = null;
            }
        };
        document.addEventListener('focusin', onFocusIn);
        document.addEventListener('pointerdown', clearPending, true);
        document.addEventListener('mousedown', clearPending, true);
        return () => {
            document.removeEventListener('focusin', onFocusIn);
            document.removeEventListener('pointerdown', clearPending, true);
            document.removeEventListener('mousedown', clearPending, true);
        };
    }, []);
    useEffect(() => {
        const was = checking_ref.current;
        checking_ref.current = checking;
        if (was === null && checking === 'check-only') {
            pending_focus_ref.current = null;
            // the check starts in the same update as the click, so a press just before it is this button's
            const pressed_at = pressed_at_ref.current;
            started_here_ref.current = pressed_at !== null && performance.now() - pressed_at < 1000;
            pressed_at_ref.current = null;
        } else if (was === 'check-only' && checking === null) {
            const focused = document.activeElement;
            if (started_here_ref.current && focusFell(focused)) {
                if (check_only_ref.current && !check_only_ref.current.disabled) {
                    check_only_ref.current.focus({ preventScroll: true });
                } else if (incoming_loading) {
                    pending_focus_ref.current = { target: 'check-only', before: focused };
                }
            }
            started_here_ref.current = false;
        }
    }, [checking, incoming_loading]);
    // A run turns Generate off, which drops the keyboard focus to the page: it goes to Cancel. After Cancel it goes to
    // Generate; when a run ends with it on Cancel (which goes), to the bar's Copy, or Generate when there is none
    const cancel_ref = useRef<HTMLButtonElement>(null);
    const generate_ref = useRef<HTMLButtonElement>(null);
    const copy_ref = useRef<HTMLButtonElement>(null);
    const cancelled_ref = useRef(false);
    // Copy's warning opens when the user moves the pointer onto Copy or puts the focus on it. It does not open when Copy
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
        const fell = focusFell(focused);
        if (!was && running) {
            pending_focus_ref.current = null;
            if (fell) {
                cancel_ref.current?.focus({ preventScroll: true });
            }
        } else if (was && !running) {
            const target = cancelled_ref.current ? generate_ref.current : fell ? copy_ref.current ?? generate_ref.current : null;
            cancelled_ref.current = false;
            if (target && !target.disabled) {
                moved_to_copy_ref.current = target === copy_ref.current;
                target.focus({ preventScroll: true });
            } else {
                moved_to_copy_ref.current = false;
                if (target === generate_ref.current && incoming_loading) {
                    pending_focus_ref.current = { target: 'generate', before: focused };
                }
            }
        }
    }, [running, incoming_loading]);
    const check_only_disabled = incoming_loading || busy || invalid_rate || layout_blocked_reason !== null || layout_read_failed;
    const generate_disabled = incoming_loading || busy || (!layout_read_failed && (refused || invalid_rate)) || layout_blocked_reason !== null;
    useEffect(() => {
        const pending = pending_focus_ref.current;
        if (pending === null || incoming_loading || layout_blocked_reason === 'reading') return;
        pending_focus_ref.current = null;
        const button = pending.target === 'check-only' ? check_only_ref.current : generate_ref.current;
        if (!button || button.disabled) return;
        const focused = document.activeElement;
        if (focusFell(focused) || focused === pending.before) {
            button.focus({ preventScroll: true });
        }
    }, [incoming_loading, layout_blocked_reason, check_only_disabled, generate_disabled]);
    const was_loading_visible_ref = useRef(false);
    useEffect(() => {
        const was = was_loading_visible_ref.current;
        was_loading_visible_ref.current = incoming_loading_visible;
        if (!was && incoming_loading_visible) {
            announce(CHECK_TEXT.loadingBuild);
        }
    }, [incoming_loading_visible, announce]);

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
            check_status, checked_for_generate, is_loading, failed: generation_failed, has_blueprint, selected_label, selected_id, selected_recommended, selection_quiet,
            stop: last_stop, restored_id, pick_gone,
        };
        const previous = last_snapshot.current;
        last_snapshot.current = snapshot;
        const text = previous && workflowAnnouncement(previous, snapshot);
        if (text) {
            announce(text);
        }
    }, [check_status, checked_for_generate, is_loading, generation_failed, has_blueprint, selected_label, selected_id, selected_recommended, selection_quiet, last_stop, restored_id, pick_gone, announce]);

    // while a run makes clocks, Copy takes the best so far only when the button is copying the current best
    const copying_current_best = is_loading && short_copy_label === COPY_CURRENT_BEST_LABEL;
    const copy_tooltip = stale_for ? STALE_COPY_TOOLTIP
        : copying_current_best ? [COPY_CURRENT_BEST_TOOLTIP, rate_warning].filter(Boolean).join(' ')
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
                            color="textSecondary"
                            noWrap={in_bar}
                            title={in_bar ? note.text : undefined}
                            sx={{ '&:focus': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 2 } }}
                        >
                            {note.text}
                        </Typography>
                    )
    );

    const chip_node = chip && !(chip.color === 'error' && problems.length > 0) && <Chip size="small" variant="outlined" label={chip.label} color={chip.color} />;
    const has_state = build_state !== undefined;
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
            <Toolbar variant="dense" sx={theme => ({
                display: 'grid', gap: 1, py: 0.65, px: 1.75, minHeight: 46,
                gridTemplateColumns: { sm: 'minmax(0, 1fr) auto auto', lg: 'auto auto auto minmax(0, 1fr) auto auto' },
                gridTemplateAreas: {
                    sm: '"identity entry menu" "navigation actions actions"',
                    lg: '"identity entry navigation spacer actions menu"',
                },
                [theme.breakpoints.down('sm')]: {
                    display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.5, py: 0.5, px: 1,
                },
            })}>
                <Box sx={{ gridArea: 'identity', minWidth: 0, flex: { xs: '1 1 0', sm: 'none' }, order: { xs: 1, sm: 0 } }}>{identity}</Box>
                <Box sx={{ gridArea: 'entry', justifySelf: 'end', order: { xs: 2, sm: 0 } }}>{entry_action}</Box>
                <ToggleButtonGroup data-view-tabs=""
                    value={view}
                    exclusive
                    onChange={(_, value) => { if (value) onViewChange(value); }}
                    size="small"
                    sx={{ gridArea: 'navigation', justifySelf: 'start', order: { xs: 6, sm: 0 }, '& .MuiToggleButton-root': { py: 0.35, px: { xs: 0.9, md: 1.25 }, fontSize: 12.5 } }}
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

                {/* On narrow screens, start Row 2 after identity, paste, generate and menu. */}
                <Box aria-hidden sx={{ display: { xs: 'block', sm: 'none' }, flexBasis: '100%', height: 0, order: 5 }} />

                {/* the actions wrap together and stay on the right, instead of one dropping to a row of its own */}
                <Box sx={{ gridArea: 'actions', display: { xs: 'contents', sm: 'flex' }, flexWrap: { sm: 'nowrap' }, alignItems: 'center', justifyContent: 'flex-end', gap: { sm: 0.5, md: 1 },
                    '& .MuiButton-root': { whiteSpace: 'nowrap' } }}>
                    {incoming_loading && <Box component="span" id={loading_reason_id} sx={VISUALLY_HIDDEN}>{CHECK_TEXT.loadingBuildTooltip}</Box>}
                    {view_switch && <Box sx={{ display: { xs: 'inline-flex', sm: 'contents' }, order: { xs: 7, sm: 0 } }}>{view_switch}</Box>}
                    {incoming_loading_visible && (
                        <Box
                            data-incoming-load-status=""
                            sx={{
                                display: 'inline-flex', alignItems: 'center', gap: 0.75, px: 0.5,
                                order: { xs: 8, sm: 0 }, color: 'text.secondary', whiteSpace: 'nowrap',
                            }}
                        >
                            <CircularProgress size={12} color="inherit" aria-hidden />
                            <Typography component="span" variant="body2" sx={{ fontWeight: 700, fontSize: 13 }}>
                                {CHECK_TEXT.loadingBuild}
                            </Typography>
                        </Box>
                    )}
                    {build_state && !incoming_loading_visible && <Box sx={{ display: { xs: 'inline-flex', sm: 'contents' }, order: { xs: 8, sm: 0 }, '& .MuiButton-root': { whiteSpace: 'nowrap' } }}>{build_state}</Box>}
                    {has_state && !incoming_loading_visible && <Box sx={{ display: { xs: 'inline-flex', sm: 'contents' }, order: { xs: 8, sm: 0 } }}>{chip_node}</Box>}
                    {/* the note under the buttons says where they go instead of checking; it describes both, and is their
                        tooltip too. Above the buttons, so that the tooltip does not cover the note it repeats */}
                    <Tooltip
                        title={incoming_loading
                            ? CHECK_TEXT.loadingBuildTooltip
                            : has_state
                                ? (layout_blocked_reason === 'empty' ? CHECK_TEXT.layoutCheckEmptyTooltip
                                    : layout_blocked_reason === 'reading' ? CHECK_TEXT.layoutUpdatingTooltip
                                        : layout_blocked_reason === 'problems' || layout_read_failed || invalid_rate ? CHECK_TEXT.layoutCheckBlockedTooltip
                                            : note?.text ?? CHECK_TEXT.checkOnlyTooltip)
                                : (note?.text ?? CHECK_TEXT.checkOnlyTooltip)}
                        arrow describeChild placement="top" slotProps={{ popper: { disablePortal: true } }}>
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
                                disabled={check_only_disabled}
                                aria-describedby={incoming_loading ? loading_reason_id : (note || layout_blocked_reason === 'problems' || layout_read_failed ? ELEMENT_IDS.blockReason : undefined)}
                                startIcon={checking === 'check-only' ? <CircularProgress size={16} color="inherit" aria-hidden /> : undefined}
                            >
                                {checking === 'check-only' ? CHECK_TEXT.checking : CHECK_TEXT.checkOnly}
                            </Button>
                        </Box>
                    </Tooltip>
                    <Tooltip
                        title={incoming_loading
                            ? CHECK_TEXT.loadingBuildTooltip
                            : has_state
                                ? (layout_read_failed ? CHECK_TEXT.layoutReadFailedTooltip
                                    : layout_blocked_reason === 'empty' ? CHECK_TEXT.layoutEmptyTooltip
                                        : layout_blocked_reason === 'reading' ? CHECK_TEXT.layoutUpdatingTooltip
                                            : refused || invalid_rate || layout_blocked_reason === 'problems' ? CHECK_TEXT.layoutGenerateRefusedTooltip
                                                : note?.text ?? CHECK_TEXT.generateTooltip)
                                : (refused ? CHECK_TEXT.generateRefusedTooltip : note?.text ?? (invalid_rate ? CHECK_TEXT.generateRefusedTooltip : CHECK_TEXT.generateTooltip))}
                        arrow describeChild placement="top" slotProps={{ popper: { disablePortal: true } }}>
                        <Box component="span" sx={{ display: { xs: 'inline-flex', sm: 'inline' }, order: { xs: 3, sm: 0 }, '& .MuiButton-root': { whiteSpace: 'nowrap' } }}>
                            {/* filled only when it is the next step (generateFilled); a blank build has problems, so there
                                the next step is the recipe (or the intro card's Paste) and Generate is outlined */}
                            <Button
                                ref={generate_ref}
                                variant={generate_filled ? 'contained' : 'outlined'}
                                size="small"
                                onClick={onGenerate}
                                color={generate_filled ? 'secondary' : 'inherit'}
                                // refused, or a rate that cannot be used: the count chip beside the buttons says what, and the tooltip why it is off;
                                // after a failed read or coverage check in Layout, Generate stays on to try again
                                disabled={generate_disabled}
                                aria-describedby={incoming_loading ? loading_reason_id : (note || refused || invalid_rate || layout_blocked_reason === 'problems' || layout_read_failed ? ELEMENT_IDS.blockReason : undefined)}
                                startIcon={is_loading || checking === 'generate' ? <CircularProgress size={16} color="inherit" aria-hidden /> : undefined}
                            >
                                {is_loading ? CHECK_TEXT.generating : checking === 'generate' ? CHECK_TEXT.checking : CHECK_TEXT.generate}
                            </Button>
                        </Box>
                    </Tooltip>
                    {blueprint_string && (
                        <Box component="span" sx={{ display: { xs: 'inline-flex', sm: 'contents' }, order: { xs: 9, sm: 0 }, '& .MuiButton-root': { whiteSpace: 'nowrap' } }}>
                            {selected_label && !identity && !note_in_bar && (
                                <Typography
                                    variant="body2"
                                    color="textSecondary"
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
                                    onClick={onCopy}
                                    aria-describedby={warns ? copy_warning_id : undefined}
                                    // "Copied" keeps the colour it had
                                    color={warns ? 'warning' : copy_filled ? 'secondary' : 'inherit'}
                                    startIcon={copied ? <Check /> : warns ? <Warning /> : <ContentCopy />}
                                >
                                    {copied ? 'Copied' : short_copy_label}
                                </Button>
                            </Tooltip>
                        </Box>
                    )}
                </Box>
                <Box sx={{ gridArea: 'menu', justifySelf: 'end', order: { xs: 4, sm: 0 } }}>{menu}</Box>
            </Toolbar>
            {(!has_state && (problems.length > 0 && !start_here || chip) || blueprint_string && (stale_for || rate_warning)) && (
                <Box sx={{ px: 2, pb: 1, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
                    {!has_state && problems.length > 0 && !start_here && (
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
                    {!has_state && chip_node}
                    {blueprint_string && (stale_for || rate_warning) && <Typography id={copy_warning_id} variant="body2" color="warning">
                        {stale_for ? STALE_COPY_TOOLTIP : rate_warning}
                    </Typography>}
                </Box>
            )}
            {/* Only empty-build guidance gets a line below the toolbar. Errors are summarized by the count above. */}
            {note && !(hide_start_note && start_here) && !incoming_loading_visible && (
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
                <Typography variant="caption" color="textSecondary">
                    {progress.detail}
                </Typography>
            )}
        </Box>
    );
}
