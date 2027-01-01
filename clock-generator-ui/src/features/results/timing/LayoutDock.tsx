import { DRAWING } from '@/theme/layoutColors';
import { inserterRowsOf } from './timingRows';
import type { EntitySelection } from '@/utils/entitySelector';
import { Box, Button, IconButton, Typography, useMediaQuery, useTheme } from '@mui/material';
import FocusTrap from '@mui/material/Unstable_TrapFocus';
import Fullscreen from '@mui/icons-material/Fullscreen';
import FullscreenExit from '@mui/icons-material/FullscreenExit';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Config } from 'clock-generator/browser';
import type { ClockInstallFacts } from '@/worker/installFacts';
import { configToFormData } from '@/utils/configForm/configMapping';
import { LayoutView } from '@/components/LayoutView';
import type { BuildPicture } from '@/utils/layoutBuildPicture';
import { ClockBuildPicture } from './ClockBuildPicture';
import { inOverlayAbove } from '@/utils/escapeOrder';
import type { Hover } from './TimingChart';

const MONO = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

/** The build shows the enabled inserters and drills at the playhead and outlines the entities under inspection. */
export const LayoutDock = memo(function LayoutDock({ config, build_picture, install, on, hover, onHover, pinned, onPin, title, fold_legend: small_dock = false, onPlayerSlot }: {
    config: Config;
    /** Where the build is edited on its layout, its picture as the clock was made for it */
    build_picture: BuildPicture | null;
    install: ClockInstallFacts | null;
    /** Entity ids: "inserter:5", "drill:2" */
    on: string[];
    hover: Hover | null;
    onHover(hover: Hover | null): void;
    /** The entity clicked on the build: its rows stay marked */
    pinned: EntitySelection | null;
    onPin(entity: EntitySelection | null): void;
    title: string;
    /** Narrow screens: the legend folds behind a button, so the picture gets the height and its numbers stay readable */
    fold_legend?: boolean;
    /** The place for the playback controls in fullscreen, null in the page */
    onPlayerSlot(slot: HTMLDivElement | null): void;
}) {
    const [zoom_slot, setZoomSlot] = useState<HTMLDivElement | null>(null);
    const [legend_open, setLegendOpen] = useState(false);
    // fullscreen only restyles the dock in place, so the view keeps its zoom and nothing is mounted again
    const [full, setFull] = useState(false);
    const dock = useRef<HTMLDivElement>(null);
    const toggle = useRef<HTMLButtonElement>(null);
    const phone = useMediaQuery(useTheme().breakpoints.down('md'), { noSsr: true });
    const fold_legend = small_dock && (!full || phone);
    useEffect(() => {
        const button = toggle.current;
        if (!full) return;
        const onKey = (event: KeyboardEvent) => {
            // an open menu of the playback controls closes first
            if (event.key !== 'Escape' || (event.target instanceof Element && inOverlayAbove(event.target, dock.current))) return;
            event.stopPropagation();
            setFull(false);
        };
        const { overflow } = document.documentElement.style;
        document.documentElement.style.overflow = 'hidden';
        window.addEventListener('keydown', onKey, true);
        return () => {
            document.documentElement.style.overflow = overflow;
            window.removeEventListener('keydown', onKey, true);
            // the page stays where it was scrolled to, unless a turned phone lost the place
            button?.focus({ preventScroll: true });
            button?.scrollIntoView({ block: 'nearest' });
        };
    }, [full]);
    const legend_hidden = fold_legend && !legend_open;
    const form = useMemo(() => configToFormData(config), [config]);
    const frame = useRef<HTMLDivElement>(null);
    const [height, setHeight] = useState(0);
    useEffect(() => {
        const element = frame.current;
        if (!element) return;
        const observer = new ResizeObserver(([entry]) => setHeight(entry.contentRect.height));
        observer.observe(element);
        return () => observer.disconnect();
    }, []);
    // it stays the same while the pointer and the tick move: a picture that gets another one starts its pointing again.
    // A hovered inserter names only its own row; the chart treats ends as a pointed route
    const onPoint = useCallback((entity: EntitySelection | null) => onHover(entity
        ? { rows: inserterRowsOf(config.inserters, entity), ends: entity.kind === 'inserter' ? [] : [`${entity.kind}:${entity.id}`], from: 'build' }
        : null), [onHover, config.inserters]);
    const playback = useMemo(() => ({
        on: new Set(on),
        outlined: new Set(hover && hover.from === 'chart' ? [...hover.rows, ...hover.ends] : []),
        onPoint,
    }), [on, hover, onPoint]);

    const content = useRef<HTMLDivElement>(null);
    const measured = height > 0;
    const [extra, setExtra] = useState(64);
    const picture = Math.max(160, Math.floor(height - extra));
    const shown_picture = useRef(picture);
    useEffect(() => { shown_picture.current = picture; }, [picture]);
    useEffect(() => {
        const element = content.current;
        if (!element) return;
        const observer = new ResizeObserver(() => {
            const shown = element.querySelector('[aria-label="The layout of the build"]');
            const drawn = shown ? shown.getBoundingClientRect().height : shown_picture.current;
            const next = Math.ceil(element.getBoundingClientRect().height - drawn) + 2;
            setExtra(previous => Math.abs(previous - next) > 1 ? next : previous);
        });
        observer.observe(element);
        return () => observer.disconnect();
    }, [measured, legend_hidden]);

    // a menu of the playback controls opens outside the dock and holds the focus itself
    return <FocusTrap open={full} disableRestoreFocus isEnabled={() => document.querySelector('.MuiPopover-root') === null}><Box ref={dock} {...(full && { tabIndex: -1, role: 'dialog', 'aria-modal': true, 'aria-label': title })} data-build-dock=""
        sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%', bgcolor: 'var(--studio-rail)', border: '1px solid var(--studio-edge)', borderRadius: '6px', overflow: 'hidden', outline: 'none',
            ...(full && { position: 'fixed', inset: 0, zIndex: 'modal', height: 'auto', border: 0, borderRadius: 0 }) }}>
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap', px: 1.25, py: 0.6, bgcolor: 'var(--studio-bar)', borderBottom: '1px solid var(--studio-edge)' }}>
            <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, minWidth: 0 }}>
                <Typography variant="subtitle2" sx={{ fontWeight: 700, color: 'var(--studio-title)', whiteSpace: 'nowrap' }}>{title}</Typography>
                <Box component="span" sx={{
                    px: 0.65, py: 0.05, borderRadius: '3px', fontFamily: MONO, fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap',
                    bgcolor: on.length ? 'color-mix(in srgb, var(--studio-active) 16%, transparent)' : 'var(--studio-badge)',
                    color: on.length ? 'var(--studio-active)' : 'var(--studio-muted)',
                    border: `1px solid ${on.length ? 'color-mix(in srgb, var(--studio-active) 45%, transparent)' : 'var(--studio-edge)'}`,
                }}>{on.length} on</Box>
            </Box>
            {full && <div ref={onPlayerSlot} />}
            <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap' }}>
                <Box sx={{ display: fold_legend && !legend_open ? 'none' : 'inline-flex', alignItems: 'center', gap: 0.45 }}>
                    <Box sx={{ width: 13, height: 9, background: `radial-gradient(circle at 2px 2px, ${DRAWING.dot} 2px, var(--studio-badge-on) 2.5px)`, border: '1px solid var(--studio-shadow)', borderRadius: '3px' }} />
                    <Typography variant="caption" sx={{ color: 'var(--studio-secondary)', fontSize: 11 }}>on now</Typography>
                </Box>
                <Box sx={{ display: fold_legend && !legend_open ? 'none' : 'inline-flex', alignItems: 'center', gap: 0.45 }}>
                    <Box sx={{ width: 13, height: 9, border: `2px solid ${DRAWING.outline}`, bgcolor: DRAWING.clockKey, borderRadius: '2px' }} />
                    <Typography variant="caption" sx={{ color: 'var(--studio-secondary)', fontSize: 11 }}>hovered</Typography>
                </Box>
                <div ref={setZoomSlot} />
                <IconButton ref={toggle} size="small" aria-label={full ? 'Exit fullscreen' : 'Fullscreen'} title={full ? 'Exit fullscreen (Esc)' : 'Fullscreen'} onClick={() => setFull(!full)} data-dock-fullscreen=""
                    sx={{ p: 0.25, border: '1px solid', borderColor: 'divider', borderRadius: 1, '& svg': { fontSize: 17 } }}>
                    {full ? <FullscreenExit /> : <Fullscreen />}
                </IconButton>
                {fold_legend && (
                    <Button size="small" variant="outlined" color="inherit" onClick={() => setLegendOpen(!legend_open)} aria-expanded={legend_open} data-dock-legend-toggle=""
                        sx={{ py: 0, px: 0.75, minWidth: 0, fontSize: 11, borderColor: 'var(--studio-control)', color: 'var(--studio-detail)' }}>
                        {legend_open ? 'Hide legend' : 'Legend'}
                    </Button>
                )}
            </Box>
        </Box>
        <Box ref={frame} sx={{ flex: 1, minHeight: 0, p: fold_legend ? 0.25 : 0.75, overflowY: 'auto', '& [data-layout-legend]': { mt: 0.65, display: legend_hidden ? 'none' : undefined } }}>
            {height > 0 && <Box ref={content}>{build_picture !== null ? <ClockBuildPicture picture={build_picture} form={form} install={install} height={picture} zoom_slot={zoom_slot}
                selection={pinned} onSelectionChange={onPin} playback={playback} /> : <LayoutView machines={form.machines} inserters={form.inserters} belts={form.belts} chests={form.chests} drills={form.drills?.configs ?? []} orbits={null}
                selection={pinned} onSelectionChange={entity => onPin(entity)} install={install} height={picture} zoom_slot={zoom_slot} playback={playback} />}</Box>}
        </Box>
    </Box></FocusTrap>;
});
