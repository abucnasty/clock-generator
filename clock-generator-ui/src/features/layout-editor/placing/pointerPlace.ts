import { LAYOUT_TILE_PX } from '@/utils/layoutBounds';
import type { PictureHandle, ToolPointer } from '@/utils/layoutTools';

interface Point { x: number; y: number }

/** The pictures that are watched, each with the last place of the pointer in the window; null while it is outside the window */
const watched = new WeakMap<PictureHandle, { element: HTMLElement; place: Point | null }>();

/**
 * The tile that the pointer is on, null while it is not on the picture or something lies over the picture there. Only the
 * place in the window is kept: the picture can move, zoom, scroll or be covered under a pointer that stands still, so ask at
 * each use and keep no tile. Undefined for a picture that is not watched.
 */
export function pointerOn(picture: PictureHandle): Point | null | undefined {
    const watch = watched.get(picture);
    if (watch === undefined) return undefined;
    const { element, place } = watch;
    const surface = place === null ? null : document.elementFromPoint(place.x, place.y)?.closest('[data-route-surface]') ?? null;
    if (place === null || surface === null || !element.contains(surface)) return null;
    const { left, top } = surface.getBoundingClientRect(), { x, y, zoom } = picture.camera(), scale = zoom * LAYOUT_TILE_PX;
    return { x: (place.x - left - x) / scale, y: (place.y - top - y) / scale };
}

/** The tile that an event of a tool is on now. The tile cursor of the keys stays on its tile, whatever the picture does. */
export function placeOf(picture: PictureHandle, { by, x, y }: Pick<ToolPointer, 'by' | 'x' | 'y'>): Point | null {
    const place = by === 'pointer' ? pointerOn(picture) : undefined;
    return place === undefined ? { x, y } : place;
}

/** Keeps the place of the pointer for `pointerOn`, until the returned function is called. `element` has the picture in it. */
export function watchPointer(element: HTMLElement, picture: PictureHandle): () => void {
    const watch: { element: HTMLElement; place: Point | null } = { element, place: null };
    watched.set(picture, watch);
    const off = new AbortController();
    const { signal } = off;
    // before the picture handles the same event; `pointerout` has the place that the pointer went to
    for (const event of ['pointerover', 'pointerout', 'pointermove', 'pointerdown', 'pointerup'] as const) {
        window.addEventListener(event, ({ clientX: x, clientY: y }) => { watch.place = { x, y }; }, { capture: true, signal });
    }
    document.documentElement.addEventListener('pointerleave', () => { watch.place = null; }, { signal });
    // the page moved under the pointer, and nothing else draws what is in hand anew
    window.addEventListener('scroll', () => picture.redraw(), { signal });
    return () => {
        off.abort();
        watched.delete(picture);
    };
}
