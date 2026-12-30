/**
 * The additions of the belts by belt line. An addition hangs on one piece of a line and holds for the whole line, so that an
 * editor can move it to a neighbour; pieces that state different values for one field, as after a join, are a question.
 */
import { isItemRef, sameItem } from "../data/item-ref";
import type { ImportQuestion } from "../import/outcome";
import type { Places } from "../import/question-layout";
import type { Addition } from "./answers";
import type { BeltAddition, LaneAddition, LayoutBuild } from "./schema";

export type LineAddition = Exclude<Addition, { on: "entity" }>;
type BeltField = keyof LaneAddition | "flow_direction";

/**
 * A field of a belt that pieces of one line state with different values. It always blocks, and an edit of the additions
 * answers it: no answer is stored for it.
 */
export interface BeltAdditionQuestion {
    kind: "belt-addition";
    /** `belt-addition:<line>:<lane>:<field>`, the lane 0 for a field of the whole belt: entity numbers of the blueprint, never an id */
    key: string;
    /** As in the import's questions: the line by its first piece, and its "Belt N" */
    subject: ImportQuestion["subject"];
    field: BeltField;
    /** Each value with the pieces that state it, in the order of their entity numbers */
    values: { value: LineAddition["value"]; tiles: number[] }[];
}

const LANES = [[1, "lane_1"], [2, "lane_2"]] as const;

function additionsOnPiece(at: number, { flow_direction, ...lanes }: BeltAddition): LineAddition[] {
    return [
        ...(flow_direction === undefined ? [] : [{ on: "belt" as const, at, field: "flow_direction" as const, value: flow_direction }]),
        ...LANES.flatMap(([lane, key]) => Object.entries(lanes[key] ?? {}).filter(([, value]) => value !== undefined)
            .map(([field, value]) => ({ on: "lane", at, lane, field, value }) as LineAddition)),
    ];
}

function sameValue(a: LineAddition["value"], b: LineAddition["value"]): boolean {
    if (isItemRef(a) || isItemRef(b)) return isItemRef(a) && isItemRef(b) && sameItem(a, b);
    return a === b;
}

const laneOf = (addition: LineAddition): 1 | 2 | undefined => addition.on === "lane" ? addition.lane : undefined;

export interface GatheredAdditions {
    /** One addition for each field that the pieces of a line agree on, at the first piece of the line; `tiles` state it */
    agreed: { addition: LineAddition; tiles: number[] }[];
    questions: BeltAdditionQuestion[];
    /** The additions on what is no piece of a belt */
    astray: LineAddition[];
}

export function gatherBeltAdditions(belts: NonNullable<LayoutBuild["additions"]>["belts"], { line_of_piece, belt_places }: Pick<Places, "line_of_piece" | "belt_places">): GatheredAdditions {
    const gathered: GatheredAdditions = { agreed: [], questions: [], astray: [] };
    const stated = new Map<string, { line: number; first: LineAddition; values: BeltAdditionQuestion["values"] }>();
    for (const addition of Object.entries(belts ?? {}).flatMap(([at, belt]) => additionsOnPiece(Number(at), belt)).sort((a, b) => a.at - b.at)) {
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
        else gathered.questions.push({ kind: "belt-addition", key, subject: { label: `Belt ${belt_places.get(line) ?? line}`, entity_number: line, ...(lane !== undefined && { lane }) },
            field: first.field, values });
    }
    return gathered;
}
