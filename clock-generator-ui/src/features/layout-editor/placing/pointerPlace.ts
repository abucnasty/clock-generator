import { LAYOUT_TILE_PX } from '@/utils/layoutBounds';
import type { PictureHandle } from '@/utils/layoutTools';

interface Point { x: number; y: number }

/** Where the pointer is on each picture, in pixels of it, so that it stays right when the picture moves or zooms under it */
const places = new WeakMap<PictureHandle, Point>();

/** Where the pointer is on a picture, in tiles; null while it is elsewhere */
export function pointerOn(picture: PictureHandle): Point | null {
    const place = places.get(picture);
    if (place === undefined) return null;
    const { x, y, zoom } = picture.camera(), scale = zoom * LAYOUT_TILE_PX;
    return { x: (place.x - x) / scale, y: (place.y - y) / scale };
}

/** Keeps the place of the pointer for `pointerOn` while it is on the picture in `element`, until the returned function is called */
export function watchPointer(element: HTMLElement, picture: PictureHandle): () => void {
    const onPlace = (event: PointerEvent) => {
        const surface = event.target instanceof Element ? event.target.closest('[data-route-surface]') : null;
        if (surface === null) { places.delete(picture); return; }
        const { left, top } = surface.getBoundingClientRect();
        places.set(picture, { x: event.clientX - left, y: event.clientY - top });
    };
    const onLeave = () => places.delete(picture);
    // `pointerover` also comes where the page changed under a pointer that stands still
    const events = ['pointerover', 'pointermove', 'pointerdown'] as const;
    for (const event of events) element.addEventListener(event, onPlace);
    element.addEventListener('pointerleave', onLeave);
    return () => {
        for (const event of events) element.removeEventListener(event, onPlace);
        element.removeEventListener('pointerleave', onLeave);
        places.delete(picture);
    };
}
