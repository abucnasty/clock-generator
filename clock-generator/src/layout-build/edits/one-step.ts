/** Several edits as one: a page stores one build for one step of Undo */
import { isStillTrue } from "./belt-statements";
import { entitiesByNumber, unchanged } from "./blueprint";
import type { BeltNotice, Edited, LayoutEdit } from "./types";

/** The edits one after the other, all or none. Each gets what the earlier ones placed. */
export function editInOneStep(edits: readonly LayoutEdit[]): LayoutEdit {
    return (given, data, placed_before = []) => {
        let result: Edited = unchanged(given);
        for (const [edit, apply] of edits.entries()) {
            const outcome = apply(result.build, data, [...placed_before, ...result.placed]);
            if (outcome.kind === "refused") return { ...outcome, edit };
            const { build } = outcome;
            const present = entitiesByNumber(build);
            const notices = new Map([...result.belt_notices, ...outcome.belt_notices]
                .filter(notice => present.has(notice.entity_number) && isStillTrue(notice, build))
                .map((notice): [string, BeltNotice] => [`${notice.entity_number}:${notice.lane}:${notice.field}`, notice]));
            result = {
                kind: "edited", build,
                placed: [...new Set([...result.placed, ...outcome.placed])].filter(number => present.has(number)),
                belt_notices: [...notices.values()],
                ...((result.section_lost || outcome.section_lost) && { section_lost: true as const }),
            };
        }
        return result;
    };
}
