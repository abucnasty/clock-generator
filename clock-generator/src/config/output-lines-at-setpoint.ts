/**
 * The output lines a config takes at its setpoint (config/output-lines.ts holds the section): with no zod, so the site's
 * main thread can read it (light.ts).
 */
import type { OutputLineFallbackCause } from "./output-line-advisories";
import type { OutputLines, OutputLinesFallback } from "./output-lines";
import { itemLabel, sameItem, type ItemRef } from "../data/item-ref";

/**
 * A graph section's drops written as fallbacks (`graph-refused`) whose words are the refusal, beside its own fallbacks, as
 * `{ fallbacks }`: the lines are not run, the marks stay on the rows and judge as before, and the refusal shows as the
 * fallbacks' note. Null where the section has no drop and no fallback.
 */
export function refusedOutputLines(section: OutputLines, reason: string, cause: OutputLineFallbackCause): OutputLines | null {
    const drops: OutputLinesFallback[] = "drops" in section
        ? section.drops.map(drop => ({ inserter: drop.inserter, copy: drop.copy, entity: drop.entity, rule: "graph-refused" as const, reason, cause }))
        : [];
    const fallbacks = [...section.fallbacks, ...drops].sort((a, b) => a.inserter - b.inserter || a.copy - b.copy);
    return fallbacks.length === 0 ? null : { fallbacks };
}

/**
 * The section a config takes at its setpoint: a graph only where it was walked for the setpoint's item and holds the
 * setpoint's copies (copies other than the import's are refused: repeating the lines by copies is a later piece); else its
 * drops are fallbacks with the words of the refusal. `{ fallbacks }` is taken as it is.
 */
export function outputLinesAtSetpoint(section: OutputLines, walked_item: ItemRef | null, setpoint: { item: ItemRef | null; copies: number }): OutputLines | null {
    if (!("lines" in section)) return section;
    const item_mismatch = !sameItem(walked_item, setpoint.item);
    const refusal = item_mismatch
        ? `the output lines carry ${walked_item === null ? "no item" : itemLabel(walked_item)}, and the setpoint item is ${setpoint.item === null ? "not set" : itemLabel(setpoint.item)}`
        : section.copies !== setpoint.copies
            ? `the output lines hold ${section.copies} ${section.copies === 1 ? "copy" : "copies"} as the blueprint does, and the setpoint asks for ${setpoint.copies}; the lines are not repeated by copies`
            : null;
    return refusal === null ? section : refusedOutputLines(section, `The output lines are not applied: ${refusal}.`,
        item_mismatch ? "item-mismatch" : "copies-mismatch");
}
