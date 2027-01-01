import { mod } from 'clock-generator/light';

/** A tile, by its upper left corner */
export interface Tile { x: number; y: number }

/** The four ways that a belt can run, as the game numbers them */
export type Way = 0 | 4 | 8 | 12;
const RUN: Readonly<Record<Way, readonly [number, number]>> = { 0: [0, -1], 4: [1, 0], 8: [0, 1], 12: [-1, 0] };
export const turned = (way: Way, quarters: number): Way => mod(way + 4 * quarters, 16) as Way;
export const stepped = ({ x, y }: Tile, way: Way, far = 1): Tile => ({ x: x + RUN[way][0] * far, y: y + RUN[way][1] * far });

/** A tile of a drag, and the way that a belt on it runs. `from` is the way that the drag came to it; null for its first tile */
export interface DragStep { tile: Tile; way: Way; from: Way | null }

/** From this far beside its line, a drag turns by itself. A pointer that wobbles by a tile stays on the line. */
const TURNS_FROM = 2;

/** The straight stretches of a drag: where each begins, and the end of the last one */
interface Drag {
    starts: readonly Tile[];
    end: Tile;
    way: Way;
    /** R turned it here, and it did not go on yet */
    waits?: boolean;
}

const wayTo = (dx: number, dy: number): Way => Math.abs(dx) >= Math.abs(dy) ? dx > 0 ? 4 : 12 : dy > 0 ? 8 : 0;
const isSame = (a: Tile, b: Tile) => a.x === b.x && a.y === b.y;
const wayOfStretch = ({ starts }: Drag, index: number): Way => wayTo(starts[index + 1].x - starts[index].x, starts[index + 1].y - starts[index].y);
/** Without its last corner, and with its end there */
const withoutCorner = (drag: Drag): Drag => ({ starts: drag.starts.slice(0, -1), end: drag.starts.at(-1)!, way: wayOfStretch(drag, drag.starts.length - 2) });

export const startDrag = (tile: Tile, way: Way): Drag => ({ starts: [tile], end: tile, way });

/**
 * The drag with the pointer on another tile. It keeps to its line until the pointer is two tiles beside it, turns there, and
 * gives back what it drew where the pointer goes back over it.
 */
export function dragTo(drag: Drag, to: Tile): Drag {
    const start = drag.starts.at(-1)!;
    const dx = to.x - start.x, dy = to.y - start.y;
    const is_first = drag.starts.length === 1;
    // back at the press, it can leave another way
    if (is_first && isSame(drag.end, start) && !isSame(to, start) && !drag.waits) {
        const way = wayTo(dx, dy);
        if (way !== drag.way) return dragTo({ ...drag, way, waits: true }, to);
    }
    const [run_x, run_y] = RUN[drag.way];
    const along = dx * run_x + dy * run_y;
    const beside = Math.abs(dx * run_y) + Math.abs(dy * run_x);
    const at = stepped(start, drag.way, along);
    // back on the line before the corner, which is straight again
    if (along === 0 && !is_first && (!drag.waits || beside >= TURNS_FROM)) return dragTo(withoutCorner(drag), to);
    if (beside >= TURNS_FROM) {
        const way = wayTo(to.x - at.x, to.y - at.y);
        return { starts: along === 0 ? drag.starts : [...drag.starts, at], end: to, way };
    }
    if (along === 0) return { ...drag, end: start };
    return { starts: drag.starts, end: at, way: along > 0 ? drag.way : turned(drag.way, 2) };
}

/** The drag turned at its end, where the next stretch begins. A turn right back is passed over: a belt cannot run into itself. */
export function turnDrag(drag: Drag, quarters: 1 | -1): Drag {
    const start = drag.starts.at(-1)!;
    const way = turned(drag.way, quarters);
    if (!isSame(drag.end, start)) return { starts: [...drag.starts, drag.end], end: drag.end, way, waits: true };
    if (drag.starts.length === 1) return { ...drag, way, waits: true };
    const before = withoutCorner(drag);
    if (way === before.way) return before;
    return way === turned(before.way, 2) ? turnDrag({ ...drag, way }, quarters) : { ...drag, way, waits: true };
}

/** Every tile of the drag in its order, each with the way to the next one, and the last with the way that the drag faces */
export function stepsOf({ starts, end, way }: Drag): DragStep[] {
    const steps: DragStep[] = [{ tile: starts[0], way, from: null }];
    for (const to of [...starts.slice(1), end]) for (;;) {
        const last = steps.at(-1)!;
        if (isSame(last.tile, to)) break;
        const next = wayTo(to.x - last.tile.x, to.y - last.tile.y);
        steps[steps.length - 1] = { ...last, way: next };
        steps.push({ tile: stepped(last.tile, next), way, from: next });
    }
    return steps;
}
export type { Drag };
