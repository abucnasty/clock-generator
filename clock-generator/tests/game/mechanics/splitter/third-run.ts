import { THIRD_RUN } from "./every-phase-cases";
import type { Choice } from "./judge";
import type { followed } from "./order";

/** What the third run gave, written after it (README.md); the copies, the judge, both orders and the predicted rows are older than the run */

/** For each crossed copy: the tick of each choice at an output that starts again, and the order (order.ts) that it follows */
export const FOLLOWED: Record<string, [number, ReturnType<typeof followed>][]> = {
    "crossed-half-full-opened-650": [[654, "input-first"], [677, "output-first"]],
    "crossed-half-full-opened-651": [[653, "input-first"]],
    "crossed-half-full-opened-652": [],
    "crossed-half-full-opened-653": [[682, "input-first"]],
};

/** The choices of the kept crossed copies that are not the rule's: those that follow input-first */
export const OPENED_AT_OTHER_CHOICES: Record<string, Choice[]> = {
    "crossed-half-full-opened-651": [{ t: 653, splitter: 0, lane: 2, input: "left", stack: 302, from: 18,
        rule: { output: "left", position: 96 }, game: { output: "right", position: 63 } }],
    "crossed-half-full-opened-653": [{ t: 682, splitter: 1, lane: 2, input: "left", stack: 332, from: 18,
        rule: { output: "right", position: 96 }, game: { output: "left", position: 63 } }],
};

/** Recorded and not kept: opened at 650, with the choices of `crossed-half-full-shut-and-opened` again, and at 652, with no choice at an output that starts again */
const NOT_KEPT = ["crossed-half-full-opened-650", "crossed-half-full-opened-652"];
export const THIRD_RUN_KEPT = THIRD_RUN.filter(copy => !NOT_KEPT.includes(copy.name));
