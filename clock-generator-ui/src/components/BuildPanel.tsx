import AccountTree from '@mui/icons-material/AccountTree';
import GridView from '@mui/icons-material/GridView';
import List from '@mui/icons-material/List';
import { Box, Paper, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { VISUALLY_HIDDEN } from '../utils/visuallyHidden';

export type BuildView = 'list' | 'diagram' | 'layout';

export type BuildSection = 'machines' | 'belts-chests' | 'inserters' | 'advanced' | 'all';

interface BuildPanelProps {
    docked: boolean;
    section: BuildSection;
    onSectionChange: (section: BuildSection) => void;
    counts: { machines: number; drills: number; storage: number; inserters: number };
    view: BuildView;
    onViewChange: (view: BuildView) => void;
    children: ReactNode;
}

/** Filter the mounted rows so switching sections keeps drafts, selections and open settings. */
export function BuildPanel({ view, onViewChange, docked, section, onSectionChange, counts, children }: BuildPanelProps) {
    const heading_id = useId();
    const panel_ref = useRef<HTMLElement>(null);
    const header_ref = useRef<HTMLElement>(null);
    useLayoutEffect(() => {
        const panel = panel_ref.current;
        const header = header_ref.current;
        if (!panel || !header) return;
        const measure = () => {
            const height = header.getBoundingClientRect().height;
            panel.style.setProperty('--build-panel-header-height', `${height || 40}px`);
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(header, { box: 'border-box' });
        return () => observer.disconnect();
    }, []);

    const sections: [BuildSection, string][] = [
        ['machines', counts.drills ? `Machines (${counts.machines}) · Drills (${counts.drills})` : `Machines (${counts.machines})`],
        ['belts-chests', `Belts & Chests (${counts.storage})`],
        ['inserters', `Inserters (${counts.inserters})`],
        ['advanced', 'Advanced'],
        ['all', 'All'],
    ];
    return (
        <Paper ref={panel_ref} component="section" variant="outlined" aria-labelledby={heading_id} data-build-anchor="build" sx={{ minWidth: 0, scrollMarginTop: 'var(--app-header-height)' }}>
            <Typography component="h2" id={heading_id} sx={VISUALLY_HIDDEN}>Build</Typography>
            <Box component="header" ref={header_ref} sx={{
                display: 'flex', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'space-between', gap: 0.5,
                p: 0.5, bgcolor: 'var(--studio-head)', borderBottom: '1px solid var(--studio-frame)',
                position: 'sticky', top: 'var(--app-header-height)', zIndex: 3,
            }}>
                <Box component="nav" data-view-tabs="" aria-label="Build sections" sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.25 }}>
                    {sections.map(([key, label]) => (
                        <ToggleButton key={key} value={key} selected={view === 'list' && section === key}
                            aria-label={key === 'advanced' ? 'Show Advanced settings' : undefined}
                            onClick={event => {
                                onSectionChange(key);
                                const panel = event.currentTarget.closest('section');
                                const bar = event.currentTarget.closest('header');
                                if (panel && bar && panel.getBoundingClientRect().top < bar.getBoundingClientRect().top - 1) {
                                    panel.scrollIntoView({ block: 'start' });
                                }
                            }}
                            sx={{ minHeight: 30, py: 0, px: 1.25, fontSize: 13.5 }}
                        >
                            {label}
                        </ToggleButton>
                    ))}
                </Box>
                <ToggleButtonGroup data-view-tabs=""
                    sx={{ '& .MuiToggleButton-root': { py: 0.25, px: 1, fontSize: 12.5, minHeight: 28 } }}
                    value={view}
                    exclusive
                    onChange={(_, value: BuildView | null) => { if (value) onViewChange(value); }}
                    size="small"
                    aria-label="How the build is shown"
                >
                    <ToggleButton value="list" aria-label="List view">
                        <List fontSize="small" sx={{ mr: 0.5 }} />
                        List
                    </ToggleButton>
                    <ToggleButton value="diagram" aria-label="Diagram view">
                        <AccountTree fontSize="small" sx={{ mr: 0.5 }} />
                        Diagram
                    </ToggleButton>
                    {!docked && <ToggleButton value="layout" aria-label="Layout view">
                        <GridView fontSize="small" sx={{ mr: 0.5 }} />
                        Layout
                    </ToggleButton>}
                </ToggleButtonGroup>
            </Box>
            <Box sx={{ px: 1, py: 0.5 }}>{children}</Box>
        </Paper>
    );
}
