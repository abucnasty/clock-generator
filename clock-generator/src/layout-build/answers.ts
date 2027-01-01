/** The additions that answer a question of the import: each question kind has one place among the additions, read in both directions */
import { isItemRef, type ItemRef } from "../data/item-ref";
import { OUTPUT_END_ANSWERS, SHARING_ANSWERS, type ImportInputs, type QuestionKind } from "../import/outcome";
import type { EntityAddition, LaneAddition } from "./additions";
import type { StatedOfBelt } from "../build/edits/places";

/** An addition on its own. `at` is an entity number; for a `lane` it is a piece of the belt line, in an answer the first one. */
export type Addition =
    | { [Field in keyof EntityAddition]-?: { on: "entity"; at: number; field: Field; value: NonNullable<EntityAddition[Field]> } }[keyof EntityAddition]
    | { [Field in keyof LaneAddition]-?: { on: "lane"; at: number; lane: 1 | 2; field: Field; value: Exclude<LaneAddition[Field], undefined> } }[keyof LaneAddition]
    | { on: "belt"; at: number; field: "flow_direction"; value: StatedOfBelt["flow_direction"] };

/** `line`: one question for the two lanes of a line, which either lane answers */
type Place = { on: "entity"; field: keyof EntityAddition } | { on: "lane" | "line"; field: keyof LaneAddition };

const QUESTION_PLACES = {
    "drill-ore": { on: "entity", field: "ore" },
    "lane-item": { on: "lane", field: "item" },
    "lane-export": { on: "lane", field: "export_rate" },
    "lane-sharing": { on: "line", field: "sharing" },
    "output-end": { on: "entity", field: "output_end" },
} as const satisfies Record<QuestionKind, Place>;

/** With the supply of a cut's lane, which the import reads as an answer and asks no question for */
const PLACES: Readonly<Record<string, Place>> = { ...QUESTION_PLACES, "lane-supply": { on: "lane", field: "supply_rate" } };

/** The lane fields that a question is about: `sharing` for both lanes */
export function questionField(kind: QuestionKind): keyof LaneAddition | undefined {
    const place: Place = QUESTION_PLACES[kind];
    return place.on === "entity" ? undefined : place.field;
}

/** The value of an addition as the import reads an answer */
function answerOf(addition: Addition): ImportInputs["answers"][string] | undefined {
    switch (addition.field) {
        case "item":
        case "ore":
        case "output_end": return addition.value;
        case "supply_rate":
        case "export_rate": return String(addition.value);
        default: return undefined;
    }
}

/** What the additions state for a lane before the import calculates with it */
export function laneValuesOf(additions: readonly Addition[]): NonNullable<ImportInputs["lane_values"]> {
    const values: Record<string, NonNullable<ImportInputs["lane_values"]>[string]> = {};
    for (const addition of additions) {
        if (addition.on !== "lane") continue;
        const key = `${addition.at}:${addition.lane}`;
        values[key] = { ...values[key], [addition.field]: addition.value };
    }
    return values;
}

/** What the additions state for a belt line before the import calculates with it */
export function beltOverridesOf(additions: readonly Addition[]): NonNullable<ImportInputs["belt_overrides"]> {
    const values: Record<number, NonNullable<ImportInputs["belt_overrides"]>[number]> = {};
    for (const addition of additions) {
        if (addition.on !== "belt" || addition.field !== "flow_direction") continue;
        values[addition.at] = { ...values[addition.at], flow_direction: addition.value as 0 | 4 | 8 | 12 };
    }
    return values;
}

/** What the additions state for each drill before the import calculates with it. `productivity` is the total, including research. */
export function drillOverridesOf(additions: readonly Addition[]): NonNullable<ImportInputs["drill_overrides"]> {
    const values: Record<number, NonNullable<ImportInputs["drill_overrides"]>[number]> = {};
    for (const addition of additions) {
        if (addition.on !== "entity" || (addition.field !== "speed_bonus" && addition.field !== "productivity" && addition.field !== "enable_control")) continue;
        values[addition.at] = { ...values[addition.at], [addition.field]: addition.value };
    }
    return values;
}

