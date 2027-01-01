/** A whole build in format 3.0, from and to its saved JSON */
import { entityOfRecord, recordOfEntity } from "../blueprint-io/entity";
import { isKindName, recordKindOf, type EntityRecord } from "../entities/record/all";
import { kindOf } from "../entities/record/kinds";
import { isRecord, missingReason, refusal, type FieldPath, type Refusal } from "../entities/record/refusal";
import { BUILD_FORMAT } from "./format";
import { readHead, referenceProblemOf, type BuildHead } from "./head";
import { readRecord } from "./read-record";

/** A build of records, in memory as in its saved JSON: its head, and one record for each entity */
export interface StoredBuild extends BuildHead {
    format: typeof BUILD_FORMAT;
    entities: EntityRecord[];
}

/** The type of a prototype in the game data, or `undefined` for one that the data does not have */
export type TypeOf = (prototype: string) => string | undefined;

/** The record of an entity that the game data did not have when it was saved, now that it is of a known kind: each key that this kind owns comes out of the rest */
function liftedRecord(other: EntityRecord, kind: ReturnType<typeof kindOf>): ReturnType<typeof readRecord<EntityRecord>> {
    const lifted = recordOfEntity(recordKindOf(kind), entityOfRecord(recordKindOf("other"), other), { wired: false });
    return lifted.kind === "refused" ? lifted : { kind: "record", record: { ...lifted.record, ...(other.number !== undefined && { number: other.number }) } };
}

function readEntity(value: unknown, at: FieldPath, typeOf: TypeOf): ReturnType<typeof readRecord<EntityRecord>> {
    const stored = isRecord(value) ? value.kind : undefined;
    if (isRecord(value) && !isKindName(stored)) return refusal([...at, "kind"], field => stored === undefined ? missingReason(field) : `The field ${field} has a wrong value.`);
    const read = readRecord(recordKindOf(isKindName(stored) ? stored : "other"), value, at);
    if (read.kind === "refused") return read;
    const { entity_number, prototype } = read.record;
    const kind = kindOf(prototype, typeOf(prototype));
    // an entity that the game data does not have now keeps its record, and the import calculates nothing with it
    if (kind === stored || kind === "other") return read;
    return stored === "other" ? liftedRecord(read.record, kind)
        : refusal([...at, "kind"], () => `The build has entity ${entity_number} as ${stored}, and ${prototype} is ${kind} in this version.`);
}

/** The build that this data is, or why it is none */
export function readBuild(value: unknown, typeOf: TypeOf): { kind: "build"; build: StoredBuild } | Refusal {
    const read = readHead(value);
    if (read.kind === "refused") return read;
    const entities: EntityRecord[] = [];
    for (const [index, entity] of read.entities.entries()) {
        const outcome = readEntity(entity, ["entities", index], typeOf);
        if (outcome.kind === "refused") return outcome;
        entities.push(outcome.record);
    }
    return referenceProblemOf(read.head, entities) ?? { kind: "build", build: { format: BUILD_FORMAT, ...read.head, entities } };
}
