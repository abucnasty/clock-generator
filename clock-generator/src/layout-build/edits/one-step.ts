/** Several edits as one: a page stores one build for one step of Undo */
import { hasMarks, withMarks, withoutMarks, type Statement } from "../../build/edits/belt-statements";
import { keptBeltNumbers, linesByPiece } from "../../build/edits/carried-belts";
import { withFields } from "../../build/edits/standing";
import type { BeltNotice, EditData } from "../../build/edits/types";
import { worldOf } from "../../import/world";
import type { LayoutBuild } from "../schema";
import { withAdditionTable } from "./additions";
import { statementsOf, tableOf } from "./belt-statements";
import { entitiesByNumber, entitiesOf, unchanged } from "./blueprint";
import { withBeltNumbers } from "./edited-build";
import type { Edited, LayoutEdit } from "./types";

const worldIn = (build: LayoutBuild, data: EditData) => worldOf(entitiesOf(build), data);

const withStatements = (build: LayoutBuild, statements: readonly Statement[]) => withAdditionTable(build, { belts: tableOf(statements) });
const statementsIn = (build: LayoutBuild) => statementsOf(build.additions?.belts);

/** The numbers of the belts, compared with the build at the start: a piece that the rest of its belt followed did not leave it */
function withStepNumbers(given: LayoutBuild, { build, placed }: Edited, data: EditData): LayoutBuild {
    const present = entitiesByNumber(build);
    const new_ones = new Set(placed);
    // a new piece can have the entity number of a removed one, and never gets its number
    const belts = Object.fromEntries(Object.entries(given.numbers?.belts ?? {}).filter(([piece]) => present.has(Number(piece)) && !new_ones.has(Number(piece))));
    if (Object.keys(belts).length === 0) return build;
    const isKept = keptBeltNumbers(belts, { before: worldIn(given, data), after: worldIn(build, data) });
    return withFields(build, { numbers: withBeltNumbers({ ...build.numbers, belts }, isKept) });
}

/** The edits one after the other, all or none. Each gets what the earlier ones placed. */
export function editInOneStep(edits: readonly LayoutEdit[]): LayoutEdit {
    return (given, data, placed_before = []) => {
        // a step inside another one leaves the marks to that one
        const is_inner = hasMarks(statementsIn(given));
        const marked = (build: LayoutBuild, notices: readonly BeltNotice[], edit: number): LayoutBuild => {
            const stated = statementsIn(build);
            return stated.length === 0 ? build : withStatements(build, withMarks(stated, notices, edit));
        };
        let result: Edited = unchanged(is_inner ? given : marked(given, [], -1));
        for (const [edit, apply] of edits.entries()) {
            const outcome = apply(result.build, data, [...placed_before, ...result.placed]);
            if (outcome.kind === "refused") return { ...outcome, edit };
            const { build, belt_notices } = outcome;
            const present = entitiesByNumber(build);
            result = {
                kind: "edited", build: marked(build, belt_notices, edit), belt_notices: [],
                placed: [...new Set([...result.placed, ...outcome.placed])].filter(number => present.has(number)),
                ...((result.section_lost || outcome.section_lost) && { section_lost: true as const }),
            };
        }
        const build = withStepNumbers(given, result, data);
        const stated = statementsIn(build);
        if (is_inner || !hasMarks(stated)) return { ...result, build };
        const { statements, notices } = withoutMarks(stated, linesByPiece(worldIn(build, data)));
        return { ...result, build: withStatements(build, statements), belt_notices: notices };
    };
}
