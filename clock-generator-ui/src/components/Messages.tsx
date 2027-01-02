import Close from '@mui/icons-material/Close';
import { Alert, Box, Button, IconButton, Snackbar } from '@mui/material';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { MessageActionsContext, MessageStateContext, useDismissMessage, useMessageState } from '../hooks/useMessages';
import { ANNOUNCER_ATTRIBUTE, announceText } from '../utils/announcer';
import { canDeliverAnnouncement, isUrgent, messagesReducer, NO_MESSAGE, type Message, type MessageInput, type MessageState } from '../utils/messages';
import { entersOtherDialog, isEscapeForSomethingElse } from '../utils/undoKeys';
import { VISUALLY_HIDDEN } from '../utils/visuallyHidden';
import { themeTokens } from '../theme/runtimeTokens';
import type { Theme } from '@mui/material/styles';

interface MessageSlotControls {
    overlay_count: number;
    setOverlayActive: (delta: 1 | -1) => void;
    pauseAutoHide: (id: number) => void;
    resumeAutoHide: (id: number, duration_ms: number | null) => void;
}

const NO_SLOT_CONTROLS: MessageSlotControls = {
    overlay_count: 0,
    setOverlayActive: () => {},
    pauseAutoHide: () => {},
    resumeAutoHide: () => {},
};

const MessageSlotContext = createContext<MessageSlotControls>(NO_SLOT_CONTROLS);

/** Holds the one message shown, for any component to raise with `useNotify()`; goes above `App`, which raises some */
export function MessageProvider({ children }: { children: ReactNode }) {
    const [state, dispatch] = useReducer(messagesReducer, NO_MESSAGE);
    const next_id = useRef(0);
    // Two messages can arrive in one update. The first still needs to release its action
    // even if React only renders the second.
    const active = useRef<{ id: number; onClose?: () => void; takesNews?: MessageInput['takesNews'] } | null>(null);
    const closed = useRef<(() => void)[]>([]);
    const notify = useCallback((input: MessageInput) => {
        // the message that took the news belongs to another owner, so its id is not given
        if (input.is_news && active.current?.takesNews?.(input.text)) return 0;
        const id = ++next_id.current;
        const previous = active.current;
        active.current = { id, onClose: input.onClose, takesNews: input.takesNews };
        dispatch({ type: 'notify', id, message: input });
        if (previous?.onClose) closed.current.push(previous.onClose);
        return id;
    }, []);
    const dismiss = useCallback((id: number) => {
        const previous = active.current;
        if (previous?.id !== id) return;
        active.current = null;
        dispatch({ type: 'dismiss', id });
        if (previous.onClose) closed.current.push(previous.onClose);
    }, []);
    const announce = useCallback((text: string) => dispatch({ type: 'announce', id: ++next_id.current, text }), []);
    const announceMessage = useCallback((message_id: number, suffix?: string) =>
        dispatch({ type: 'announce-message', id: ++next_id.current, message_id, suffix }), []);
    const actions = useMemo(() => ({ notify, dismiss, announce, announceMessage }), [notify, dismiss, announce, announceMessage]);

    const [overlay_count, setOverlayCount] = useState(0);
    const setOverlayActive = useCallback((delta: 1 | -1) => setOverlayCount(count => Math.max(0, count + delta)), []);
    const auto_hide_timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const element_paused = useRef(false);
    const window_blurred = useRef(false);
    const clearAutoHide = useCallback(() => {
        if (auto_hide_timer.current !== null) {
            clearTimeout(auto_hide_timer.current);
            auto_hide_timer.current = null;
        }
    }, []);
    const startAutoHide = useCallback((id: number, duration_ms: number | null) => {
        clearAutoHide();
        if (duration_ms === null || element_paused.current || window_blurred.current) return;
        auto_hide_timer.current = setTimeout(() => {
            auto_hide_timer.current = null;
            dismiss(id);
        }, duration_ms);
    }, [clearAutoHide, dismiss]);
    const current_id = state.current?.id ?? null;
    const current_duration = state.current?.duration_ms ?? null;
    const current_duration_ref = useRef<number | null>(null);
    useLayoutEffect(() => {
        current_duration_ref.current = current_duration;
    }, [current_duration]);
    // Run the auto-hide timer once per message at the provider level so moving a message between slots never restarts its clock.
    useEffect(() => {
        clearAutoHide();
        element_paused.current = false;
        if (current_id === null || current_duration === null) return;
        startAutoHide(current_id, current_duration);
        return clearAutoHide;
    }, [current_id, current_duration, clearAutoHide, startAutoHide]);
    // Pause while the browser window is unfocused so timed warnings do not expire unseen, and preserve pause across slot changes.
    useEffect(() => {
        const onBlur = () => {
            window_blurred.current = true;
            clearAutoHide();
        };
        const onFocus = () => {
            if (!window_blurred.current) return;
            window_blurred.current = false;
            const id = active.current?.id;
            if (id !== undefined) startAutoHide(id, current_duration_ref.current);
        };
        window.addEventListener('blur', onBlur);
        window.addEventListener('focus', onFocus);
        return () => {
            window.removeEventListener('blur', onBlur);
            window.removeEventListener('focus', onFocus);
        };
    }, [clearAutoHide, startAutoHide]);
    const pauseAutoHide = useCallback((id: number) => {
        if (active.current?.id !== id) return;
        element_paused.current = true;
        clearAutoHide();
    }, [clearAutoHide]);
    const resumeAutoHide = useCallback((id: number, duration_ms: number | null) => {
        if (active.current?.id !== id || !element_paused.current) return;
        element_paused.current = false;
        startAutoHide(id, duration_ms);
    }, [startAutoHide]);
    const slot_controls = useMemo<MessageSlotControls>(() => ({
        overlay_count, setOverlayActive, pauseAutoHide, resumeAutoHide,
    }), [overlay_count, setOverlayActive, pauseAutoHide, resumeAutoHide]);

    // Retire after the edit has committed. Earlier would let the form offer an automatic
    // Undo for the very edit whose explicit message was just replaced.
    useEffect(() => {
        for (const close of closed.current.splice(0)) close();
    }, [state]);

    return (
        <MessageActionsContext.Provider value={actions}>
            <MessageStateContext.Provider value={state}>
                <MessageSlotContext.Provider value={slot_controls}>
                    {children}
                </MessageSlotContext.Provider>
            </MessageStateContext.Provider>
        </MessageActionsContext.Provider>
    );
}

