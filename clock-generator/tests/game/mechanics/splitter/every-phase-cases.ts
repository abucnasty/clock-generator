import type { Side, SplitterCopy } from "./cases";
import { copy, CROSSED, Feed, HELD_OUT_TICKS } from "./held-out-cases";
import { crossed, facing } from "./shapes";

/**
 * The copies of the third run, made with the rule unchanged: heads that come to the splitter in other phases while an output
 * is shut. In the second run the belts filled and stood, and on a full belt that stands the game puts a stack at 255 whatever
 * the spot asked. Here the streams are so thin that the open output takes everything and no belt before the splitter stands
 * (every-phase.test.ts shows it on the predicted rows). No copy here has an entry in EXTRA_STEPS. See README.md.
 */

const SIDES = ["left", "right"] as const;
const OTHER: Record<Side, Side> = { left: "right", right: "left" };

/** The shut output needs about 350 ticks to fill at this density; it opens at 1000 */
const THIN_TICKS = 1400;
const thin = (name: string, about: string, feeds: Feed[], side: Side): SplitterCopy => ({
    ...copy(name, `${about}; the ${side} output shut from the build and opened at 1000`, facing("east", [8], 16), feeds, [{ side, from: 0, to: 1000 }]), ticks: THIN_TICKS,
});

/** A head's phase (its position on the splitter's input line modulo 32) for an insert spot: the input line is 179 long */
export const phaseOf = (spot: number) => (spot + 179) % 32;

export const THIN: SplitterCopy[] = [
    ...[247, 239, 231].flatMap(spot => SIDES.map(side => thin(`thin-${spot}-shut-${side}`, `the ${OTHER[side]} input half-full, put on at ${spot}`,
        [{ side: OTHER[side], every: 4, count: 260, spot }], side))),
    // a quarter full each, put on in the same ticks, so that the heads of both inputs come together
    ...([[247, 231], [239, 255], [231, 243]] as const).flatMap(([left, right]) => SIDES.map(side => thin(`thin-${left}-and-${right}-shut-${side}`,
        `both inputs a quarter full, the left one put on at ${left}, the right one at ${right}`,
        [{ side: "left", every: 8, count: 130, spot: left }, { side: "right", every: 8, count: 130, spot: right }], side))),
];

/** `crossed-half-full-shut-and-opened` with the opening at four successive ticks, one period of its streams: no held-out copies */
export const OPENED_AT: SplitterCopy[] = [650, 651, 652, 653].map(to => ({
    ...CROSSED.find(({ name }) => name === "crossed-half-full-shut-and-opened")!,
    ...(({ ends, name, about }) => ({ ends, name, about }))(copy(`crossed-half-full-opened-${to}`,
        `crossed feeds, half-full; the belt that heads north shut at 400 and opened at ${to}`, crossed(), [], [{ side: "left", from: 400, to }])),
    ticks: HELD_OUT_TICKS,
}));

export const THIRD_RUN: SplitterCopy[] = [...THIN, ...OPENED_AT];
