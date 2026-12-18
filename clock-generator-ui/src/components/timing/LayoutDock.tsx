import { Box, Button, Typography } from '@mui/material';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { Config } from 'clock-generator/browser';
import type { ClockInstallFacts } from '../../worker/installFacts';
import { configToFormData } from '../../utils/configForm/configMapping';
import { LayoutView } from '../LayoutView';
import type { EntityClickType } from '../ConfigFlowDiagram';
import type { Hover } from './TimingChart';

const MONO = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

/** The build shows the enabled inserters at the playhead and outlines the entities under inspection. */
export const LayoutDock = memo(function LayoutDock({ config, install, on, hover, onHover, pinned, onPin, title, fold_legend = false }: {
    config: Config;
    install: ClockInstallFacts | null;
    on: number[];
    hover: Hover | null;
    onHover(hover: Hover | null): void;
    /** The entity clicked on the build: its rows stay marked */
    pinned: { kind: EntityClickType; id: number } | null;
    onPin(entity: { kind: EntityClickType; id: number } | null): void;
    title: string;
    /** Narrow screens: the legend folds behind a button, so the picture gets the height and its numbers stay readable */
    fold_legend?: boolean;
}) {
    const [zoom_slot, setZoomSlot] = useState<HTMLDivElement | null>(null);
    const [legend_open, setLegendOpen] = useState(false);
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
    const rowsOfEntity = (entity: { kind: EntityClickType; id: number }): Hover => entity.kind === 'inserter'
        ? { rows: [`inserter:${entity.id}`], ends: [], from: 'build' }
        : {
            rows: (config.inserters ?? []).flatMap((inserter, index) => [inserter.source, inserter.sink].some(end => end.type === entity.kind && end.id === entity.id) ? [`inserter:${inserter.id ?? index + 1}`] : []),
            ends: [`${entity.kind}:${entity.id}`], from: 'build',
        };
    const playback = useMemo(() => ({
        on: new Set(on),
        outlined: new Set(hover && hover.from === 'chart' ? [...hover.rows, ...hover.ends] : []),
        onPoint: (entity: { kind: EntityClickType; id: number } | null) => onHover(entity ? rowsOfEntity(entity) : null),
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }), [on, hover, onHover, config]);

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
            const svg = element.querySelector('svg[aria-label="The layout of the build"]');
            const drawn = svg ? svg.getBoundingClientRect().height : shown_picture.current;
            const next = Math.ceil(element.getBoundingClientRect().height - drawn) + 2;
            setExtra(previous => Math.abs(previous - next) > 1 ? next : previous);
        });
        observer.observe(element);
        return () => observer.disconnect();
    }, [measured, legend_hidden]);

    return <Box sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%', bgcolor: 'var(--studio-rail)', border: '1px solid var(--studio-edge)', borderRadius: '6px', overflow: 'hidden' }} data-build-dock="">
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
            <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap' }}>
                <Box sx={{ display: fold_legend && !legend_open ? 'none' : 'inline-flex', alignItems: 'center', gap: 0.45 }}>
                    <Box sx={{ width: 13, height: 9, background: 'radial-gradient(circle at 2px 2px, #111 2px, var(--studio-badge-on) 2.5px)', border: '1px solid var(--studio-shadow)', borderRadius: '3px' }} />
                    <Typography variant="caption" sx={{ color: 'var(--studio-secondary)', fontSize: 11 }}>on now</Typography>
                </Box>
                <Box sx={{ display: fold_legend && !legend_open ? 'none' : 'inline-flex', alignItems: 'center', gap: 0.45 }}>
                    <Box sx={{ width: 13, height: 9, border: '2px solid #ffa600', bgcolor: '#191919', borderRadius: '2px' }} />
                    <Typography variant="caption" sx={{ color: 'var(--studio-secondary)', fontSize: 11 }}>hovered</Typography>
                </Box>
                <div ref={setZoomSlot} />
                {fold_legend && (
                    <Button size="small" variant="outlined" color="inherit" onClick={() => setLegendOpen(!legend_open)} aria-expanded={legend_open} data-dock-legend-toggle=""
                        sx={{ py: 0, px: 0.75, minWidth: 0, fontSize: 11, borderColor: 'var(--studio-control)', color: 'var(--studio-detail)' }}>
                        {legend_open ? 'Hide legend' : 'Legend'}
                    </Button>
                )}
            </Box>
        </Box>
        <Box ref={frame} sx={{ flex: 1, minHeight: 0, p: fold_legend ? 0.25 : 0.75, overflowY: 'auto', '& [data-layout-legend]': { mt: 0.65, display: legend_hidden ? 'none' : undefined } }}>
            {height > 0 && <Box ref={content}><LayoutView machines={form.machines} inserters={form.inserters} belts={form.belts} chests={form.chests} drills={form.drills?.configs ?? []} orbits={null}
                selection={pinned} onSelectionChange={entity => onPin(entity)} install={install} height={picture} zoom_slot={zoom_slot} playback={playback} /></Box>}
        </Box>
    </Box>;
});
