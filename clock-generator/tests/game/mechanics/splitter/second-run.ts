import type { Choice } from "./judge";
import type { SplitterRecording } from "./recording";
import { SECOND_RUN } from "./held-out-cases";

/** What the second run gave, written after it (README.md); the copies, the judge and the predicted rows are older than the run */

/** Held-out copies with every choice the rule's, whose rows first differ before the splitter */
export const NOT_DECIDED: string[] = ["south-free", ...[247, 239, 231].flatMap(spot => [`spot-${spot}-shut-left`, `spot-${spot}-shut-right`])];

/** The one choice of the crossed feeds that is not the rule's, in the tick in which the shut output's stacks move again */
export const OTHER_CHOICES: Record<string, Choice[]> = {
    "crossed-half-full-shut-and-opened": [{ t: 654, splitter: 1, lane: 1, input: "left", stack: 303, from: 18,
        rule: { output: "right", position: 96 }, game: { output: "left", position: 63 } }],
};

/** Recorded and not kept: four of the six copies with another insert spot, which show the same, and the two from tick 300 */
const NOT_KEPT = ["spot-247-shut-right", "spot-239-shut-left", "spot-239-shut-right", "spot-231-shut-left",
    "two-into-two-half-full-from-300", "two-into-left-full-from-300"];
export const SECOND_RUN_KEPT = SECOND_RUN.filter(copy => !NOT_KEPT.includes(copy.name));

/**
 * The put-ons with each stack where it is first seen, when that is behind the spot the script asked for: on a full belt that stands
 * the game puts a stack at 255 whichever spot is asked. For a replay beside the comparison; it does not change a verdict.
 */
export const seenPutOns = ({ put_ons, rows }: SplitterRecording): SplitterRecording["put_ons"] => put_ons.map((put_on, i) => {
    const seen = rows[put_on[0]].find(([, , id]) => id === i + 1)![1];
    return [put_on[0], put_on[1], Math.max(seen, put_on[2]), put_on[3]];
});
