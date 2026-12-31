/** What a read of a build gives back to it. The user changed nothing, so this is no edit and no step of Undo. */
import type { EntityRecord } from "../../entities/record/all";
import type { ImportNumbers } from "../../import/outcome";
import type { StoredBuild } from "../build";
import { LIST_OF } from "./places";
import { withFields } from "./standing";

/**
 * The build with the numbers that its read gave the rows, and with the records of the entities that the game data did not have
 * when the build was saved. A record that stays the same is the same object, and so is the build where all of them do.
 */
export function withReadRecords(build: StoredBuild, { numbers, lifted = [] }: { numbers: ImportNumbers; lifted?: readonly EntityRecord[] }): StoredBuild {
    const known = new Map(lifted.map(record => [record.entity_number, record]));
    const entities = build.entities.map(given => {
        const record = known.get(given.entity_number) ?? given;
        const list = LIST_OF[record.kind];
        const number = list === undefined ? record.number : numbers[list][record.entity_number];
        return number === record.number ? record : withFields(record, { number });
    });
    return entities.every((record, index) => record === build.entities[index]) ? build : { ...build, entities };
}
