/**
 * The additions of the belts by belt line. An addition hangs on one piece of a line and holds for the whole line, so that an
 * editor can move it to a neighbour; pieces that state different values for one field, as after a join, are a question.
 */
import { sameValue } from "../build/edits/belt-statements";
import type { EntityRecord } from "../entities/record/all";
import type { Places } from "../import/question-layout";
import type { BeltAdditionQuestion } from "../resolve/result";
import type { Addition } from "./answers";
import { beltAdditionOf } from "./additions";

export type LineAddition = Exclude<Addition, { on: "entity" }>;

const LANES = [[1, "lane_1"], [2, "lane_2"]] as const;

function additionsOnPiece(record: EntityRecord): LineAddition[] {
    const at = record.entity_number, { flow_direction, ...lanes } = beltAdditionOf(record);
    return [
        ...(flow_direction === undefined ? [] : [{ on: "belt" as const, at, field: "flow_direction" as const, value: flow_direction }]),
        ...LANES.flatMap(([lane, key]) => Object.entries(lanes[key] ?? {}).filter(([, value]) => value !== undefined)
            .map(([field, value]) => ({ on: "lane", at, lane, field, value }) as LineAddition)),
    ];
}

const laneOf = (addition: LineAddition): 1 | 2 | undefined => addition.on === "lane" ? addition.lane : undefined;

export interface GatheredAdditions {
    /** One addition for each field that the pieces of a line agree on, at the first piece of the line; `tiles` state it */
    agreed: { addition: LineAddition; tiles: number[] }[];
    questions: BeltAdditionQuestion[];
    /** The additions on what is no piece of a belt */
    astray: LineAddition[];
}

export function gatherBeltAdditions(records: readonly EntityRecord[], { line_of_piece }: Pick<Places, "line_of_piece">): GatheredAdditions {
    const gathered: GatheredAdditions = { agreed: [], questions: [], astray: [] };
    const stated = new Map<string, { line: number; first: LineAddition; values: BeltAdditionQuestion["values"] }>();
    for (const addition of records.flatMap(additionsOnPiece).sort((a, b) => a.at - b.at)) {
        const line = line_of_piece.get(addition.at);
        if (line === undefined) {
            gathered.astray.push(addition);
            continue;
        }
        const key = `belt-addition:${line}:${laneOf(addition) ?? 0}:${addition.field}`;
        const entry = stated.get(key) ?? { line, first: addition, values: [] };
        stated.set(key, entry);
        const same = entry.values.find(({ value }) => sameValue(value, addition.value));
        if (same === undefined) entry.values.push({ value: addition.value, tiles: [addition.at] });
        else same.tiles.push(addition.at);
    }
    for (const [key, { line, first, values }] of stated) {
        const lane = laneOf(first);
        if (values.length === 1) gathered.agreed.push({ addition: { ...first, at: line }, tiles: values[0].tiles });
        else gathered.questions.push({ kind: "belt-addition", key, subject: { label: `Belt ${line}`, entity_number: line, ...(lane !== undefined && { lane }) },
            field: first.field, values });
    }
    return gathered;
}
