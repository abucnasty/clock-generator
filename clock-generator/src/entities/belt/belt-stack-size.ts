import assert from "../../common/assert";

export const BeltStackSize = {
    ONE: 1,
    TWO: 2,
    THREE: 3,
    FOUR: 4
} as const;

export type BeltStackSize = (typeof BeltStackSize)[keyof typeof BeltStackSize];

function isValidBeltStackSize(value: number): value is BeltStackSize {
    return Object.values(BeltStackSize).includes(value as BeltStackSize);
}

/** The stack size of a lane, checked: the schema takes any whole number, the game's belts stack 1 to 4 */
export function beltStackSizeOf(value: number): BeltStackSize {
    assert(isValidBeltStackSize(value), `Invalid stack size: ${value}`);
    return value;
}
