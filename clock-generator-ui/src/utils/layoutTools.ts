import type { RouteCamera, ViewSize } from './layoutRouteCamera';
import type { RouteScene, SceneItem, TileRect } from './layoutRouteScene';

/**
 * How the picture of a build is extended without a change to it: a layer draws over it, and a tool takes its pointer and
 * keys. `LayoutEntityPicture` runs both.
 */

/** What a layer or a tool draws on: a context in CSS pixels, with the way from tiles to pixels */
export interface PictureSurface extends ViewSize {
    ctx: CanvasRenderingContext2D;
    scene: RouteScene;
    camera: RouteCamera;
    /** CSS pixels a tile */
    scale: number;
    /** The time of the frame in milliseconds, as `requestAnimationFrame` gives it */
    now: number;
    /** A point of the game in pixels */
    at(point: { x: number; y: number }): { x: number; y: number };
    /** A rectangle of the game in pixels, `pad` pixels larger on each side */
    boxOf(rect: TileRect, pad?: number): { x: number; y: number; width: number; height: number };
    /** The items in view, in the order they are drawn */
    inView(): readonly SceneItem[];
    /** The picture of an icon by its prototype name, null until it is loaded */
    icon(name: string, recipe: boolean): CanvasImageSource | null;
    /** Draws items as the picture draws them, moved by whole tiles. `with_ends`: each inserter with its ring and its arrow, also where the picture leaves them out */
    drawItems(items: Iterable<SceneItem>, by?: { x: number; y: number }, with_ends?: boolean): void;
}

/**
 * Something drawn over the build: a tint, letters, marks. Layers are drawn in their order, over the entities and under the
 * selection. A new object is drawn at once, and the entities below are not drawn again for it.
 */
export interface PictureLayer {
    key: string;
    /**
     * It changes with time: `paint` runs for each frame, on a canvas of its own above everything that stands still, so a
     * frame costs what this layer draws and no more. Leave it out while the layer stands still, as when a replay is paused.
     */
    moving?: boolean;
    paint(surface: PictureSurface): void;
    /** Optional pass drawn over the selection and pointer hover frames (for marks that must stay uncovered). */
    paintOver?(surface: PictureSurface): void;
}

/** Where the pointer, or the tile cursor that the arrow keys move while a tool is in use, is and what it does */
export interface ToolPointer {
    phase: 'hover' | 'down' | 'move' | 'up' | 'leave';
    /** The place in the game, in tiles */
    x: number;
    y: number;
    /** The same in pixels of the view */
    px: { x: number; y: number };
    shift: boolean;
    /** Ctrl, or Command on a Mac */
    ctrl: boolean;
    /** `keys`: the arrow keys moved the tile cursor, or Enter or Space pressed it */
    by: 'pointer' | 'keys';
}

export interface ToolKey { key: string; shift: boolean; ctrl: boolean }

/** What a tool can ask of the picture. It always answers for the build that is shown now, so a tool can keep it */
export interface PictureHandle {
    scene(): RouteScene;
    selection(): ReadonlySet<string>;
    camera(): RouteCamera;
    /** The item at a point: an inserter before a belt before a box */
    itemAt(point: { x: number; y: number }): SceneItem | null;
    /** The items whose centre is in a rectangle */
    itemsIn(rect: TileRect): SceneItem[];
    /** Selects these entities and tells a screen reader. `at`: the point of the click that took this one alone */
    select(keys: Iterable<string>, at?: { x: number; y: number }): void;
    /** Selects an entity, puts the keyboard's focus on it and brings it into view; false where the picture has none such */
    selectAndShow(key: string): boolean;
    /** Has a screen reader read this out; `onSaid` runs only when the words are actually spoken (not cancelled by a newer call) */
    say(text: string, onSaid?: () => void): void;
    /** Draws the tool and the layers anew, within the event that is handled, so the next frame shows it */
    redraw(): void;
    /** Re-fits the picture to the current frame and clears any shift anchor */
    fit?(): void;
}

/** A tool while it is in use. What it holds stays in it; it calls `redraw` when what it paints has changed */
export interface ToolSession {
    /**
     * The pointer, and the tile cursor of the keyboard. True on `down` takes the pointer until `up`; else a drag moves the
     * picture. A `down` that is taken ends in `up`, or in `cancel` where the pointer is lost; one that is not taken is
     * followed by `up` only where nothing was dragged, which is a click.
     */
    pointer?(event: ToolPointer): boolean | void;
    /** A key before the picture uses it; true where the tool took it */
    key?(event: ToolKey): boolean | void;
    /** Escape, or a pointer that was lost: true where there was something to stop */
    cancel?(): boolean | void;
    /** Drawn over the layers and the selection */
    paint?(surface: PictureSurface): void;
    /** The tool is put down, or the picture goes away */
    end?(): void;
}

export interface PictureTool {
    key: string;
    /** The keys and gestures it takes, read out with the picture */
    guide?: string;
    cursor?: string;
    /**
     * The arrow keys walk from entity to entity, as with no tool. Without it they move a tile cursor, which the tool gets as
     * its pointer, with Enter and Space as the button: so every tool works by keyboard
     */
    walks?: boolean;
    /** It selects one entity at a time, so the picture tells of no key that adds another */
    selects_one?: boolean;
    /** Starts it. Another object is another use of a tool: keep the object while the tool stays in use */
    start(picture: PictureHandle): ToolSession;
}

/** Fills the footprint of an item with a colour; with the ground's colour the item is paler */
export function tintItem({ ctx, boxOf }: PictureSurface, item: SceneItem, colour: string, alpha: number) {
    const { x, y, width, height } = boxOf(item.rect);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = colour;
    ctx.fillRect(x, y, width, height);
    ctx.globalAlpha = 1;
}

/** A letter on a badge at the upper right of an item, clear of its number */
export function letterItem({ ctx, boxOf, scale }: PictureSurface, item: SceneItem, letter: string, { fill, ink }: { fill: string; ink: string }) {
    const { x, y, width } = boxOf(item.rect);
    const size = Math.max(8, Math.min(16, scale * 0.5));
    const wide = Math.max(size, letter.length * size * 0.6 + 4);
    ctx.fillStyle = fill;
    ctx.fillRect(x + width - wide, y, wide, size);
    ctx.fillStyle = ink;
    ctx.font = `bold ${Math.round(size * 0.75)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(letter, x + width - wide / 2, y + size / 2 + 0.5);
}
