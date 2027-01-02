import { Box, Button, IconButton, ToggleButton, ToggleButtonGroup, Tooltip, Typography, useMediaQuery, useTheme } from '@mui/material';
import FocusTrap from '@mui/material/Unstable_TrapFocus';
import FastForward from '@mui/icons-material/FastForward';
import FastRewind from '@mui/icons-material/FastRewind';
import Fullscreen from '@mui/icons-material/Fullscreen';
import FullscreenExit from '@mui/icons-material/FullscreenExit';
import Pause from '@mui/icons-material/Pause';
import PlayArrow from '@mui/icons-material/PlayArrow';
import SkipNext from '@mui/icons-material/SkipNext';
import SkipPrevious from '@mui/icons-material/SkipPrevious';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import type { Config, TimelineRecording } from 'clock-generator/browser';
import { LayoutEntityPicture } from '@/components/LayoutEntityPicture';
import { MessageSlot } from '@/components/Messages';
import { NumberField } from '@/controls/NumberField';
import { SelectField } from '@/controls/SelectField';
import { useGameNames } from '@/hooks/useGameNames';
import { ANNOUNCER_ATTRIBUTE } from '@/utils/announcer';
import { entityLabelIn } from '@/utils/entityLabel';
import { adjacentTransfer } from '@/utils/recordingIndex';
import type { BuildPicture } from '@/utils/layoutBuildPicture';
import { pinnedOf } from '@/utils/layoutClockLayers';
import { DEFAULT_LOOK, type PictureLook } from '@/utils/layoutLook';
import type { RouteCamera } from '@/utils/layoutRouteCamera';
import type { SceneItem } from '@/utils/layoutRouteScene';
import { selectTool } from '@/utils/layoutSelectTool';
import type { PictureTool } from '@/utils/layoutTools';
import { secondsText } from '@/utils/numberText';
import { ReplayInspector } from './ReplayInspector';
import { dockPanelScrollTop, syncReplayPanel } from './replayPanelSync';
import { layoutReplayLayer } from './replayLayer';
import { ReplayLegendDialog } from './ReplayLegendDialog';
import { REPLAY_SPEEDS, useReducedMotion, useReplayHud, useReplayPlayback, useReplayScrub } from './replayPlayback';
import { createLayoutReplayIndex, type ReplayFilter } from './replayState';

const MONO = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
const NOTHING: ReadonlySet<string> = new Set();
const nameOf = (item: SceneItem) => item.kind === 'box' ? item.box.name : item.kind === 'piece' ? item.piece.name : item.kind === 'inserter' ? item.inserter.name : undefined;
const NOTICE_BOX = { bgcolor: 'var(--studio-panel)', border: '1px solid var(--studio-edge)', borderRadius: '6px', boxShadow: '0 4px 14px color-mix(in srgb, var(--studio-shadow) 45%, transparent)' } as const;
const FILTER_OPTIONS: readonly { value: ReplayFilter; label: string }[] = [
    { value: 'everything', label: 'Everything' },
    { value: 'states', label: 'States' },
    { value: 'hands', label: 'Hands' },
    { value: 'inventories', label: 'Inventories' },
];
const TARGET_POPUP = '.MuiPopover-root, .MuiMenu-root, .MuiPopper-root, [role="dialog"]:not([data-build-dock]):not([data-replay-fullscreen]), [role="alertdialog"], [role="menu"]';
const OPEN_POPUP = '[role="dialog"]:not([data-build-dock]):not([data-replay-fullscreen]), [role="alertdialog"], [role="menu"], [role="combobox"][aria-expanded="true"], [aria-haspopup][aria-expanded="true"]';
const PORTAL_OVERLAY = `.MuiModal-root, .MuiPopover-root, .MuiMenu-root, .MuiPopper-root, .MuiTooltip-popper, [role="dialog"], [role="alertdialog"], [role="menu"], [role="tooltip"], [${ANNOUNCER_ATTRIBUTE}]`;
const TRAP_YIELD_OVERLAY = '.MuiModal-root, .MuiPopover-root, .MuiMenu-root, [role="dialog"]:not([data-replay-fullscreen]):not([data-build-dock]), [role="alertdialog"]';

function isVisibleOverlay(el: Element): boolean {
    if (el.getAttribute('aria-hidden') === 'true' || el.closest('[aria-hidden="true"]')) return false;
    const style = getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden';
}

