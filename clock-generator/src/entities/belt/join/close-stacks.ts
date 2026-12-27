import { GAP, STEP } from "./join-rules";

/**
 * How a lane moves that has two stacks nearer than GAP: the near gaps widen back to GAP, the front one first, by at most a step a tick
 * for all of them together, even where a stack goes back for that. Recorded in tests/game/mechanics/belt-drop-timing (README.md, "Stacks
 * closer than a stack's room"). The stacks are given by their distances from the lane's end, front first.
 */

/** What the front of a lane does in a tick: nothing stops it before a loader, it leaves by the side load, or it goes at most up to the lane's end */
export type LaneFront = "free" | "leaves" | "stops";

/**
 * The stacks of one piece of a lane after a tick. The front goes a step, but not past `least`.
 *
 * The piece falls into groups with a gap above GAP between them. While the front of a group moves, near gaps widen by at most its way:
 * the stacks behind them fall back, up to the next such gap. Once it stands, they widen for the rest of the step, by no more than the
 * gaps above GAP further back can still close: the stacks between go back. Without such a gap near stacks stay as they are.
 */
function movedPiece(places: readonly number[], step: number, least: number): number[] {
    const moved: number[] = [];
    // what the near gaps of the whole piece may still widen in this tick, the front one first
    let widening = step;
    // what the gaps above GAP behind the group can close
    let spare = 0;
    places.forEach((place, index) => { if (index > 0) spare += Math.max(place - places[index - 1] - GAP, 0); });

    for (let front = 0, next; front < places.length; front = next) {
        next = front + 1;
        while (next < places.length && places[next] - places[next - 1] <= GAP) next++;

        const place = places[front];
        if (front > 0) spare -= place - places[front - 1] - GAP;
        const to = front === 0 ? Math.min(place, Math.max(place - step, least)) : Math.max(place - step, moved[front - 1] + GAP);
        // a group behind one that goes back can be pushed back too
        const way = Math.max(place - to, 0), back = Math.max(to - place, 0);
        const while_moving = Math.min(widening, way);
        const once_standing = Math.min(widening - while_moving, step - way, Math.max(spare - while_moving - back, 0));

        let left = while_moving + once_standing;
        moved.push(to);
        for (let index = front + 1; index < next; index++) {
            const gap = places[index] - places[index - 1], wider = Math.min(GAP - gap, left);
            left -= wider;
            widening -= wider;
            moved.push(moved[index - 1] + gap + wider);
        }
    }
    return moved;
}

/** The stacks of each piece of a lane: `cuts` cut it, the nearest to its end first */
function piecesOf(places: readonly number[], cuts: readonly number[]): number[][] {
    return [-Infinity, ...cuts].map((from, index) => places.filter(place => place >= from && place < (cuts[index] ?? Infinity)));
}

/** Whether two neighbours in one piece of a lane are nearer than GAP */
export function hasNearStacks(places: readonly number[], cuts: readonly number[]): boolean {
    return piecesOf(places, cuts).some(piece => piece.some((place, index) => index > 0 && place - piece[index - 1] < GAP));
}

/** A lane's stacks after a tick, without one that leaves by the side load. Each piece moves on its own, its front stack up to GAP behind the last one ahead */
export function movedLane(places: readonly number[], front: LaneFront, cuts: readonly number[]): number[] {
    const end = front === "free" ? -Infinity : 0;
    const moved: number[] = [];
    piecesOf(places, cuts).forEach((piece, index) => {
        if (index === 0 && front === "leaves") {
            // up to the end the piece moves as one, then the rest of the step without the front
            const way = piece[0];
            moved.push(...movedPiece(movedPiece(piece, way, 0).slice(1), STEP - way, end));
        } else moved.push(...movedPiece(piece, STEP, moved.length ? moved[moved.length - 1] + GAP : end));
    });
    return moved;
}
