import type { Config } from "../../config/schema";
import { silosThatMayFill } from "../../config/used-up";
import type { ItemRef } from "../../data/item-ref";
import { capitalized, listedInText, textWords } from "../names/entity-name";

const PREFIX = "Deadlock risk: ";

/**
 * Why no clock of a build is called stable whose rocket silo may fill (`silosThatMayFill`): the one text for the reason of a
 * generation, the note of a clock and the page. It does not say that the silo fills: some of these builds hold. The deadlock
 * risk of two inserters that bring the same item is another one (deadlock-risk.ts), and does not decide whether a clock is stable.
 */
export function siloDeadlockRiskText(config: Config): string {
    const named = (items: readonly ItemRef[]) => listedInText(items.map(textWords().item));
    const risks = silosThatMayFill(config).map(({ silo_id, cargo, unproven }) => `rocket silo ${silo_id} gets ${named(cargo)} from different sources. If the build `
        + `does not use up all the ${named(unproven)}, ${unproven.length > 1 ? "they" : "it"} may fill the silo and stop the build.`);
    return risks.length === 0 ? "" : PREFIX + risks.map((risk, index) => index === 0 ? risk : capitalized(risk)).join(" ");
}

/** The text of the risk for a note whose title is "Deadlock risk" */
export const underItsTitle = (text: string): string => capitalized(text.slice(PREFIX.length));