/** What the additions state for each machine before the import calculates with it. `productivity` is the total, including research. */
export function machineOverridesOf(additions: readonly Addition[]): NonNullable<ImportInputs["machine_overrides"]> {
    const values: Record<number, NonNullable<ImportInputs["machine_overrides"]>[number]> = {};
    for (const addition of additions) {
        if (addition.on !== "entity" || (addition.field !== "crafting_speed" && addition.field !== "productivity" && addition.field !== "energy_consumption_bonus")) continue;
        values[addition.at] = { ...values[addition.at], [addition.field]: addition.value };
    }
    return values;
}

/** What the additions state as the fuel of each machine, by blueprint entity number. */
export function machineFuelsOf(additions: readonly Addition[]): NonNullable<ImportInputs["machine_fuels"]> {
    const values: Record<number, ItemRef> = {};
    for (const addition of additions) if (addition.on === "entity" && addition.field === "fuel") values[addition.at] = addition.value;
    return values;
}

/** What the additions state for each inserter before the import calculates with it. */
export function inserterOverridesOf(additions: readonly Addition[]): NonNullable<ImportInputs["inserter_overrides"]> {
    const values: Record<number, NonNullable<ImportInputs["inserter_overrides"]>[number]> = {};
    for (const addition of additions) {
        if (addition.on !== "entity" || (addition.field !== "enable_control" && addition.field !== "front_end_supply")) continue;
        values[addition.at] = { ...values[addition.at], [addition.field]: addition.value };
    }
    return values;
}

/** What the additions state for each vehicle or rocket silo before the import calculates with it. `productivity` is the total, including research. */
export function chestOverridesOf(additions: readonly Addition[]): NonNullable<ImportInputs["chest_overrides"]> {
    const values: Record<number, NonNullable<ImportInputs["chest_overrides"]>[number]> = {};
    for (const addition of additions) {
        if (addition.on !== "entity" || (addition.field !== "contents" && addition.field !== "crafting_speed" && addition.field !== "productivity" && addition.field !== "remove_cargo")) continue;
        values[addition.at] = { ...values[addition.at], [addition.field]: addition.value };
    }
    return values;
}

/** The answers that additions give. The sharing goes to the import by lane (`laneValuesOf`). */
export function answersOf(additions: readonly Addition[]): ImportInputs["answers"] {
    const answers: Record<string, ImportInputs["answers"][string]> = {};
    for (const [kind, { on, field }] of Object.entries(PLACES)) {
        for (const addition of on === "line" ? [] : additions) {
            if (addition.field !== field) continue;
            const answer = answerOf(addition);
            if (answer !== undefined) answers[addition.on === "lane" ? `${kind}:${addition.at}:${addition.lane}` : `${kind}:${addition.at}`] = answer;
        }
    }
    return answers;
}

/** The value of an answer as its field has it, undefined for one that the import takes no value from */
function valueOf(field: Place["field"], answer: ImportInputs["answers"][string]): unknown {
    if (answer === null || isItemRef(answer)) return field === "item" || (field === "ore" && answer !== null) ? answer : undefined;
    switch (field) {
        case "item":
        case "ore": return undefined;
        case "sharing": return SHARING_ANSWERS.find(value => value === answer);
        case "output_end": return OUTPUT_END_ANSWERS.find(value => value === answer);
        default: {
            const rate = Number(answer);
            return Number.isFinite(rate) && rate > 0 ? rate : undefined;
        }
    }
}

/** The additions of a paste's answers, on the first piece of each line; whether the import used an answer is for the caller */
export function additionsOf(answers: ImportInputs["answers"]): Addition[] {
    return Object.entries(answers).flatMap(([key, answer]): Addition[] => {
        const [kind, at, lane] = key.split(":");
        const place = Object.prototype.hasOwnProperty.call(PLACES, kind) ? PLACES[kind] : undefined;
        const value = place && valueOf(place.field, answer);
        if (place === undefined || value === undefined) return [];
        const lanes = place.on === "line" ? [1, 2] : place.on === "lane" ? [1, 2].filter(number => String(number) === lane) : [undefined];
        return lanes.map(lane => ({ on: lane === undefined ? "entity" : "lane", at: Number(at), ...(lane !== undefined && { lane }), field: place.field, value }) as Addition);
    });
}
