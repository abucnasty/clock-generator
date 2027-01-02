export interface PixelRect { x0: number; y0: number; x1: number; y1: number }

/** A drag shorter than this many pixels is a click */
const MIN_BOX_PX = 4;

export const isBoxDrag = ({ x0, y0, x1, y1 }: PixelRect): boolean => Math.hypot(x1 - x0, y1 - y0) >= MIN_BOX_PX;