/** Whether an open dialog, menu, popover, or expanded popup control sits above the replay (ignoring permanent listboxes like the clock rail and closing MUI popovers). */
function hasPopupAbove(event: globalThis.KeyboardEvent, root: Element | null): boolean {
    const target = event.target instanceof Element ? event.target : null;
    const target_hit = target?.closest(TARGET_POPUP) ?? null;
    if (target_hit !== null && (root === null || !target_hit.contains(root))) return true;
    for (const el of document.querySelectorAll(OPEN_POPUP)) {
        if (root !== null && el.contains(root)) continue;
        if (isVisibleOverlay(el)) return true;
    }
    return false;
}

/** Hides the page behind in-place full screen from keyboard and screen readers while leaving external portals reachable. */
function lockPageBehind(root: HTMLElement): () => void {
    const prev_overflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    const saved: { el: HTMLElement; aria_hidden: string | null; inert: boolean }[] = [];
    let node: HTMLElement | null = root;
    while (node && node !== document.body) {
        const parent: HTMLElement | null = node.parentElement;
        if (!parent) break;
        for (const child of Array.from(parent.children)) {
            if (child === node || !(child instanceof HTMLElement)) continue;
            if (child.matches(PORTAL_OVERLAY)) continue;
            saved.push({ el: child, aria_hidden: child.getAttribute('aria-hidden'), inert: child.inert });
            child.inert = true;
            child.setAttribute('aria-hidden', 'true');
        }
        node = parent;
    }
    return () => {
        document.documentElement.style.overflow = prev_overflow;
        for (const { el, aria_hidden, inert } of saved) {
            el.inert = inert;
            if (aria_hidden === null) el.removeAttribute('aria-hidden');
            else el.setAttribute('aria-hidden', aria_hidden);
        }
    };
}

/** Selects one entity at a time (including unrecorded entities and belts) so the entity panel stays focused. */
function replaySelectTool(): PictureTool {
    const selecting = selectTool();
    return {
        ...selecting, key: 'replay-select', selects_one: true,
        start(picture) {
            const session = selecting.start(picture);
            return {
                ...session,
                pointer: event => session.pointer?.({ ...event, shift: false, ctrl: false }),
                key: ({ key, shift, ctrl }) => (ctrl && key.toLowerCase() === 'a') || (shift && /^(Arrow|Page|Enter$| $)/.test(key)),
            };
        },
    };
}

interface LayoutReplayProps {
    active: boolean; running?: boolean; picture: BuildPicture; config: Config | null; recording: TimelineRecording | null;
    status: 'idle' | 'loading' | 'ready' | 'error'; error: string | null; identity: string; tick: number; onTick(tick: number): void; clock_label?: string;
}

