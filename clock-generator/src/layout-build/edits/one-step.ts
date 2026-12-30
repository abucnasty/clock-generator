/** Several edits as one: a page stores one build for one step of Undo */
import { worldOf } from "../../import/world";
import type { LayoutBuild } from "../schema";
import { withAdditionTable } from "./additions";
import { statementsOf, tableOf, trueNotices, withMarks, withoutMarks } from "./belt-statements";
import { entitiesByNumber, entitiesOf, unchanged, withFields } from "./blueprint";
import { keptBeltNumbers, linesByPiece } from "./carried-belts";
import { withBeltNumbers } from "./edited-build";
import type { BeltNotice, EditData, Edited, LayoutEdit } from "./types";

const worldIn = (build: LayoutBuild, data: EditData) => worldOf(entitiesOf(build), data);

/** The build after an edit without the marks of the earlier notices, and all notices that are true now */
function withNotices({ build, belt_notices }: Edited, data: EditData): { build: LayoutBuild; belt_notices: BeltNotice[] } {
    const lineOf = linesByPiece(worldIn(build, data));
    const { statements, notices } = withoutMarks(statementsOf(build.additions?.belts), lineOf);
    return { build: withAdditionTable(build, { belts: tableOf(statements) }), belt_notices: trueNotices([...notices, ...belt_notices], statements, lineOf) };
}

/** The numbers of the belts, compared with the build at the start: a piece that the rest of its belt followed did not leave it */
function withStepNumbers(given: LayoutBuild, { build, placed }: Edited, data: EditData): LayoutBuild {
    const belts = given.numbers?.belts;
    if (belts === undefined || Object.keys(belts).length === 0) return build;
    const present = entitiesByNumber(build);
    const new_ones = new Set(placed);
    const isKept = keptBeltNumbers(belts, { before: worldIn(given, data), after: worldIn(build, data) });
    return withFields(build, { numbers: withBeltNumbers({ ...build.numbers, belts }, piece => present.has(piece) && !new_ones.has(piece) && isKept(piece)) });
}

/** The edits one after the other, all or none. Each gets what the earlier ones placed. */
export function editInOneStep(edits: readonly LayoutEdit[]): LayoutEdit {
    return (given, data, placed_before = []) => {
        let result: Edited = unchanged(given);
        for (const [edit, apply] of edits.entries()) {
            const { build: last, belt_notices: earlier } = result;
            const marked = earlier.length === 0 ? last : withAdditionTable(last, { belts: tableOf(withMarks(statementsOf(last.additions?.belts), earlier)) });
            const outcome = apply(marked, data, [...placed_before, ...result.placed]);
            if (outcome.kind === "refused") return { ...outcome, edit };
            const { build, belt_notices } = earlier.length === 0 ? outcome : withNotices(outcome, data);
            const present = entitiesByNumber(build);
            result = {
                kind: "edited", build, belt_notices,
                placed: [...new Set([...result.placed, ...outcome.placed])].filter(number => present.has(number)),
                ...((result.section_lost || outcome.section_lost) && { section_lost: true as const }),
            };
        }
        return edits.length < 2 ? result : { ...result, build: withStepNumbers(given, result, data) };
    };
}
