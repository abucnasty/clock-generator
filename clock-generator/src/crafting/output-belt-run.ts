import { GAP, STEP } from "../entities/belt/join/join-rules";

/** One hand of a copy's output inserter: the tick of its first try to put a stack down, of its last stack, and its stacks */
export interface OutputHand {
    readonly arrival: number;
    readonly last: number;
    readonly stacks: number;
}

/**
 * The ticks a hand of `stacks` stacks takes to go down on a free drop tile (`OutputBeltRun.held`): the rule of a hand that
 * drops on a belt, on an empty line. A function of the stacks alone, so a hand list from elsewhere (the core's) is judged alike.
 */
export function freeSpanOf(stacks: number): number {
    const spot = 128;
    let positions: number[] = [];
    let tick = 0;
    for (let down = 0; down < stacks; tick++) {
        if (tick > 0) positions = positions.map(position => position - STEP);
        let landing = spot - STEP;
        for (const position of [...positions].sort((a, b) => a - b)) if (position <= landing + STEP) landing = Math.max(landing, position + GAP);
        if (landing < spot + GAP) {
            positions.push(landing);
            down++;
        }
    }
    return tick - 1;
}

/** Recorded output hands by copy, with the free-drop test used by the lane verdict. */
export interface OutputBeltRun {
    readonly hands: ReadonlyMap<number, readonly OutputHand[]>;
    held(hand: OutputHand): boolean;
}
