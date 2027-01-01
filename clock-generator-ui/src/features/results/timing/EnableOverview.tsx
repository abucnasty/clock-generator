import ChevronLeft from '@mui/icons-material/ChevronLeft';
import ChevronRight from '@mui/icons-material/ChevronRight';
import { Box, ButtonBase } from '@mui/material';
import { memo, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { adjacentChange, type EnableChange } from './enableChanges';
import { enableProfilePath, projectTick } from './timingMarks';
import { enabledText, enabledNumbers } from './timingRows';

export interface Overview {
    changes: EnableChange[];
    current: EnableChange | undefined;
    /** The clock has a mining drill, so its texts name drills beside inserters */
    drills?: boolean;
    tag?: string;
}

export function ChangeButtons({ overview, tick, onSeek }: { overview: Overview; tick: number; onSeek(tick: number): void }) {
    const { changes, current, tag } = overview;
    const jump = (direction: -1 | 1) => {
        const to = adjacentChange(changes, tick, direction);
        const label = direction === 1 ? 'Next enable change' : 'Previous enable change';
        return <ButtonBase disabled={to === undefined} aria-label={label} title={to === undefined ? label : `${label} · tick ${to}`}
            onClick={() => to !== undefined && onSeek(to)}
            sx={{ border: '1px solid var(--studio-control)', borderRadius: '4px', width: 26, height: 24, '&:disabled': { opacity: 0.4 }, '&:hover': { bgcolor: 'var(--studio-hover)' } }}>
            {direction === 1 ? <ChevronRight fontSize="small" /> : <ChevronLeft fontSize="small" />}
        </ButtonBase>;
    };
    return <Box sx={{ display: 'flex', gap: 0.5, alignItems: 'center', justifyContent: 'space-between', color: 'var(--studio-title)', fontSize: 13, fontWeight: 700 }}>
        {jump(-1)}
        <span>{tag} {current?.on.length ?? 0} enabled</span>
        {jump(1)}
    </Box>;
}

function changeAtCssX(changes: EnableChange[], start: number, span: number, width_css: number, pointer_x: number): EnableChange | undefined {
    let low = 0;
    let high = changes.length - 1;
    let found = -1;
    while (low <= high) {
        const mid = (low + high) >> 1;
        if (projectTick(changes[mid].tick, start, span, width_css) <= pointer_x) {
            found = mid;
            low = mid + 1;
        } else {
            high = mid - 1;
        }
    }
    return found >= 0 ? changes[found] : undefined;
}

/** Each step spans exactly the same ticks as the lanes below. */
export const EnableProfile = memo(function EnableProfile({ changes, start, end, drills = false }: { changes: EnableChange[]; start: number; end: number; drills?: boolean }) {
    const svg_ref = useRef<SVGSVGElement | null>(null);
    const peak = useMemo(() => changes.reduce((max, change) => Math.max(max, change.on.length), 1), [changes]);
    const path_d = useMemo(() => enableProfilePath(changes, start, end, peak), [changes, start, end, peak]);
    const [pointer_x, setPointerX] = useState<number | null>(null);
    const [strip_width, setStripWidth] = useState(0);
    const span = end - start;

    useEffect(() => {
        const element = svg_ref.current;
        if (!element || typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(() => {
            const width = element.getBoundingClientRect().width;
            if (width > 0) setStripWidth(width);
        });
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    const hover_title = useMemo(() => {
        if (pointer_x === null || strip_width <= 0 || changes.length === 0 || span <= 0) return undefined;
        const change = changeAtCssX(changes, start, span, strip_width, Math.max(0, Math.min(strip_width, pointer_x)));
        return change ? `Tick ${change.tick} · ${change.on.length ? enabledText(change.on) : 'None enabled'}` : undefined;
    }, [pointer_x, strip_width, changes, start, span]);
    const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
        const rect = event.currentTarget.getBoundingClientRect();
        const width = Math.max(1, rect.width);
        if (width !== strip_width) setStripWidth(width);
        setPointerX(Math.max(0, Math.min(width, event.clientX - rect.left)));
    };
    return <svg ref={svg_ref} width="100%" height="14" viewBox={`0 0 ${span} ${peak}`} preserveAspectRatio="none"
        role="img" aria-label={`Number of enabled inserters${drills ? ' and drills' : ''} over time`}
        onPointerMove={onPointerMove} onPointerLeave={() => setPointerX(null)}
        style={{ display: 'block' }}>
        <title>{hover_title ?? ''}</title>
        {path_d && <path d={path_d} fill="var(--studio-pulse)" stroke="var(--studio-ruler)" strokeWidth={0.8} vectorEffect="non-scaling-stroke" />}
    </svg>;
});

/** A short, actionable event list for the layout, including changes with equal counts. */
export function NextChanges({ changes, tick, onSeek, tag, drills = false }: { changes: EnableChange[]; tick: number; onSeek(tick: number): void; tag?: string; drills?: boolean }) {
    const upcoming = changes.filter(change => change.tick > tick).slice(0, 3);
    return <Box sx={{ borderTop: '1px solid var(--studio-frame)', p: 1.25, bgcolor: 'var(--studio-panel)', minHeight: 150 }}>
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', mb: 0.75 }}>
            <strong>{tag && tag + " · "}Enable changes</strong>
            <Box component="span" sx={{ color: 'var(--studio-pulse)', fontFamily: 'monospace', fontSize: 13 }}>Tick {tick}</Box>
        </Box>
        {upcoming.map(change => {
            const prev = changes[changes.indexOf(change) - 1]?.on ?? [];
            const added = change.on.filter(id => !prev.includes(id));
            const removed = prev.filter(id => !change.on.includes(id));
            return <ButtonBase key={change.tick} onClick={() => onSeek(change.tick)} sx={{
                display: 'flex', gap: 1.25, width: '100%', textAlign: 'left', justifyContent: 'start', minHeight: 32,
                borderTop: '1px solid var(--studio-rule)', fontSize: 13, '&:hover': { bgcolor: 'var(--studio-hover)' },
            }}>
                <Box component="b" sx={{ minWidth: 58, color: 'var(--studio-pulse)', fontFamily: 'monospace' }}>{change.tick}t</Box>
                <span>{[added.length && `On · ${enabledNumbers(added, drills)}`, removed.length && `Off · ${enabledNumbers(removed, drills)}`].filter(Boolean).join('   /   ')}</span>
                <ChevronRight sx={{ ml: 'auto', fontSize: 18 }} />
            </ButtonBase>;
        })}
        {!upcoming.length && <Box sx={{ color: 'var(--studio-secondary)', fontSize: 13 }}>No further changes in this range.</Box>}
    </Box>;
}
