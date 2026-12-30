import type { Config } from "../../config/schema";
import { containersThatMayFill } from "../../config/used-up";
import type { ItemRef } from "../../data/item-ref";
import { capitalized, listedInText, textWords } from "../names/entity-name";

const PREFIX = "Deadlock risk: ";
const named = (items: readonly ItemRef[], word: "and" | "or" = "and") => listedInText(items.map(textWords().item), word);

/**
 * Why no clock of a build is called stable whose rocket silo, car, tank or cargo wagon may fill (`containersThatMayFill`): the
 * one text for the reason of a generation, the note of a clock and the page. First the containers with an item that nothing
 * takes out, then, unless `only_untaken`, the silos with an item that the build does not show to be used up. It does not say
 * that the container fills: some of these builds hold. The deadlock risk of two inserters that bring the same item is another
 * one (deadlock-risk.ts), and does not decide whether a clock is stable.
 */
export function containerDeadlockRiskText(config: Config, only_untaken = false): string {
    const containers = containersThatMayFill(config);
    const kindOf = (type: string) => type.replace("-", " ");
    const mayFill = (items: readonly ItemRef[], container: string) => `${items.length > 1 ? "they" : "it"} may fill the ${container} and stop the build.`;
    const untaken = containers.filter(it => it.untaken.length > 0).map(({ type, id, untaken: items }) =>
        `nothing takes ${named(items, "or")} out of ${kindOf(type)} ${id}, so ${mayFill(items, type === "rocket-silo" ? "silo" : kindOf(type))}`);
    const doubts = only_untaken ? [] : containers.filter(it => it.untaken.length === 0)
        .map(({ type, id, cargo, unproven }) => `${kindOf(type)} ${id} gets ${named(cargo)} from different sources. If the build `
            + `does not use up all the ${named(unproven)}, ${mayFill(unproven, "silo")}`);
    const risks = [...untaken, ...doubts];
    return risks.length === 0 ? "" : PREFIX + risks.map((risk, index) => index === 0 ? risk : capitalized(risk)).join(" ");
}

/** The text of the risk for a note whose title is "Deadlock risk" */
export const underItsTitle = (text: string): string => capitalized(text.slice(PREFIX.length));
