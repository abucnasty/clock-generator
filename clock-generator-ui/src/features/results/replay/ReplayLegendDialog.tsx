import { REPLAY } from '@/theme/replayColors';
import { Box, Typography } from '@mui/material';
import type { TimelineRecording } from 'clock-generator/browser';
import { isItemRef } from 'clock-generator/light';
import { AppDialog } from '@/controls/AppDialog';
import { timingPaint } from '@/theme/timingPaint';
import { timelineStateLabel, timelineStateStyle } from '../timing/timelinePresentation';

const DEFAULT_STATES = [
    'working',
    'item_ingredient_shortage',
    'full_output',
    'no_fuel',
    'waiting_for_source_items',
    'waiting_for_more_items',
    'waiting_for_space_in_destination',
    'disabled_by_control_behavior',
] as const;

const SWATCH_SX = { width: 18, height: 10, borderRadius: '2px', border: '1px solid var(--studio-control)', flexShrink: 0 } as const;
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

interface ReplayLegendDialogProps {
    open: boolean;
    onClose(): void;
    recording: TimelineRecording | null;
}

/** Legend for the layout replay: state colours, progress and held-item cues, notes, and transport keys. */
export function ReplayLegendDialog({ open, onClose, recording }: ReplayLegendDialogProps) {
    if (!open) return null;
    const recorded_states = recording ? [...new Set(
        recording.entities.flatMap(entity =>
            entity.signals.find(s => s.id === 'state')?.values.filter((v): v is string => !isItemRef(v) && typeof v === 'string') ?? []),
    )] : [];
    const states = recorded_states.length > 0 ? recorded_states : [...DEFAULT_STATES];

    return (
        <AppDialog open={open} onClose={onClose} title="Layout replay legend" close_button max_width="sm">
            <Typography variant="caption" color="textSecondary" component="p" sx={{ mb: 0.75, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                Entity states
            </Typography>
            <Box component="ul" aria-label="Layout replay state legend" sx={{ listStyle: 'none', m: 0, mb: 1.75, p: 0, display: 'flex', flexWrap: 'wrap', gap: 1.25 }}>
                {states.map(state => (
                    <Box component="li" key={state} sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.6 }}>
                        <Box aria-hidden sx={{ ...SWATCH_SX, ...timingPaint(timelineStateStyle(state)) }} />
                        <Typography variant="caption" sx={{ fontSize: 12.5 }}>{timelineStateLabel(state)}</Typography>
                    </Box>
                ))}
            </Box>

            <Typography variant="caption" color="textSecondary" component="p" sx={{ mb: 0.75, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                Progress and held items
            </Typography>
            <Box component="ul" aria-label="Layout replay item cues" sx={{ listStyle: 'none', m: 0, mb: 1.75, p: 0, display: 'grid', gap: 0.65 }}>
                <Box component="li" sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                    <Box aria-hidden sx={{ width: 22, height: 5, borderRadius: '2px', bgcolor: REPLAY.craft, flexShrink: 0 }} />
                    <Typography variant="caption" sx={{ fontSize: 12.5 }}>Craft progress bar (bottom of a machine)</Typography>
                </Box>
                <Box component="li" sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                    <Box aria-hidden sx={{ width: 22, height: 4, borderRadius: '2px', bgcolor: REPLAY.bonus, flexShrink: 0 }} />
                    <Typography variant="caption" sx={{ fontSize: 12.5 }}>Productivity bonus bar (above craft progress)</Typography>
                </Box>
                <Box component="li" sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                    <Box aria-hidden sx={{ width: 22, height: 12, borderRadius: '3px', bgcolor: REPLAY.count, border: `1.5px solid ${REPLAY.held}`, flexShrink: 0 }} />
                    <Typography variant="caption" sx={{ fontSize: 12.5 }}>Items held in an inserter hand</Typography>
                </Box>
                <Box component="li" sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                    <Box aria-hidden sx={{ width: 22, height: 12, borderRadius: '3px', bgcolor: REPLAY.count, border: `1.5px solid ${REPLAY.output}`, flexShrink: 0 }} />
                    <Typography variant="caption" sx={{ fontSize: 12.5 }}>Machine output buffer (neutral border for ingredients, fuel, and chests)</Typography>
                </Box>
                <Box component="li" sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                    <Box aria-hidden sx={{ width: 12, height: 12, borderRadius: '50%', border: `2px solid ${REPLAY.output}`, flexShrink: 0, ml: 0.6 }} />
                    <Typography variant="caption" sx={{ fontSize: 12.5 }}>Pickup or drop at this tick (hidden under reduced motion)</Typography>
                </Box>
            </Box>

            <Typography variant="caption" color="textSecondary" component="p" sx={{ mb: 0.75, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                Keyboard
            </Typography>
            <Box component="ul" aria-label="Layout replay shortcuts" sx={{ listStyle: 'none', m: 0, mb: 1.5, p: 0, display: 'grid', gap: 0.4 }}>
                {[
                    ['Space', 'Play or pause'],
                    ['← / →', 'Step back or forward 1 tick (Shift for 15)'],
                    ['[ / ]', 'Previous or next transfer'],
                    ['Esc', 'Close dialog, panel, or full screen'],
                    ['Tab', 'Move between filters, legend, picture, panel, and controls'],
                    ['Picture', 'After Tab: arrows and Page Up/Down move between entities, Enter opens the panel, Space still plays'],
                ].map(([key, desc]) => (
                    <Box component="li" key={key} sx={{ display: 'flex', alignItems: 'baseline', gap: 1 }}>
                        <Box component="kbd" sx={{ fontFamily: MONO, fontSize: 11.5, fontWeight: 700, px: 0.6, py: 0.1, borderRadius: '3px', border: '1px solid var(--studio-control)', bgcolor: 'var(--studio-inset)', minWidth: 54, textAlign: 'center', flexShrink: 0 }}>{key}</Box>
                        <Typography variant="caption" sx={{ fontSize: 12.5 }}>{desc}</Typography>
                    </Box>
                ))}
            </Box>

            <Typography variant="caption" color="textSecondary" component="p" sx={{ fontSize: 12, lineHeight: 1.4 }}>
                Belt items are not recorded. Arm turns are worked out from recorded pickups and drops.
                {recording && recording.copies > 1 ? ' This recording models one copy.' : ''}
            </Typography>
        </AppDialog>
    );
}
