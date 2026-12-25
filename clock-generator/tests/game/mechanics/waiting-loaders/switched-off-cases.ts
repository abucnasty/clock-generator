import type {OrderArm, OrderCell, OrderRun} from "./order-cases";

/**
 * A loader whose circuit condition switches it off while a part of its hand is left, and that is never switched on again.
 * Its container has room for 8 of its 16 items. The first taker is set free in tick 60
 * and takes 4 in tick 67, the second takes 16 in tick 76.
 */
const DROP = 12, FIRST = 60, SECOND = 76, ROOM = 8;

const loader: Omit<OrderArm, "x" | "y" | "takes_from"> = {role: "load", stack: 16, hand: 16, quality: "normal"};
const small: Omit<OrderArm, "x" | "y" | "takes_from"> = {role: "take", prototype: "inserter", quality: "normal", stack: 4, held: FIRST};
const big: Omit<OrderArm, "x" | "y" | "takes_from"> = {role: "take", stack: 16, held: SECOND};
const NEVER = 1000;

const cell = (container: "chest" | "wagon", name: string, off?: number): OrderCell => {
    const switched = off === undefined ? {} : {switched: {off, on: NEVER}}, chest = container === "chest";
    return {name: `${container}-part-${name}`, container: chest ? "steel-chest" : "cargo-wagon", x: chest ? 0.5 : 1, y: 0.5, item: "iron-ore",
        contents: (chest ? 2400 : 2000) - ROOM, built: ["loader", "small", "big"], asleep: [],
        arms: {
            loader: {...loader, ...switched, x: -0.5, y: 0.5, takes_from: "west"},
            small: {...small, ...(chest ? {x: 1.5, y: 0.5} : {x: 2.5, y: -0.5}), takes_from: "west"},
            big: {...big, ...(chest ? {x: 0.5, y: -0.5, takes_from: "south"} : {x: 2.5, y: 1.5, takes_from: "west"})},
        }};
};

/** `off` is the first row that shows the loader switched off: before the drop of tick 12, in the row after it, and long after it */
export const SWITCHED_OFF: OrderRun = {name: "switched-off", end: 84, earlier: 0, cells: [
    cell("chest", "off-before", DROP - 3), cell("wagon", "off-with", DROP + 1), cell("chest", "off-after", 31), cell("chest", "on"), cell("wagon", "on"),
]};
