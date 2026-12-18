// @vitest-environment happy-dom
import { fireEvent, within } from '@testing-library/react';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { build, machine, show } from '../test/fixtures';
import { largeRouteScene, piece, recordingContext } from '../test/routeScenes';
import type { ConfigFormData } from '../utils/configForm/formData';
import { LAYOUT_TILE_PX } from '../utils/layoutBounds';
import { LayoutView, type LayoutRouteMode } from './LayoutView';

beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => recordingContext() as never);
});
afterEach(() => vi.restoreAllMocks());

/**
 * Belt 1 runs east along row 0 through a pair of underground mouths, under machine 1; a splitter (belt 2) stands after it,
 * then belt 3, one tile; belt 4 runs south into an unpaired output entrance
 */
const ROUTE: Pick<LayoutRouteMode, 'route_pieces' | 'lines' | 'unpaired_output_entrances'> = {
    route_pieces: [
        piece(1, 0.5, 0.5, 4, 1), piece(2, 1.5, 0.5, 4, 1, { kind: 'underground', end: 'input', partner: 3 }),
        piece(3, 6.5, 0.5, 4, 1, { kind: 'underground', end: 'output', partner: 2 }), piece(4, 7.5, 0.5, 4, 1),
        piece(5, 9, 1, 4, 5, { kind: 'splitter', name: 'splitter', width: 1, height: 2, shape: undefined }),
        piece(6, 10.5, 0.5, 4, 6),
        piece(8, 10.5, 3.5, 8, 8), piece(9, 10.5, 4.5, 8, 8, { kind: 'underground', end: 'input' }),
    ],
    lines: [{ first: 1, place: 1 }, { first: 5, place: 2 }, { first: 6, place: 3 }, { first: 8, place: 4 }],
    unpaired_output_entrances: [9],
};
const FORM = build({ machines: [machine(1, { prototype: 'assembling-machine-2', position: { x: 4, y: 0.5 } })] });

const draw = (route: Partial<LayoutRouteMode> = {}, form: ConfigFormData = FORM) => {
    const onActivate = vi.fn();
    const onViewChange = vi.fn();
    const view = show(
        <LayoutView machines={form.machines} inserters={form.inserters} belts={form.belts} chests={form.chests} drills={form.drills?.configs ?? []}
            orbits={null} selection={null} onSelectionChange={() => {}} height={600}
            route={{ ...ROUTE, subjects: 'questions', onActivate, onViewChange, ...route }} />,
    );
    const diagram = view.container.querySelector<HTMLElement>('[role="application"]')!;
    const focused = () => view.container.querySelector('[data-route-focus]')?.textContent ?? '';
    return { ...view, onActivate, onViewChange, diagram, focused };
};

