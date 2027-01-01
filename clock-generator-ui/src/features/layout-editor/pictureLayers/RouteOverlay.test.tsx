// @vitest-environment happy-dom
import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { itemRef } from 'clock-generator/light';
import { DEFAULT_LOOK } from '@/utils/layoutLook';
import { routeSceneOf, type RoutePiece } from '@/utils/layoutRouteScene';
import { EditorContext, type Editor } from '../editorPart';
import type { EntityOf } from '../model/entities';
import { RouteOverlay } from './RouteOverlay';

const piece: RoutePiece = {
    entity_number: 1,
    line: 1,
    kind: 'belt',
    x: 0.5,
    y: 0.5,
    width: 1,
    height: 1,
    direction: 4,
    lanes: [{ items: [itemRef('iron-plate')] }, { items: [] }],
};

const belt: EntityOf<'belt'> = {
    key: 'entity:1',
    entity_number: 1,
    kind: 'belt',
    id: 1,
    label: 'Belt 1',
    prototype: 'transport-belt',
    placed: { entity_number: 1, name: 'transport-belt', position: { x: 0.5, y: 0.5 }, direction: 4 },
    stated: {},
    row: { id: 1, lanes: [{ ingredient: itemRef('iron-plate'), stack_size: 1 }, { ingredient: null, stack_size: 1 }] } as unknown as EntityOf<'belt'>['row'],
};

function makeEditor(selected: EntityOf<'belt'> | null, layers_on: ReadonlySet<string>): Editor {
    const base_scene = routeSceneOf({ pieces: [piece], lines: [{ first: 1, place: 1 }] });
    const by_key = new Map(base_scene.by_key);
    by_key.set(belt.key, base_scene.by_key.get('piece:1')!);
    const scene = { ...base_scene, by_key };
    return {
        scene,
        entities: [belt],
        entityOf: (n: number) => n === 1 ? belt : null,
        facts: { drop_lanes: [] },
        followed_lane: null,
        look: DEFAULT_LOOK,
        layers_on,
        pointed: new Set(),
        selected,
        tool: null,
        picture_size: { width: 400, height: 300 },
        shown_camera: { x: 100, y: 100, zoom: 1 },
        picture: () => null,
    } as unknown as Editor;
}

describe('RouteOverlay moving arrows', () => {
    let raf: ReturnType<typeof vi.fn>;
    let caf: ReturnType<typeof vi.fn>;
    let reduced = false;
    let listeners: ((event: MediaQueryListEvent) => void)[] = [];

    beforeEach(() => {
        reduced = false;
        listeners = [];
        raf = vi.fn(() => 1);
        caf = vi.fn();
        vi.stubGlobal('requestAnimationFrame', raf);
        vi.stubGlobal('cancelAnimationFrame', caf);
        vi.stubGlobal('matchMedia', vi.fn(() => ({
            get matches() { return reduced; },
            media: '(prefers-reduced-motion: reduce)',
            addEventListener: (_: string, fn: (event: MediaQueryListEvent) => void) => listeners.push(fn),
            removeEventListener: (_: string, fn: (event: MediaQueryListEvent) => void) => { listeners = listeners.filter(item => item !== fn); },
        })));
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('schedules no animation frames when nothing is highlighted or motion is turned off', () => {
        const { container, rerender } = render(
            <EditorContext.Provider value={makeEditor(null, new Set(['moving-arrows']))}>
                <RouteOverlay />
            </EditorContext.Provider>,
        );
        expect(raf).not.toHaveBeenCalled();
        expect(container.querySelector('[data-route-arrows]')).toBeNull();

        rerender(
            <EditorContext.Provider value={makeEditor(belt, new Set())}>
                <RouteOverlay />
            </EditorContext.Provider>,
        );
        expect(raf).not.toHaveBeenCalled();
        expect(container.querySelector('[data-route-arrows]')).toBeNull();
    });

    it('stops animating when reduced motion is requested', () => {
        const { container } = render(
            <EditorContext.Provider value={makeEditor(belt, new Set(['moving-arrows']))}>
                <RouteOverlay />
            </EditorContext.Provider>,
        );
        expect(raf).toHaveBeenCalledTimes(1);
        expect(container.querySelector('[data-route-arrows]')).not.toBeNull();

        act(() => {
            reduced = true;
            for (const listener of listeners) listener({ matches: true } as MediaQueryListEvent);
        });
        expect(caf).toHaveBeenCalled();
        expect(container.querySelector('[data-route-arrows]')).toBeNull();

        act(() => {
            reduced = false;
            for (const listener of listeners) listener({ matches: false } as MediaQueryListEvent);
        });
        expect(raf).toHaveBeenCalledTimes(2);
        expect(container.querySelector('[data-route-arrows]')).not.toBeNull();
    });

    it('takes the arrows away while the view moves, and brings them back once it stands still', () => {
        const drawn: string[] = [];
        const context = new Proxy({}, { get: (_, name) => () => { drawn.push(String(name)); }, set: () => true });
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
        const shownWith = (x: number) => <EditorContext.Provider value={{ ...makeEditor(belt, new Set(['moving-arrows'])), shown_camera: { x, y: 100, zoom: 1 } }}><RouteOverlay /></EditorContext.Provider>;
        const { rerender } = render(shownWith(100));
        /** Whether the next frame draws arrows */
        const arrowsAt = (now: number) => {
            drawn.length = 0;
            raf.mock.lastCall![0](now);
            return drawn.includes('stroke');
        };
        expect(arrowsAt(1000)).toBe(true);
        rerender(shownWith(110));
        expect(arrowsAt(1016)).toBe(false);
        expect(arrowsAt(1100)).toBe(false);
        rerender(shownWith(120));
        expect(arrowsAt(1150)).toBe(false);
        expect(arrowsAt(1300)).toBe(false);
        expect(arrowsAt(1350)).toBe(true);
    });
});
