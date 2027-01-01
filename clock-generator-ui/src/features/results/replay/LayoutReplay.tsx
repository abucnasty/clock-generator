import { Box, Button, IconButton, Tooltip, Typography, useMediaQuery, useTheme } from '@mui/material';
import FastForward from '@mui/icons-material/FastForward';
import FastRewind from '@mui/icons-material/FastRewind';
import Pause from '@mui/icons-material/Pause';
import PlayArrow from '@mui/icons-material/PlayArrow';
import SkipNext from '@mui/icons-material/SkipNext';
import SkipPrevious from '@mui/icons-material/SkipPrevious';
import { useCallback, useLayoutEffect, useMemo, useState, type KeyboardEvent } from 'react';
import type { Config, TimelineRecording } from 'clock-generator/browser';
import { LayoutEntityPicture } from '@/components/LayoutEntityPicture';
import { NumberField } from '@/controls/NumberField';
import { SelectField } from '@/controls/SelectField';
import { useGameNames } from '@/hooks/useGameNames';
import { entityLabelIn } from '@/utils/entityLabel';
import { adjacentTransfer } from '@/utils/flowReplay';
import type { BuildPicture } from '@/utils/layoutBuildPicture';
import { pinnedOf } from '@/utils/layoutClockLayers';
import { DEFAULT_LOOK, type PictureLook } from '@/utils/layoutLook';
import type { SceneItem } from '@/utils/layoutRouteScene';
import { secondsText } from '@/utils/numberText';
import { layoutReplayLayer } from './replayLayer';
import { REPLAY_SPEEDS, useReducedMotion, useReplayHud, useReplayPlayback, useReplayScrub } from './replayPlayback';
import { createLayoutReplayIndex } from './replayState';

const MONO = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
const NOTHING: ReadonlySet<string> = new Set();
const nameOf = (item: SceneItem) => item.kind === 'box' ? item.box.name : item.kind === 'piece' ? item.piece.name : item.kind === 'inserter' ? item.inserter.name : undefined;
const NOTICE_BOX = { bgcolor: 'var(--studio-panel)', border: '1px solid var(--studio-edge)', borderRadius: '6px', boxShadow: '0 4px 14px color-mix(in srgb, var(--studio-shadow) 45%, transparent)' } as const;

interface LayoutReplayProps {
    active: boolean; picture: BuildPicture; config: Config | null; recording: TimelineRecording | null;
    status: 'idle' | 'loading' | 'ready' | 'error'; error: string | null; identity: string; tick: number; onTick(tick: number): void; clock_label?: string;
}

/** Replay on the layout picture: turning arms, machine states, progress, inventories and bottom transport bar. */
export function LayoutReplay({ active, picture, config, recording, status, error, identity, tick, onTick, clock_label }: LayoutReplayProps) {
    const { iconLabel, recipeLabel, itemLabel } = useGameNames();
    const reduced_motion = useReducedMotion();
    const narrow = useMediaQuery(useTheme().breakpoints.down('md'), { noSsr: true });
    const [selection, setSelection] = useState<ReadonlySet<string>>(NOTHING);
    const [play_button, setPlayButton] = useState<HTMLButtonElement | null>(null);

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
    const look = useMemo<PictureLook>(() => index ? { ...DEFAULT_LOOK, inserters: { ...DEFAULT_LOOK.inserters, hidden_arms: index.recorded_inserter_keys } } : DEFAULT_LOOK, [index]);
    const static_tick = playback.moving ? -1 : playback.tick;
    const layers = useMemo(() => {
        void static_tick;
        return index ? [layoutReplayLayer(index, playback.tickAt, { moving: playback.moving, reduced_motion, onFrame: syncHud })] : [];
    }, [index, playback.moving, playback.tickAt, reduced_motion, syncHud, static_tick]);

    const scrub = useReplayScrub(end_tick, disabled ? undefined : playback.seek);
    const prev_disabled = disabled || first_transfer === null || (!playback.moving && playback.tick <= first_transfer);
    const next_disabled = disabled || last_transfer === null || (!playback.moving && playback.tick >= last_transfer);
    // Synchronously keep the live HUD DOM on the single last-painted tick across any re-render during smooth play (e.g. speed change).
    useLayoutEffect(() => {
        if (playback.moving) syncHud(playback.liveTick());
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

    const chests = config?.chests;
    const labelOf = useCallback((item: SceneItem) => {
        const entity = pinnedOf(picture, new Set([item.key])), name = nameOf(item);
        const made = item.kind === 'box' ? item.box.corner : undefined;
        return [entity === null ? (name ? iconLabel(name) : '') : entityLabelIn(chests, entity.kind, entity.id),
            made && (made.recipe ? recipeLabel(made.name) : itemLabel(made.name))].filter(Boolean).join(', ');
    }, [picture, chests, iconLabel, recipeLabel, itemLabel]);

    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.defaultPrevented || disabled) return;
        const target = event.target as HTMLElement;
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

    return (
        <Box component="section" aria-label="Layout replay" data-layout-replay="" tabIndex={-1} onKeyDown={onKeyDown}
            sx={{ flex: narrow ? 'none' : 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: narrow ? 'visible' : 'hidden', outline: 'none' }}>
            <Box sx={{ position: 'relative', flex: narrow ? 'none' : 1, height: narrow ? 440 : undefined, minHeight: narrow ? 420 : 220, minWidth: 0 }}>
                <LayoutEntityPicture scene={picture.scene} selection={selection} onSelectionChange={setSelection}
                    labelOf={labelOf} layers={layers} look={look} height="100%" show_locator={!narrow} />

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
        </Box>
    );
}