describe('the import route mode of the Layout view', () => {
    it('is one tab stop: a canvas under a thin overlay, with no focusable entity of its own', () => {
        const { container, diagram } = draw();
        expect(diagram.getAttribute('tabindex')).toBe('0');
        expect(diagram.getAttribute('aria-roledescription')).toBe('interactive layout');
        expect(diagram.querySelector('canvas')).not.toBeNull();
        expect(container.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
        expect(diagram.querySelectorAll('[role="button"]')).toHaveLength(0);
        // the description the diagram is read with is live
        const description = container.querySelector(`#${CSS.escape(diagram.getAttribute('aria-describedby')!)}`)!;
        expect(description.getAttribute('aria-live')).toBe('polite');
    });

    it('moves the focus with the arrow keys to the closest subject that way, and activates it with Enter or Space', () => {
        const { diagram, focused, onActivate } = draw();
        act(() => diagram.focus());
        fireEvent.keyDown(diagram, { key: 'ArrowRight' });
        expect(focused()).toMatch(/^Belt 1\b/);
        fireEvent.keyDown(diagram, { key: 'ArrowRight' });
        expect(focused()).toMatch(/^Machine 1\b/);
        fireEvent.keyDown(diagram, { key: 'ArrowRight' });
        expect(focused()).toMatch(/^Belt 2\b/);
        fireEvent.keyDown(diagram, { key: 'Enter' });
        expect(onActivate).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'belt', key: 'belt:5', first: 5 }), null);
        fireEvent.keyDown(diagram, { key: 'ArrowDown' });
        expect(focused()).toMatch(/^Belt 4\b/);
        fireEvent.keyDown(diagram, { key: 'ArrowDown' });
        expect(focused()).toMatch(/^Output end 9\b/);
        fireEvent.keyDown(diagram, { key: ' ' });
        expect(onActivate).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'entrance', key: 'entrance:9' }), null);
        expect(diagram.querySelector('[data-route-ring]')).not.toBeNull();
    });

    it('zooms in with + or =, out with -, and fits with Home or 0', () => {
        const { diagram, onViewChange } = draw();
        fireEvent.keyDown(diagram, { key: '+' });
        const zoomed = onViewChange.mock.lastCall![0];
        fireEvent.keyDown(diagram, { key: '=' });
        expect(onViewChange.mock.lastCall![0].zoom).toBeGreaterThan(zoomed.zoom);
        fireEvent.keyDown(diagram, { key: '-' });
        expect(onViewChange.mock.lastCall![0].zoom).toBeCloseTo(zoomed.zoom);
        fireEvent.keyDown(diagram, { key: 'Home' });
        expect(onViewChange.mock.lastCall![0]).toBeNull();
        fireEvent.keyDown(diagram, { key: '+' });
        fireEvent.keyDown(diagram, { key: '0' });
        expect(onViewChange.mock.lastCall![0]).toBeNull();
    });

    it('handles no key that comes from inside another control', () => {
        const { diagram, onViewChange } = draw();
        const input = document.createElement('input');
        diagram.appendChild(input);
        fireEvent.keyDown(input, { key: '+' });
        expect(onViewChange).not.toHaveBeenCalled();
    });

    it('frames the first question\'s stretch at 36 to 52 pixels a tile', () => {
        const { rerender, onViewChange } = draw();
        expect(onViewChange).not.toHaveBeenCalled();
        rerender(
            <LayoutView machines={FORM.machines} inserters={FORM.inserters} belts={FORM.belts} chests={FORM.chests} drills={[]}
                orbits={null} selection={null} onSelectionChange={() => {}} height={600}
                route={{ ...ROUTE, subjects: 'questions', onActivate: vi.fn(), onViewChange, active: { first: 1 } }} />,
        );
        const framed = onViewChange.mock.lastCall![0];
        expect(framed.zoom * LAYOUT_TILE_PX).toBeGreaterThanOrEqual(36);
        expect(framed.zoom * LAYOUT_TILE_PX).toBeLessThanOrEqual(52);
    });

    it('marks the active stretch with a dotted link between its known underground pair, and the unpaired entrance with a tag', () => {
        const { container } = draw({ active: { first: 1, lane: 2 }, view: { x: 0, y: 0, zoom: 1 } });
        const link = container.querySelector('[data-route-link]')!;
        expect(link.getAttribute('stroke-dasharray')).toBeTruthy();
        expect(container.querySelectorAll('[data-route-stretch] rect')).toHaveLength(4);
        expect(container.querySelector('[data-route-lane="2"]')).not.toBeNull();
        expect(container.querySelector('[data-route-tag="belt:1"]')?.textContent).toContain('Belt 1');
        expect(container.querySelector('[data-route-tag="entrance:9"]')).not.toBeNull();
        const other = draw({ active: { first: 8 }, view: { x: 0, y: 0, zoom: 1 } });
        expect(other.container.querySelector('[data-route-link]')).toBeNull();
    });

    it('outlines what the pointer is over and changes no selection, and a click picks the belt, or its lane where the lane is large enough', () => {
        const near = draw({ view: { x: 0, y: 0, zoom: 2 } });
        const scale = 2 * LAYOUT_TILE_PX;
        const surface = near.diagram.querySelector('[data-route-surface]')!;
        fireEvent.pointerMove(surface, { clientX: 0.5 * scale, clientY: 0.25 * scale, pointerId: 1 });
        expect(near.container.querySelector('[data-route-hover]')).not.toBeNull();
        expect(near.onActivate).not.toHaveBeenCalled();
        fireEvent.pointerDown(surface, { clientX: 0.5 * scale, clientY: 0.25 * scale, pointerId: 1 });
        fireEvent.pointerUp(surface, { clientX: 0.5 * scale, clientY: 0.25 * scale, pointerId: 1 });
        expect(near.onActivate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ key: 'belt:1' }), { x: 0.5, y: 0.25, lane: 1 });
        const far = draw({ view: { x: 0, y: 0, zoom: 1 } });
        const far_surface = far.diagram.querySelector('[data-route-surface]')!;
        fireEvent.pointerDown(far_surface, { clientX: 0.5 * LAYOUT_TILE_PX, clientY: 0.75 * LAYOUT_TILE_PX, pointerId: 1 });
        fireEvent.pointerUp(far_surface, { clientX: 0.5 * LAYOUT_TILE_PX, clientY: 0.75 * LAYOUT_TILE_PX, pointerId: 1 });
        expect(far.onActivate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ key: 'belt:1' }), { x: 0.5, y: 0.75, lane: null });
    });

    it('pans on a drag and picks nothing', () => {
        const { diagram, onActivate, onViewChange } = draw({ view: { x: 0, y: 0, zoom: 1 } });
        const surface = diagram.querySelector('[data-route-surface]')!;
        fireEvent.pointerDown(surface, { clientX: 10, clientY: 10, pointerId: 1 });
        fireEvent.pointerMove(surface, { clientX: 60, clientY: 30, pointerId: 1 });
        fireEvent.pointerUp(surface, { clientX: 60, clientY: 30, pointerId: 1 });
        expect(onViewChange).toHaveBeenLastCalledWith({ x: 50, y: 20, zoom: 1 });
        expect(onActivate).not.toHaveBeenCalled();
    });

    it('says the build has no positions where nothing of it is placed', () => {
        const { container } = draw({ route_pieces: [piece(1, Number.NaN, 0, 4, 1)], lines: [{ first: 1, place: 1 }], unpaired_output_entrances: [] }, build());
        expect(container.querySelector('[data-layout-empty]')).not.toBeNull();
        expect(container.querySelector('[role="application"]')).toBeNull();
    });

    it('shows the locator with the viewport only while the view is cropped', () => {
        expect(draw().container.querySelector('[data-route-locator]')).toBeNull();
        expect(draw({ view: { x: 0, y: 0, zoom: 3 } }).container.querySelector('[data-route-locator]')).not.toBeNull();
    });

    it('mounts a bounded number of elements for a 12,000-entity paste of 640 belts', () => {
        const big = largeRouteScene();
        const { container, diagram } = draw({ route_pieces: big.pieces, lines: big.lines, unpaired_output_entrances: [], active: { first: big.lines[3].first } }, build());
        expect(container.querySelectorAll('*').length).toBeLessThan(250);
        expect(container.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
        expect(within(diagram).queryAllByRole('button')).toHaveLength(0);
    });
});
