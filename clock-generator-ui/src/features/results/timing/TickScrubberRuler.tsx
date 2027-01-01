import { Box, Typography, useTheme } from '@mui/material';
import { formatNumberText, secondsText } from '@/utils/numberText';
import type { KeyboardEvent, ReactNode } from 'react';
import { clampTick, PLAYHEAD_KEYLINE_SX, tickGridStep, useTickScrub, type TickDomain } from '@/utils/tickScrub';

const MONO = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

interface TickScrubberRulerProps {
    domain: TickDomain;
    tick: number;
    onSeek(tick: number): void;
    label?: string;
    columns?: string;
    left_controls?: ReactNode;
    profile?: ReactNode;
    right_slot?: ReactNode;
}

export function TickScrubberRuler({
    domain, tick, onSeek, label = 'Route / Inserter · ticks', columns = '190px minmax(0, 1fr) 6px',
    left_controls, profile, right_slot,
}: TickScrubberRulerProps) {
    const scrub = useTickScrub(domain, onSeek);
    const down = useTheme().breakpoints.down('md');
    const span = domain.end - domain.start;
    const step = tickGridStep(span);
    const axis: number[] = [];
    if (span > 0 && Number.isFinite(span)) {
        for (let mark = Math.ceil(domain.start / step) * step; mark <= domain.end; mark += step) axis.push(mark);
    }
    const current = clampTick(tick, domain);
    const last = Math.max(domain.start, domain.end - 1);
    const tick_fraction = span > 0 ? (current - domain.start) / span : 0;
    const left = `${tick_fraction * 100}%`;
    const has_profile = profile !== undefined && profile !== null;

    const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
        let next: number;
        switch (event.key) {
            case 'ArrowRight':
            case 'ArrowUp': next = current + 1; break;
            case 'ArrowLeft':
            case 'ArrowDown': next = current - 1; break;
            case 'PageUp': next = current + step; break;
            case 'PageDown': next = current - step; break;
            case 'Home': next = domain.start; break;
            case 'End': next = last; break;
            default: return;
        }
        event.preventDefault();
        event.stopPropagation();
        onSeek(clampTick(next, domain));
    };

    return <Box style={{ gridTemplateColumns: columns }} sx={{ flexShrink: 0, display: 'grid', columnGap: 1, alignItems: 'end',
        px: 1, py: 0.4, bgcolor: 'var(--studio-ruler)', borderBottom: '1px solid var(--studio-rule)' }}>
        <div>
            <Typography variant="caption" sx={{ color: 'var(--studio-muted)', fontSize: 12, fontWeight: 600 }}>{label}</Typography>
            {left_controls}
        </div>
        <Box role="slider" aria-label="Playhead tick scrubber" aria-valuemin={domain.start} aria-valuemax={last} aria-valuenow={current}
            tabIndex={0} title="Click or drag along the ruler to scrub ticks" onKeyDown={onKeyDown} {...scrub}
            sx={{ position: 'relative', height: has_profile ? 52 : 38, cursor: 'ew-resize', userSelect: 'none', touchAction: 'none', [down]: { touchAction: 'pan-y' },
                '&:focus-visible': { outline: '2px solid var(--studio-accent)', outlineOffset: 2 } }}>
            <Box aria-hidden data-scrubber-track="" sx={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 2,
                bgcolor: 'var(--studio-control)', borderRadius: 1, pointerEvents: 'none' }} />
            {has_profile && <Box sx={{ position: 'absolute', inset: 'auto 0 2px' }}>{profile}</Box>}
            {axis.map(mark => {
                const fraction = (mark - domain.start) / span;
                return <Box key={mark} aria-hidden data-axis-mark=""
                    style={{ left: `${fraction * 100}%`, transform: fraction > 0.92 ? 'translateX(-100%)' : fraction > 0 ? 'translateX(-50%)' : undefined }}
                    sx={{ position: 'absolute', top: 1,
                        whiteSpace: 'nowrap', lineHeight: 1.15, pointerEvents: 'none', display: 'inline-flex', alignItems: 'baseline', gap: 0.4 }}>
                    <Typography variant="caption" component="span" sx={{ fontFamily: MONO, fontSize: 11, lineHeight: 1.2, fontWeight: 700, color: 'var(--studio-label)' }}>{formatNumberText(mark, { useGrouping: true })}{mark === 0 ? 't' : ''}</Typography>
                    <Typography variant="caption" component="span" data-axis-seconds="" sx={{ fontFamily: MONO, fontSize: 11, lineHeight: 1.2, color: 'var(--studio-minor)', [down]: { display: 'none' } }}>{secondsText(mark)}</Typography>
                </Box>;
            })}
            <Box aria-hidden data-playhead-line="" style={{ left }} sx={{ position: 'absolute', top: 18, bottom: 0, zIndex: 1, ...PLAYHEAD_KEYLINE_SX }} />
            <Box aria-hidden data-tick-pill="" style={{ left, transform: tick_fraction > 0.92 ? 'translateX(-90%)' : tick_fraction < 0.08 ? 'translateX(-10%)' : 'translateX(-50%)' }}
                sx={{ position: 'absolute', top: 18,
                    px: 0.55, py: '1px', borderRadius: '3px', bgcolor: 'var(--studio-accent)', color: 'var(--studio-on-accent)',
                fontFamily: MONO, fontSize: 12, fontWeight: 800, lineHeight: 1.15,
                boxShadow: '0 2px 6px color-mix(in srgb, var(--studio-shadow) 60%, transparent)', pointerEvents: 'none', zIndex: 2 }}>
                t={current}
            </Box>
        </Box>
        <div>{right_slot}</div>
    </Box>;
}
