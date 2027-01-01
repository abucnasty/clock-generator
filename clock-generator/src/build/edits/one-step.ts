/** Several edits as one: a page stores one build for one step of Undo */
import { worldOf } from "../../import/world";
import type { StoredBuild } from "../build";
import { hasMarks, withMarks, withoutMarks } from "./belt-statements";
import { keptBeltNumbers, linesByPiece } from "./carried-belts";
import { beltNumbersOf, recordsByNumber, standingOf, statementsIn, unchanged, withStatements, type Edited, type LayoutEdit } from "./records";
import { withFields } from "./standing";
import type { BeltNotice, EditData } from "./types";

const worldIn = ({ entities }: StoredBuild, data: EditData) => worldOf(entities.map(standingOf), data);

/** The numbers of the belts, compared with the build at the start: a piece that the rest of its belt followed did not leave it */
function withStepNumbers(given: StoredBuild, { build, placed }: Edited, data: EditData): StoredBuild {
    const present = recordsByNumber(build);
    const new_ones = new Set(placed);
    // a new piece can have the entity number of a removed one, and never gets its number
    const numbers = Object.fromEntries(Object.entries(beltNumbersOf(given.entities)).filter(([piece]) => present.has(Number(piece)) && !new_ones.has(Number(piece))));
    const isKept = keptBeltNumbers(numbers, { before: worldIn(given, data), after: worldIn(build, data) });
    return { ...build, entities: build.entities.map(record => {
        const { entity_number } = record;
        const number = entity_number in numbers ? isKept(entity_number) ? numbers[entity_number] : undefined : record.number;
        return number === record.number ? record : withFields(record, { number });
    }) };
}

/** The edits one after the other, all or none. Each gets what the earlier ones placed. */
export function editInOneStep(edits: readonly LayoutEdit[]): LayoutEdit {
    return (given, data, placed_before = []) => {
        // a step inside another one leaves the marks to that one
        const is_inner = hasMarks(statementsIn(given.entities));
        const marked = (build: StoredBuild, notices: readonly BeltNotice[], edit: number): StoredBuild =>
            ({ ...build, entities: withStatements(build.entities, withMarks(statementsIn(build.entities), notices, edit)) });
        let result: Edited = unchanged(is_inner ? given : marked(given, [], -1));
        for (const [edit, apply] of edits.entries()) {
            const outcome = apply(result.build, data, [...placed_before, ...result.placed]);
            if (outcome.kind === "refused") return { ...outcome, edit };
            const { build, belt_notices } = outcome;
            const present = recordsByNumber(build);
            result = {
                kind: "edited", build: marked(build, belt_notices, edit), belt_notices: [],
                placed: [...new Set([...result.placed, ...outcome.placed])].filter(number => present.has(number)),
                ...((result.section_lost || outcome.section_lost) && { section_lost: true as const }),
            };
        }
        const build = withStepNumbers(given, result, data);
        const stated = statementsIn(build.entities);
        if (is_inner || !hasMarks(stated)) return { ...result, build };
        const { statements, notices } = withoutMarks(stated, linesByPiece(worldIn(build, data)));
        return { ...result, build: { ...build, entities: withStatements(build.entities, statements) }, belt_notices: notices };
    };
}
