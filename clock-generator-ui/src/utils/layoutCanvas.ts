import type { ViewSize } from './layoutRouteCamera';

/** The device pixel ratio, 1 where there is no window */
const pixelRatio = () => (typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1);

export function makeCanvas(width: number, height: number) {
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    return { canvas, context: contextOf(canvas, { width, height }) };
}

/**
 * The context of a canvas that covers `size` CSS pixels, scaled so that it is drawn on in CSS pixels. The canvas gets new
 * pixels only where its size changes, which also empties it: whoever draws covers or clears what was there.
 */
export function contextOf(canvas: HTMLCanvasElement, { width, height }: ViewSize): CanvasRenderingContext2D | null {
    const ratio = pixelRatio();
    const wide = Math.ceil(width * ratio), high = Math.ceil(height * ratio);
    if (canvas.width !== wide) canvas.width = wide;
    if (canvas.height !== high) canvas.height = high;
    const context = canvas.getContext('2d');
    context?.setTransform(ratio, 0, 0, ratio, 0, 0);
    return context;
}