/**
 * The page's polite live region, always there and empty until something is announced: every message is read out
 * through it once, when it is raised, as `announce` text is. Rendered once, inside the theme. While a dialog hides the
 * app from screen readers, `announceText` uses a region on `<body>` instead. The message itself is drawn by
 * `MessageSlot`. A message without an action closes when a dialog other than the fullscreen diagram opens; one with
 * Undo stays, behind the dialog, until the dialog closes.
 */
export function MessageHost() {
    const state = useMessageState();
    const { current, announcement } = state;
    const dismiss = useDismissMessage();
    const region_ref = useRef<HTMLDivElement>(null);
    // Delayed owned speech reads the latest committed offer, including dismissal without any newer announcement.
    const committed_state_ref = useRef<MessageState | null>(null);
    useLayoutEffect(() => {
        committed_state_ref.current = state;
        return () => { committed_state_ref.current = null; };
    }, [state]);
    // written outside React: where it goes depends on the page at the moment it is written
    useEffect(() => {
        if (announcement) {
            announceText(region_ref.current, announcement.text, announcement.owner_message_id === undefined
                ? undefined
                : () => canDeliverAnnouncement(committed_state_ref.current, announcement));
        }
    }, [announcement]);

    // read by the listener, so that it is added once
    const current_ref = useRef(current);
    useEffect(() => {
        current_ref.current = current;
    }, [current]);
    useEffect(() => {
        const onFocusIn = (event: FocusEvent) => {
            const shown = current_ref.current;
            const target = event.target instanceof Element ? event.target : null;
            if (shown && !shown.action && entersOtherDialog(target, event.relatedTarget)) {
                dismiss(shown.id);
            }
        };
        document.addEventListener('focusin', onFocusIn);
        return () => document.removeEventListener('focusin', onFocusIn);
    }, [dismiss]);

    return <Box ref={region_ref} role="status" sx={VISUALLY_HIDDEN} {...{ [ANNOUNCER_ATTRIBUTE]: '' }} />;
}

/**
 * Where the message is drawn, in the page's flow: the header, the fullscreen diagram's title bar, or the fullscreen
 * replay's top bar. Exactly one slot is active at a time: an active `overlay` slot takes over from non-overlay slots.
 */
export function MessageSlot({ active, in_bar = false, overlay = false }: { active: boolean; in_bar?: boolean; overlay?: boolean }) {
    const { current } = useMessageState();
    const dismiss = useDismissMessage();
    const { overlay_count, setOverlayActive, pauseAutoHide, resumeAutoHide } = useContext(MessageSlotContext);
    useLayoutEffect(() => {
        if (!overlay || !active) return;
        setOverlayActive(1);
        return () => setOverlayActive(-1);
    }, [overlay, active, setOverlayActive]);
    if (!active || (!overlay && overlay_count > 0) || !current) {
        return null;
    }
    return (
        <Box
            sx={in_bar
                // its own row under the title and Exit when narrow; between them from sm
                ? { order: { xs: 3, sm: 0 }, flexBasis: { xs: '100%', sm: 'auto' }, minWidth: 0, mr: { sm: 1 } }
                // the padding of the workflow bar's own rows
                : { px: { xs: 2, sm: 3 }, pb: 1 }}
        >
            <MessageSnackbar key={current.id} message={current} onDismiss={dismiss} onPause={pauseAutoHide} onResume={resumeAutoHide} />
        </Box>
    );
}