/** Replay on the layout picture: turning arms, machine states, progress, inventories, entity panel, filters, legend, full screen, and bottom transport bar. */
export function LayoutReplay({ active, running = false, picture, config, recording, status, error, identity, tick, onTick, clock_label }: LayoutReplayProps) {
    const { iconLabel, recipeLabel, itemLabel } = useGameNames();
    const reduced_motion = useReducedMotion();
    const theme = useTheme();
    const narrow = useMediaQuery(theme.breakpoints.down('md'), { noSsr: true });
    const side_panel = useMediaQuery(theme.breakpoints.up('lg'), { noSsr: true });
    const [selection, setSelection] = useState<ReadonlySet<string>>(NOTHING);
    const [view, setView] = useState<RouteCamera | null>(null);
    const [fullscreen, setFullscreen] = useState(false);
    const [reserved_height, setReservedHeight] = useState<number | null>(null);
    const [prev_picture, setPrevPicture] = useState(picture);
    const [prev_active, setPrevActive] = useState(active);
    const [prev_running, setPrevRunning] = useState(running);
    if (prev_picture !== picture) {
        setPrevPicture(picture);
        if (selection.size > 0) setSelection(NOTHING);
        if (view !== null) setView(null);
        if (fullscreen) setFullscreen(false);
    }
    if (prev_active !== active) {
        setPrevActive(active);
        if (!active && fullscreen) setFullscreen(false);
    }
    if (prev_running !== running) {
        setPrevRunning(running);
        if (running && fullscreen) setFullscreen(false);
    }
    const [filter, setFilter] = useState<ReplayFilter>('everything');
    const [legend_open, setLegendOpen] = useState(false);
    const [play_button, setPlayButton] = useState<HTMLButtonElement | null>(null);
    const [panel_el, setPanelEl] = useState<HTMLElement | null>(null);
    const trap_host_ref = useRef<HTMLDivElement | null>(null);
    const root_ref = useRef<HTMLDivElement | null>(null);
    const fullscreen_btn_ref = useRef<HTMLButtonElement | null>(null);
    const opened_by_picture_key_ref = useRef(false);
    const pending_panel_reveal_ref = useRef(false);
    const click_seq_ref = useRef<{ started_closed: boolean; mouse_down: { target: Element; pointer_id: number } | null }>({
        started_closed: false,
        mouse_down: null,
    });
    const panel_variant = (side_panel || (fullscreen && !narrow)) ? 'side' : narrow ? 'phone' : 'dock';

    const selected_key = useMemo(() => {
        for (const key of selection) if (picture.scene.by_key.has(key)) return key;
        return null;
    }, [selection, picture.scene]);
    const select_one_tool = useMemo(() => replaySelectTool(), []);

    const index = useMemo(() => recording ? createLayoutReplayIndex(picture, recording, config) : null, [picture, recording, config]);
    const end_tick = recording?.end_tick ?? 0;
    const empty_recording = recording !== null && recording.entities.length === 0;
    const disabled = !recording || empty_recording || status !== 'ready';
    const no_playback = disabled || end_tick <= 0;
    const playback = useReplayPlayback({ active, identity, picture, end_tick, disabled, reduced_motion, tick, onTick });

    const { first_transfer, last_transfer } = useMemo(() => {
        if (!index) return { first_transfer: null, last_transfer: null };
        const in_range = index.flow.transferTicks.filter(t => t >= 0 && t <= end_tick);
        return { first_transfer: in_range[0] ?? null, last_transfer: in_range.at(-1) ?? null };
    }, [index, end_tick]);

    const { setBar, sync: syncHud } = useReplayHud(end_tick, first_transfer, last_transfer, disabled);
    const chests = config?.chests;
    const panel_formatters = useMemo(() => ({ chests, itemLabel }), [chests, itemLabel]);
    const syncPanel = useCallback(
        (frac_tick: number, force = false) => syncReplayPanel(panel_el, index, selected_key, frac_tick, panel_formatters, force),
        [panel_el, index, selected_key, panel_formatters],
    );
    const onFrame = useCallback((frac_tick: number) => {
        syncHud(frac_tick);
        syncPanel(frac_tick, false);
    }, [syncHud, syncPanel]);

    const look = useMemo<PictureLook>(() => index ? { ...DEFAULT_LOOK, inserters: { ...DEFAULT_LOOK.inserters, hidden_arms: index.recorded_inserter_keys } } : DEFAULT_LOOK, [index]);
    const static_tick = playback.moving ? -1 : playback.tick;
    const layers = useMemo(() => {
        void static_tick;
        return index ? [layoutReplayLayer(index, playback.tickAt, { moving: playback.moving, reduced_motion, filter, onFrame })] : [];
    }, [index, playback.moving, playback.tickAt, reduced_motion, filter, onFrame, static_tick]);

    const scrub = useReplayScrub(end_tick, disabled ? undefined : playback.seek);
    const prev_disabled = disabled || first_transfer === null || (!playback.moving && playback.tick <= first_transfer);
    const next_disabled = disabled || last_transfer === null || (!playback.moving && playback.tick >= last_transfer);
    // Synchronously keep the live HUD and entity panel DOM on the exact last-painted (fractional) tick across any re-render during smooth play.
    useLayoutEffect(() => {
        if (!playback.moving) return;
        const live = playback.liveFracTick();
        syncHud(live);
        syncPanel(live, true);
    });

    const togglePlayPreservingFocus = useCallback(() => {
        if (!playback.playing && !reduced_motion && document.activeElement?.closest('[data-replay-tick-slot]')) {
            play_button?.focus();
        }
        playback.togglePlay();
    }, [playback, reduced_motion, play_button]);

    const jumpTransfer = (direction: -1 | 1) => {
        if (!index || disabled) return;
        const target = adjacentTransfer(index.flow, playback.liveTick(), direction, 0, end_tick);
        if (target !== null) playback.seek(target);
    };

    const labelOf = useCallback((item: SceneItem) => {
        const entity = pinnedOf(picture, new Set([item.key])), name = nameOf(item);
        const made = item.kind === 'box' ? item.box.corner : undefined;
        return [entity === null ? (name ? iconLabel(name) : '') : entityLabelIn(chests, entity.kind, entity.id),
            made && (made.recipe ? recipeLabel(made.name) : itemLabel(made.name))].filter(Boolean).join(', ');
    }, [picture, chests, iconLabel, recipeLabel, itemLabel]);

    const handleSelectionChange = useCallback((next: ReadonlySet<string>, at?: { x: number; y: number }) => {
        let next_key: string | null = null;
        for (const key of next) {
            if (picture.scene.by_key.has(key)) { next_key = key; break; }
        }
        if (next_key !== null) {
            opened_by_picture_key_ref.current = at === undefined && document.activeElement?.closest('[data-route-diagram]') !== null;
            if (panel_variant === 'dock' && selected_key === null) {
                pending_panel_reveal_ref.current = true;
            }
        } else {
            opened_by_picture_key_ref.current = false;
            pending_panel_reveal_ref.current = false;
        }
        setSelection(next);
    }, [picture.scene, panel_variant, selected_key]);

    const closePanel = useCallback(() => {
        const to_picture = opened_by_picture_key_ref.current;
        opened_by_picture_key_ref.current = false;
        pending_panel_reveal_ref.current = false;
        setSelection(NOTHING);
        const diagram = to_picture ? root_ref.current?.querySelector<HTMLElement>('[data-route-diagram]') : null;
        (diagram ?? root_ref.current)?.focus({ preventScroll: true });
    }, []);

    const enterFullscreen = useCallback(() => {
        const height = root_ref.current?.getBoundingClientRect().height ?? 0;
        setReservedHeight(height > 0 ? height : null);
        setFullscreen(true);
    }, []);

    const exitFullscreen = useCallback((restore_focus = true) => {
        setFullscreen(false);
        if (restore_focus) {
            queueMicrotask(() => { fullscreen_btn_ref.current?.focus({ preventScroll: true }); });
        }
    }, []);

    // Lock page scroll and hide background page from keyboard/screen readers while full screen is active.
    useEffect(() => {
        if (!fullscreen || !trap_host_ref.current) return;
        return lockPageBehind(trap_host_ref.current);
    }, [fullscreen]);

    const isTrapEnabled = useCallback(() => {
        const root = root_ref.current;
        for (const el of document.querySelectorAll(TRAP_YIELD_OVERLAY)) {
            if (root && root.contains(el)) continue;
            if (isVisibleOverlay(el)) return false;
        }
        return true;
    }, []);

    // Reveal the docked panel's head and first rows once on the opening selection event, without moving the outer page.
    useLayoutEffect(() => {
        if (!pending_panel_reveal_ref.current) return;
        if (panel_variant !== 'dock' || selected_key === null) {
            pending_panel_reveal_ref.current = false;
            return;
        }
        if (!panel_el || !root_ref.current) return;
        pending_panel_reveal_ref.current = false;
        const scroller = root_ref.current;
        const scroller_rect = scroller.getBoundingClientRect();
        const panel_rect = panel_el.getBoundingClientRect();
        const next_top = dockPanelScrollTop(
            { scroll_top: scroller.scrollTop, client_height: scroller.clientHeight, scroll_height: scroller.scrollHeight, top: scroller_rect.top, bottom: scroller_rect.bottom },
            { top: panel_rect.top, bottom: panel_rect.bottom, height: panel_rect.height },
        );
        if (next_top === null) return;
        if (typeof scroller.scrollTo === 'function') {
            scroller.scrollTo({ top: next_top, behavior: reduced_motion ? 'auto' : 'smooth' });
        } else {
            scroller.scrollTop = next_top;
        }
    }, [panel_el, panel_variant, selected_key, reduced_motion]);

    // Escape closes one layer at a time: dialog or open menu -> entity panel -> full screen; outside full screen with no panel open, Escape lets the surrounding results view handle it.
    useEffect(() => {
        if (!active || (selected_key === null && !fullscreen)) return;
        const onWindowEscape = (event: globalThis.KeyboardEvent) => {
            if (event.key !== 'Escape' || event.defaultPrevented) return;
            if (hasPopupAbove(event, root_ref.current)) return;
            event.preventDefault();
            event.stopPropagation();
            if (selected_key !== null) closePanel();
            else exitFullscreen(true);
        };
        window.addEventListener('keydown', onWindowEscape, true);
        return () => window.removeEventListener('keydown', onWindowEscape, true);
    }, [active, selected_key, fullscreen, closePanel, exitFullscreen]);

    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.defaultPrevented) return;
        const target = event.target as HTMLElement;
        if (target.closest('[role="dialog"]:not([data-replay-fullscreen])')) return;
        if (event.key === 'Escape' && (selected_key !== null || fullscreen) && !hasPopupAbove(event.nativeEvent, root_ref.current)) {
            event.preventDefault();
            event.stopPropagation();
            if (selected_key !== null) closePanel();
            else exitFullscreen(true);
            return;
        }
        if (disabled) return;
        if (target.closest('input,textarea,[role="combobox"],[role="listbox"],[role="menu"],[role="option"]')) return;
        if (event.key === ' ') {
            if (target.closest('button,a[href],summary,[role="button"]')) return;
            event.preventDefault();
            togglePlayPreservingFocus();
        } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            if (target.closest('[role="slider"]')) return;
            event.preventDefault();
            playback.step((event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 15 : 1));
        } else if (event.key === '[') { event.preventDefault(); jumpTransfer(-1); }
        else if (event.key === ']') { event.preventDefault(); jumpTransfer(1); }
    };

    const onSliderKeyDown = (event: KeyboardEvent<HTMLElement>) => {
        if (disabled) return;
        const current = playback.liveTick();
        const next = event.key === 'ArrowRight' || event.key === 'ArrowUp' ? current + (event.shiftKey ? 15 : 1)
            : event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? current - (event.shiftKey ? 15 : 1)
                : event.key === 'Home' ? 0 : event.key === 'End' ? end_tick : null;
        if (next === null) return;
        event.preventDefault();
        event.stopPropagation();
        playback.seek(Math.max(0, Math.min(end_tick, Math.round(next))));
    };

    const blocksFollowUpClick = (detail: number) =>
        detail >= 2 && click_seq_ref.current.started_closed && selected_key !== null;

    const onPointerDownCapture = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (event.pointerType !== 'mouse' || event.button !== 0) return;
        if (blocksFollowUpClick(event.detail)) {
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        click_seq_ref.current.mouse_down = event.target instanceof Element
            ? { target: event.target, pointer_id: event.pointerId }
            : null;
    };

    const onMouseDownCapture = (event: ReactMouseEvent<HTMLDivElement>) => {
        if (event.button !== 0) return;
        if (event.detail <= 1) {
            click_seq_ref.current.started_closed = selected_key === null;
            return;
        }
        if (!blocksFollowUpClick(event.detail)) return;
        event.preventDefault();
        event.stopPropagation();
        const pending = click_seq_ref.current.mouse_down;
        click_seq_ref.current.mouse_down = null;
        if (pending && pending.target.isConnected && typeof PointerEvent === 'function') {
            pending.target.dispatchEvent(new PointerEvent('pointercancel', {
                pointerId: pending.pointer_id,
                pointerType: 'mouse',
                bubbles: true,
            }));
        }
    };

    const onPointerUpCapture = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (event.pointerType !== 'mouse' || event.button !== 0) return;
        click_seq_ref.current.mouse_down = null;
        if (blocksFollowUpClick(event.detail)) {
            event.preventDefault();
            event.stopPropagation();
        }
    };

    const onMouseClickCapture = (event: ReactMouseEvent<HTMLDivElement>) => {
        if (event.button !== 0 || !blocksFollowUpClick(event.detail)) return;
        event.preventDefault();
        event.stopPropagation();
    };

    const pct = end_tick > 0 ? `${(playback.tick / end_tick) * 100}%` : '0%';
    const tick_width = `calc(${Math.max(4, String(end_tick).length)}ch + 44px)`;
    const notices = [
        clock_label && `Showing ${clock_label}`,
        recording && recording.copies > 1 && 'One modelled copy',
        recording?.truncated && `Recording truncated at tick ${recording.end_tick} of ${Math.ceil(recording.requested_ticks)}`,
        reduced_motion && 'Reduced motion',
        status === 'loading' && 'Recording this clock’s activity…',
        empty_recording && 'Nothing recorded in this period',
        error,
    ].filter((text): text is string => Boolean(text));

    const inspector = selected_key !== null && (
        <ReplayInspector onPanelRef={setPanelEl} picture={picture} config={config} index={index} status={status} error={error}
            entity_key={selected_key} tick={playback.tick} variant={panel_variant} onClose={closePanel} />
    );
    const use_side_panel = panel_variant === 'side';
    const full_phone = fullscreen && narrow;

    return (
        <div
            ref={trap_host_ref}
            style={fullscreen && reserved_height !== null ? { display: 'block', height: reserved_height, width: '100%', flexShrink: 0 } : { display: 'contents' }}
        >
            <FocusTrap open={fullscreen} disableRestoreFocus isEnabled={isTrapEnabled}>
                <Box ref={root_ref} component="section"
                    role={fullscreen ? 'dialog' : undefined}
                    aria-modal={fullscreen ? true : undefined}
                    aria-label="Layout replay"
                    data-layout-replay=""
                    data-replay-fullscreen={fullscreen ? '' : undefined}
                    tabIndex={-1}
                    onKeyDown={onKeyDown}
                    onPointerDownCapture={onPointerDownCapture}
                    onMouseDownCapture={onMouseDownCapture}
                    onPointerUpCapture={onPointerUpCapture}
                    onMouseUpCapture={onMouseClickCapture}
                    onClickCapture={onMouseClickCapture}
                    onDoubleClickCapture={onMouseClickCapture}
                    sx={{
                        flex: narrow && !fullscreen ? 'none' : 1,
                        minHeight: 0,
                        display: 'flex',
                        flexDirection: 'column',
                        overflowY: narrow && !fullscreen ? 'visible' : 'auto',
                        outline: 'none',
                        ...(fullscreen && {
                            position: 'fixed',
                            inset: 0,
                            zIndex: theme.zIndex.modal - 1,
                            height: '100dvh',
                            maxHeight: '100dvh',
                            bgcolor: 'var(--studio-canvas)',
                        }),
                    }}>
                    <Box data-replay-top-bar="" sx={{
                        flexShrink: 0, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.75, px: 1.15, py: 0.5,
                        bgcolor: 'var(--studio-panel)', borderBottom: '1px solid var(--studio-edge)',
                    }}>
                        <ToggleButtonGroup size="small" exclusive value={filter} aria-label="Replay overlay filter" data-replay-filters=""
                            onChange={(_, next: ReplayFilter | null) => { if (next) setFilter(next); }}
                            sx={{ flexWrap: 'wrap', '& .MuiToggleButton-root': { py: 0.15, px: 0.85, fontSize: 11.5, lineHeight: 1.35, textTransform: 'none' } }}>
                            {FILTER_OPTIONS.map(opt => <ToggleButton key={opt.value} value={opt.value}>{opt.label}</ToggleButton>)}
                        </ToggleButtonGroup>
                        <MessageSlot active={fullscreen} in_bar overlay />
                        <Box sx={{ ml: 'auto', display: 'inline-flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap' }}>
                            <Button size="small" variant="outlined" color="inherit" onClick={() => setLegendOpen(true)} data-replay-legend-button=""
                                sx={{ py: 0.15, px: 0.9, fontSize: 11.5, fontWeight: 600, borderColor: 'var(--studio-control)', color: 'var(--studio-text)' }}>
                                Legend
                            </Button>
                            <Tooltip title={fullscreen ? 'Exit full screen (Esc)' : 'Full screen'} disableInteractive>
                                <IconButton ref={fullscreen_btn_ref} size="small"
                                    aria-label={fullscreen ? 'Exit full screen' : 'Full screen'}
                                    aria-pressed={fullscreen}
                                    data-replay-fullscreen-button=""
                                    onClick={() => { if (fullscreen) exitFullscreen(true); else enterFullscreen(); }}
                                    sx={{ p: 0.35, border: '1px solid var(--studio-control)', borderRadius: '4px', color: 'var(--studio-text)', '& svg': { fontSize: 17 } }}>
                                    {fullscreen ? <FullscreenExit /> : <Fullscreen />}
                                </IconButton>
                            </Tooltip>
                        </Box>
                    </Box>

                    <Box sx={{
                        display: 'flex',
                        flex: narrow && !fullscreen ? 'none' : '1 1 0',
                        minHeight: full_phone ? 220 : narrow ? undefined : 180,
                        minWidth: 0,
                        overflow: narrow && !fullscreen ? 'visible' : 'hidden',
                    }}>
                        <Box
                            onMouseDown={event => {
                                if ((event.target as Element).closest('[data-route-surface]')) {
                                    event.preventDefault();
                                    root_ref.current?.focus({ preventScroll: true });
                                }
                            }}
                            onPointerUp={event => {
                                if ((event.target as Element).closest('[data-route-surface]')) {
                                    root_ref.current?.focus({ preventScroll: true });
                                }
                            }}
                            sx={{
                                position: 'relative',
                                flex: 1,
                                height: narrow && !fullscreen ? 440 : undefined,
                                minHeight: full_phone ? 220 : narrow ? 420 : 180,
                                minWidth: 0,
                            }}>
                            <LayoutEntityPicture scene={picture.scene} selection={selection} onSelectionChange={handleSelectionChange}
                                labelOf={labelOf} tool={select_one_tool} layers={layers} look={look} height="100%"
                                view={view} onViewChange={setView}
                                show_locator={!narrow} keep_center_on_resize keep_selection_in_view full_screen={fullscreen} />

                            {notices.length > 0 && (
                                <Box data-replay-notices="" role="status" sx={{ position: 'absolute', left: 12, top: 10, zIndex: 4, display: 'flex', flexWrap: 'wrap', gap: 0.6, maxWidth: 'calc(100% - 24px)', pointerEvents: 'none' }}>
                                    {notices.map(text => (
                                        <Box key={text} sx={{ ...NOTICE_BOX, px: 1, py: 0.35, pointerEvents: 'auto' }}>
                                            <Typography variant="caption" sx={{ fontSize: 12, fontWeight: 600, color: text === error ? 'var(--studio-danger)' : 'var(--studio-title)' }}>{text}</Typography>
                                        </Box>
                                    ))}
                                </Box>
                            )}
                        </Box>
                        {use_side_panel && inspector}
                    </Box>

            <Box ref={setBar} data-replay-bar="" sx={{
                flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 0.5, px: 1.25, py: 0.75,
                bgcolor: 'var(--studio-panel)', borderTop: '1px solid var(--studio-edge)',
            }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.6, flexWrap: 'wrap' }}>
                    <Tooltip title="Previous transfer ([)" disableInteractive><span><IconButton size="small" aria-label="Previous transfer" data-replay-prev-transfer="" disabled={prev_disabled}
                        onClick={() => jumpTransfer(-1)} sx={{ p: 0.35, color: 'var(--studio-label)' }}><FastRewind sx={{ fontSize: 18 }} /></IconButton></span></Tooltip>
                    <Tooltip title="Step back one tick (←)" disableInteractive><span><IconButton size="small" aria-label="Step back one tick" disabled={no_playback}
                        onClick={() => playback.step(-1)} sx={{ p: 0.35, color: 'var(--studio-label)' }}><SkipPrevious sx={{ fontSize: 18 }} /></IconButton></span></Tooltip>
                    <Button ref={setPlayButton} size="small" variant="contained" color="success" disabled={no_playback} data-replay-play=""
                        startIcon={playback.playing ? <Pause sx={{ fontSize: 16 }} /> : <PlayArrow sx={{ fontSize: 16 }} />}
                        onClick={togglePlayPreservingFocus} sx={{ minWidth: 78, py: 0.25, px: 1, fontWeight: 700, fontSize: 12 }}>
                        {playback.playing ? 'Pause' : 'Play'}
                    </Button>
                    <Tooltip title="Step forward one tick (→)" disableInteractive><span><IconButton size="small" aria-label="Step forward one tick" disabled={no_playback}
                        onClick={() => playback.step(1)} sx={{ p: 0.35, color: 'var(--studio-label)' }}><SkipNext sx={{ fontSize: 18 }} /></IconButton></span></Tooltip>
                    <Tooltip title="Next transfer (])" disableInteractive><span><IconButton size="small" aria-label="Next transfer" data-replay-next-transfer="" disabled={next_disabled}
                        onClick={() => jumpTransfer(1)} sx={{ p: 0.35, color: 'var(--studio-label)' }}><FastForward sx={{ fontSize: 18 }} /></IconButton></span></Tooltip>
                    <SelectField value={playback.speed} options={[...REPLAY_SPEEDS]} onChange={playback.setSpeed} input_aria_label="Replay speed" render={value => `${value}×`}
                        sx={{ width: 64, '& .MuiSelect-select': { py: 0.3, pl: 0.85, pr: '22px !important', fontSize: 12, fontFamily: MONO } }} />
                    <Box data-replay-tick-slot="" sx={{ width: tick_width, flexShrink: 0 }}>
                        {playback.moving ? (
                            <Box data-replay-live-tick-box="" sx={{
                                position: 'relative', display: 'flex', alignItems: 'center', height: 30, px: 0.85,
                                borderRadius: '4px', border: '1px solid var(--studio-control)', bgcolor: 'var(--studio-inset)',
                            }}>
                                <Typography component="span" sx={{
                                    position: 'absolute', top: -8, left: 7, px: 0.4, bgcolor: 'var(--studio-panel)',
                                    color: 'var(--studio-quiet)', fontSize: 11, fontWeight: 600, lineHeight: 1.2,
                                }}>Tick</Typography>
                                <Typography component="span" data-replay-live-tick="" sx={{
                                    fontFamily: MONO, fontSize: 12.5, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: 'var(--studio-title)',
                                }}>{playback.tick}</Typography>
                            </Box>
                        ) : (
                            <NumberField size="small" label="Tick" value={playback.tick} min={0} max={end_tick} whole disabled={disabled}
                                onInputFocus={playback.pause} onEnter={() => play_button?.focus()} select_on_focus onValueChange={value => { if (value !== null) playback.seek(value); }}
                                input_attributes={{ 'data-tick-input': '' }}
                                sx={{ width: '100%',
                                    '& input': { py: 0.3, px: 0.7, fontSize: 12.5, fontFamily: MONO, fontWeight: 700 },
                                    '& label': { fontSize: 15, fontWeight: 600 }, '& .MuiInputAdornment-root button': { px: 0, minHeight: 0 }, '& .MuiInputAdornment-root svg': { fontSize: 11 } }} />
                        )}
                    </Box>
                    <Typography component="span" data-replay-readout="" variant="caption"
                        sx={{ ml: 'auto', fontFamily: MONO, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', color: 'var(--studio-quiet)', fontSize: 11.5 }}>
                        {playback.tick} / {end_tick} · {secondsText(playback.tick)}
                    </Typography>
                </Box>

                <Box role="slider" aria-label="Replay tick slider" aria-valuemin={0} aria-valuemax={end_tick} aria-valuenow={playback.tick}
                    aria-disabled={disabled || undefined} tabIndex={disabled ? -1 : 0} onKeyDown={onSliderKeyDown} {...scrub}
                    sx={{ position: 'relative', height: 18, display: 'flex', alignItems: 'center', cursor: disabled ? 'default' : 'ew-resize',
                        userSelect: 'none', touchAction: 'none', '&:focus-visible': { outline: '2px solid var(--studio-accent)', outlineOffset: 2, borderRadius: '3px' } }}>
                    <Box sx={{ position: 'relative', width: '100%', height: 4, borderRadius: 2, bgcolor: 'var(--studio-rule)' }}>
                        <Box data-replay-fill="" style={{ width: pct }} sx={{ position: 'absolute', left: 0, top: 0, bottom: 0, borderRadius: 2, bgcolor: 'var(--studio-accent)' }} />
                        <Box data-replay-thumb="" style={{ left: pct }} sx={{ position: 'absolute', top: '50%', transform: 'translate(-50%, -50%)', width: 12, height: 12, borderRadius: '50%', bgcolor: 'var(--studio-accent)', border: '2px solid var(--studio-panel)' }} />
                    </Box>
                </Box>

                <Typography variant="caption" data-replay-note="" sx={{ color: 'var(--studio-muted)', fontSize: 11, lineHeight: 1.25 }}>
                    Belt items are not recorded. Arm turns come from recorded pickups and drops.
                </Typography>
            </Box>

            {!use_side_panel && inspector}

            <ReplayLegendDialog open={legend_open} onClose={() => setLegendOpen(false)} recording={recording} />
                </Box>
            </FocusTrap>
        </div>
    );
}
