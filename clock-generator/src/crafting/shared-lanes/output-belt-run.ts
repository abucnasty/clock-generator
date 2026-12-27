import { freeLaneTicks } from "../../config/lane-traffic";

/** One hand of a copy's output inserter: the tick of its first try to put a stack down, of its last stack, and its stacks */
export interface OutputHand {
    readonly arrival: number;
    readonly last: number;
    readonly stacks: number;
    /** The ticks the hand takes on a free lane, where the core gives them: only a drop at an entrance apart from its tunnel, whose ticks are not those of `freeSpanOf` */
    readonly free_span?: number;
}

/**
 * The ticks a hand of `stacks` stacks takes to go down on a free drop tile (`OutputBeltRun.held`): the rule of a hand that
 * drops on a belt, on an empty line. A function of the stacks alone, so a hand list from elsewhere (the core's) is judged alike.
 * Not for a hand with a `free_span` of its own.
 */
export function freeSpanOf(stacks: number): number {
    return freeLaneTicks(stacks);
}

/** Recorded output hands by copy, with the free-drop test used by the lane verdict. */
export interface OutputBeltRun {
    readonly hands: ReadonlyMap<number, readonly OutputHand[]>;
    held(hand: OutputHand): boolean;
}