function MessageSnackbar({ message, onDismiss, onPause, onResume }: {
    message: Message;
    onDismiss: (id: number) => void;
    onPause: (id: number) => void;
    onResume: (id: number, duration_ms: number | null) => void;
}) {
    const root_ref = useRef<HTMLDivElement>(null);
    const paused_here_ref = useRef(false);
    const urgent = isUrgent(message.severity);

    // A keyboard shortcut can remove the message without clicking its buttons. Check
    // focus while the node is still attached, then find the restored row after commit.
    useLayoutEffect(() => {
        const root = root_ref.current;
        const { returnFocus } = message;
        return () => {
            if (!returnFocus || !root?.contains(document.activeElement)) return;
            setTimeout(() => {
                if (document.activeElement === document.body) {
                    const target = returnFocus();
                    if (target && !target.closest('[inert]')) target.focus();
                    else document.querySelector<HTMLElement>('[data-replay-fullscreen]')?.focus({ preventScroll: true });
                }
            }, 0);
        };
    }, [message]);

    useEffect(() => () => {
        if (paused_here_ref.current) {
            paused_here_ref.current = false;
            onResume(message.id, message.duration_ms);
        }
    }, [message.id, message.duration_ms, onResume]);

    const pause = () => {
        if (message.duration_ms === null) return;
        paused_here_ref.current = true;
        onPause(message.id);
    };
    const resume = () => {
        if (!paused_here_ref.current) return;
        paused_here_ref.current = false;
        onResume(message.id, message.duration_ms);
    };

    const leave = (run?: () => void) => {
        run?.();
        onDismiss(message.id);
    };

    return (
        <Snackbar
            ref={root_ref}
            // for whoever needs to tell focus in the message from focus on the page
            data-message=""
            open
            autoHideDuration={null}
            onMouseEnter={pause}
            onMouseLeave={resume}
            onFocus={pause}
            onBlur={event => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) resume();
            }}
            onClose={(event, reason) => {
                // a click elsewhere on the page does not close it, nor an Escape that closes a list, menu or dialog
                if (reason === 'clickaway') return;
                if (reason === 'escapeKeyDown' && isEscapeForSomethingElse(event as Event, document.activeElement)) return;
                leave();
            }}
            anchorOrigin={{ vertical: 'top', horizontal: 'left' }}
            // in the page's flow instead of over it: MUI's root is fixed at every width
            sx={{ position: 'static', justifyContent: 'flex-start', minWidth: 0 }}
        >
            <Alert
                severity={message.severity}
                variant={urgent ? 'filled' : 'standard'}
                // read out through the polite region, once, when it is raised
                role="none"
                elevation={0}
                // compact: one line is 32px, lower than the fullscreen diagram's title bar row, so it adds no height there.
                // An urgent one is filled in its colour; the others are a card with an edge (1px each side, taken off the
                // padding, so still 32px), the severity in the icon, and the action (Undo) in the accent orange
                sx={(theme) => ({
                    alignItems: 'center',
                    maxWidth: '100%',
                    py: 0,
                    '& .MuiAlert-icon, & .MuiAlert-message': { py: urgent ? '5px' : '4px' },
                    '& .MuiAlert-action': { pt: 0 },
                    ...(!urgent && { bgcolor: (theme: Theme) => themeTokens(theme).surface.panel, color: 'text.primary', border: (theme: Theme) => `1px solid ${themeTokens(theme).control.edge}` }),
                    // below 600px an action's button gets a row of its own under the text, which would otherwise be
                    // squeezed into a column a word wide
                    ...(message.action && {
                        [theme.breakpoints.down('sm')]: {
                            flexWrap: 'wrap',
                            '& .MuiAlert-message': { flex: '1 1 0', minWidth: 0 },
                            '& .MuiAlert-action': { flexBasis: '100%', justifyContent: 'flex-end', ml: 0, pl: 0, pb: '4px' },
                        },
                    }),
                })}
                onClose={message.action ? undefined : () => leave()}
                action={message.action && (
                    <>
                        <Button
                            color={urgent ? 'inherit' : 'primary'}
                            size="small"
                            aria-keyshortcuts={message.action.key_shortcuts}
                            // one line: the text beside it wraps instead
                            sx={{ whiteSpace: 'nowrap' }}
                            onClick={() => leave(message.action?.onClick)}
                        >
                            {message.action.label}
                        </Button>
                        <IconButton size="small" color="inherit" aria-label="Close" onClick={() => leave()}>
                            <Close fontSize="small" />
                        </IconButton>
                    </>
                )}
            >
                {message.text}
                {message.hint && <Box component="span" sx={VISUALLY_HIDDEN}> {message.hint}</Box>}
            </Alert>
        </Snackbar>
    );
}
