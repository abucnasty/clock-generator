import { Box, type SxProps, type Theme } from '@mui/material';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { edgeMask, scrollEdges, type ScrollEdges } from '../utils/scrollEdges';

/** The narrowest a chart gets before it scrolls: a 200px label column and a 360px plot */
export const CHART_MIN_WIDTH = 560;
/** Room at the right of a chart for the half of its last time label that sticks out past the plot */
const TICK_ROOM = 20;

interface ScrollXProps {
    /** The box's accessible name: it is a region, so a screen reader can find it and say what scrolls */
    label: string;
    /** The width below which the content scrolls sideways instead of shrinking */
    min_width?: number | string;
    /** A chart with a time axis: leaves room after the plot for the last label, so that the label alone does not make the box scroll */
    tick_room?: boolean;
    sx?: SxProps<Theme>;
    children: ReactNode;
}

/**
 * Holds what can be wider than the window. It scrolls sideways inside itself and never moves the page, a keyboard can
 * reach it (Tab, then the arrows), and the edge that has more content fades, so that it shows that it scrolls.
 */
export function ScrollX({ label, min_width, tick_room = false, sx, children }: ScrollXProps) {
    const box_ref = useRef<HTMLDivElement>(null);
    const inner_ref = useRef<HTMLDivElement>(null);
    const [edges, setEdges] = useState<ScrollEdges>({ start: false, end: false });

    const measure = useCallback(() => {
        const box = box_ref.current;
        if (!box) {
            return;
        }
        const next = scrollEdges(box.scrollLeft, box.clientWidth, box.scrollWidth);
        setEdges(previous => (previous.start === next.start && previous.end === next.end ? previous : next));
    }, []);

    useEffect(() => {
        measure();
        const box = box_ref.current;
        const inner = inner_ref.current;
        if (!box || !inner || typeof ResizeObserver === 'undefined') {
            return;
        }
        // the content grows when rows come in, the box when the window does
        const observer = new ResizeObserver(measure);
        observer.observe(box);
        observer.observe(inner);
        // a table is as wide as its columns need, which can differ from the box that holds it
        if (inner.firstElementChild) {
            observer.observe(inner.firstElementChild);
        }
        return () => observer.disconnect();
    }, [measure]);

    const mask = edgeMask(edges);
    // a region with a tab stop only while it scrolls: one that fits is a plain box, not a landmark to find and name
    const scrolls = edges.start || edges.end;
    return (
        <Box
            ref={box_ref}
            role={scrolls ? 'region' : undefined}
            aria-label={scrolls ? label : undefined}
            tabIndex={scrolls ? 0 : undefined}
            onScroll={measure}
            sx={[
                {
                    overflowX: 'auto',
                    maxWidth: '100%',
                    maskImage: mask,
                    WebkitMaskImage: mask,
                    // inside the box, so that the mask does not cut the ring
                    '&:focus-visible': { outlineOffset: -2 },
                    // a thin bar that is always drawn, so that the box shows it scrolls where the system hides scrollbars
                    scrollbarWidth: 'thin',
                    scrollbarColor: 'var(--studio-thumb) transparent',
                    '&::-webkit-scrollbar': { height: 8 },
                    '&::-webkit-scrollbar-thumb': { bgcolor: 'var(--studio-thumb)', borderRadius: '4px' },
                    '&::-webkit-scrollbar-thumb:hover': { bgcolor: 'var(--studio-detail)' },
                },
                ...(Array.isArray(sx) ? sx : [sx]),
            ]}
        >
            <Box ref={inner_ref} sx={{ minWidth: tick_room && typeof min_width === 'number' ? min_width + TICK_ROOM : min_width, pr: tick_room ? `${TICK_ROOM}px` : undefined }}>
                {children}
            </Box>
        </Box>
    );
}
