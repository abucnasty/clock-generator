import { misplacedKeyOf } from "../blueprint-io/entity";
import type { CommonRecord } from "../entities/record/common";
import type { RecordKind } from "../entities/record/kind";
import { droppedField, isRecord, missingReason, refusal, refusalOfIssue, unknownField, type FieldPath, type Refusal } from "../entities/record/refusal";

export const misplacedReason = (field: string): string => `The field ${field} is in the wrong place: blueprint_rest holds only what this version does not read.`;

/** A record of a saved build, checked by itself, or why it is none. `at` is where it stands in the build. Whether other entities fit it is not checked here. */
export function readRecord<Record extends CommonRecord>(kind: RecordKind<Record>, value: unknown, at: FieldPath = []): { kind: "record"; record: Record } | Refusal {
    if (!isRecord(value)) return refusal(at, field => `The field ${field} has a wrong value.`);
    const { success, data: record, error } = kind.schema.safeParse(value);
    if (!success) return refusalOfIssue(value, error.issues[0], [], at);
    const dropped = droppedField(value, record, at);
    if (dropped !== undefined) return unknownField(dropped);
    // a schema of the configuration can add a value that is left out, and a record states nothing by itself
    const added = droppedField(record, value, at);
    if (added !== undefined) return refusal(added, missingReason);
    const misplaced = misplacedKeyOf(kind, record);
    if (misplaced !== undefined) return refusal([...at, ...misplaced], misplacedReason);
    const problem = kind.problemOf?.(record);
    return problem === undefined ? { kind: "record", record } : refusal([...at, ...problem.path], () => problem.reason);
}
