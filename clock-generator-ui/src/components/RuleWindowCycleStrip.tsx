import { Box, Typography } from '@mui/material';
import { WAKE_BAR_COLOR, WAKE_TRACK_COLOR } from '@/theme/chartColors';

/**
 * In forced colours the browser would paint over the bars' backgrounds and they would vanish, so the chart keeps its
 * own painting (`forced-color-adjust: none`) in the system's colours: bars, stripes and tracks in CanvasText, the
 * selection in Highlight
 */
const FORCED_COLORS = '@media (forced-colors: active)';

interface Span {
    start: number;
    end: number;
}

interface RuleWindowCycleStripProps {
    /** The rule's window cycle: positions 0 to `windowCycleTicks - 1` */
    window_cycle_ticks: number;
    /** The rule's valid wake windows, inclusive ticks */
    windows: Span[];
    /** The clock's wake windows for the same entity, on Results; null when there are none to compare */
    reference: Span[] | null;
}

const TRACK_HEIGHT = 16;
/** A 1-tick window is still drawn this wide; the sentence gives its true length */
const MIN_BAR_PX = 2;

const percent = (ticks: number, window_cycle_ticks: number) => `${(ticks / window_cycle_ticks) * 100}%`;

const track_sx = {
    position: 'relative',
    height: TRACK_HEIGHT,
    border: `1px solid ${WAKE_TRACK_COLOR}`,
    boxSizing: 'border-box',
    forcedColorAdjust: 'none',
    [FORCED_COLORS]: { borderColor: 'CanvasText' },
} as const;

const bar_sx = {
    position: 'absolute',
    top: 0,
    bottom: 0,
    minWidth: MIN_BAR_PX,
    boxSizing: 'border-box',
} as const;

const solid_sx = { ...bar_sx, bgcolor: WAKE_BAR_COLOR, [FORCED_COLORS]: { bgcolor: 'CanvasText' } } as const;
const outlined_sx = { ...bar_sx, border: `1px solid ${WAKE_BAR_COLOR}`, [FORCED_COLORS]: { borderColor: 'CanvasText' } } as const;

function Track({ label, spans, window_cycle_ticks, outlined }: { label: string; spans: Span[]; window_cycle_ticks: number; outlined: boolean }) {
    return (
        <Box>
            <Typography variant="caption" color="textSecondary" component="div">{label}</Typography>
            <Box sx={track_sx} data-rule-strip-track={outlined ? 'clock' : 'rule'}>
                {spans.map((span, index) => (
                    <Box
                        key={index}
                        data-rule-strip-bar={outlined ? 'clock' : 'rule'}
                        sx={outlined ? outlined_sx : solid_sx}
                        style={{ left: percent(span.start, window_cycle_ticks), width: percent(span.end - span.start + 1, window_cycle_ticks) }}
                    />
                ))}
            </Box>
        </Box>
    );
}

/**
 * The rule's wake windows drawn over one window cycle, and the clock's under them when Results has some: yours solid, the
 * clock's outlined, so the shape and the label tell them apart, not the colour. Hidden from screen readers: the
 * sentence and the caption above say the same in words.
 */
export function RuleWindowCycleStrip({ window_cycle_ticks, windows, reference }: RuleWindowCycleStripProps) {
    const inWindowCycle = (spans: Span[]) => spans.filter((span) => span.start <= span.end && span.start < window_cycle_ticks)
        .map(({ start, end }) => ({ start, end: Math.min(end, window_cycle_ticks - 1) }));
    return (
        <Box aria-hidden data-rule-strip="" sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, mt: 2, maxWidth: 560 }}>
            <Track label="Your enable windows" spans={inWindowCycle(windows)} window_cycle_ticks={window_cycle_ticks} outlined={false} />
            {reference && <Track label="The clock's enable windows" spans={inWindowCycle(reference)} window_cycle_ticks={window_cycle_ticks} outlined />}
            <Box sx={{ display: 'flex', justifyContent: 'space-between' }}>
                <Typography variant="caption" color="textSecondary">0</Typography>
                <Typography variant="caption" color="textSecondary">{window_cycle_ticks - 1}</Typography>
            </Box>
        </Box>
    );
}
