/**
 * One resolved build result, partial or ready, and the one list of stated values with each statement's state
 * (used, unused, waiting) and calculated value from the same single read.
 */
import type { StatedOfBelt, StatedOfEntity, StatedOfLane } from "../build/edits/places";
import type { Config } from "../config/schema";
import type { ItemRef } from "../data/item-ref";
import { byNumber } from "../import/assemble-data";
import {
    isBlockingQuestion,
    type ImportBuild,
    type ImportNumbers,
    type ImportQuestion,
    type RequesterBlocker,
    type SiloBlocker,
    type StatedContradiction,
} from "../import/outcome";
import { NO_CALCULATED, type AssemblyMarks, type CalculatedValue, type StatedMark, type StatedValueState } from "../import/stated-marks";

export type StatedEntityField = keyof StatedOfEntity;
export type StatedLaneField = keyof StatedOfLane;
export type StatedField = StatedEntityField | "override_stack_size" | StatedLaneField | "flow_direction";
export type BeltField = StatedLaneField | "flow_direction";
export type BeltValue = StatedOfLane[StatedLaneField] | StatedOfBelt["flow_direction"];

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
    values: { value: BeltValue; tiles: number[] }[];
}

/**
 * One stated value of the build, appearing once in `stated`:
 * - `entity_number` is the entity (or belt tile) that carries the statement.
 * - `line` is the belt line's first piece (`LayoutLine.first`) for a belt or lane statement on a belt line (absent when astray).
 * - `lane` is `1 | 2` for a lane statement.
 * - `state`: `"used"`, `"unused"`, or `"waiting"` (waits for an open question or belt conflict).
 * - `calculated`: `{ kind: "calculated", value }` where `value: null` means the import states nothing here, or
 *   `{ kind: "none" }` where no calculated value is known (flows, contents, circuit answers, blocking questions,
 *   belt conflicts, unused statements, or `lane_end` while an agreed `export_rate` is in force on the same lane).
 *   For a belt or lane field, one statement is the whole belt line's field, so when known each tile of that line
 *   carries the calculated value obtained when the field is cleared on the line.
 */
export type StatedValue =
    | { [Field in StatedEntityField]-?: {
        entity_number: number;
        field: Field;
        value: StatedOfEntity[Field];
        state: StatedValueState;
        calculated: CalculatedValue<StatedOfEntity[Field]>;
    } }[StatedEntityField]
    | {
        entity_number: number;
        field: "override_stack_size";
        value: number;
        state: StatedValueState;
        calculated: CalculatedValue<number>;
    }
    | {
        entity_number: number;
        line?: number;
        field: "flow_direction";
        value: StatedOfBelt["flow_direction"];
        state: StatedValueState;
        calculated: CalculatedValue<StatedOfBelt["flow_direction"]>;
    }
    | { [Field in StatedLaneField]-?: {
        entity_number: number;
        line?: number;
        lane: 1 | 2;
        field: Field;
        value: StatedOfLane[Field];
        state: StatedValueState;
        calculated: CalculatedValue<StatedOfLane[Field]>;
    } }[StatedLaneField];

/** An addition that has no effect, derived from `stated` (`state === "unused"`). */
export interface UnusedAddition {
    entity_number: number;
    field: StatedField;
    lane?: 1 | 2;
}

/** One item keeping a partial resolved build from producing a configuration for the planner. */
export type ReadMissing =
    | { kind: "setpoint-item" }
    | { kind: "question"; key: string; question: ImportQuestion }
    | { kind: "belt-conflict"; key: string; question: BeltAdditionQuestion }
    | { kind: "missing-circuit-recipe"; entity_number: number }
    | { kind: "requester-blocker"; blocker: RequesterBlocker }
    | { kind: "silo-blocker"; blocker: SiloBlocker }
    | { kind: "paste-cause"; cause: ImportBuild["paste_causes"][number] }
    | { kind: "stated-contradiction"; contradiction: StatedContradiction };

export interface ResolvedResultCommon {
    kind: "read";
    build: ImportBuild;
    questions: (ImportQuestion | BeltAdditionQuestion)[];
    numbers: ImportNumbers;
    /** Every stated value of the build once, with its state and (for an override) its calculated value. */
    stated: StatedValue[];
    /** Derived from `stated` (`state === "unused"`), kept for callers until they read `stated` directly. */
    unused: UnusedAddition[];
}

/** A complete build with a configuration ready for the planner. */
export interface ReadyResult extends ResolvedResultCommon {
    status: "ready";
    config: Config;
}

/** An incomplete build: names what is missing and carries no configuration, so it cannot be handed to the planner. */
export interface PartialResult extends ResolvedResultCommon {
    status: "partial";
    missing: ReadMissing[];
}

/** One stated item collected from a build's records before resolution merges its state. */
export type StatedInput =
    | { on: "entity"; at: number; field: StatedEntityField; value: StatedOfEntity[StatedEntityField] }
    | { on: "belt"; at: number; field: "flow_direction"; value: StatedOfBelt["flow_direction"] }
    | { on: "lane"; at: number; lane: 1 | 2; field: StatedLaneField; value: StatedOfLane[StatedLaneField] };

export interface StatedInputsForResult {
    entities: readonly Extract<StatedInput, { on: "entity" }>[];
    agreed_belts: readonly { addition: Exclude<StatedInput, { on: "entity" }>; tiles: readonly number[] }[];
    conflicts: readonly BeltAdditionQuestion[];
    astray_belts: readonly Exclude<StatedInput, { on: "entity" }>[];
    unused_loader_filters: readonly { entity_number: number; value: StatedOfEntity["filters"] }[];
    inserter_hands?: readonly { entity_number: number; value: number }[];
}

export interface MergeMarksContext {
    build: ImportBuild;
    chosen_marks: AssemblyMarks;
    whole_marks: AssemblyMarks;
    used_circuit_recipes: ReadonlySet<number>;
}

const UNUSED_MARK: StatedMark = { state: "unused", calculated: NO_CALCULATED };

const FIELD_ORDER: Readonly<Record<StatedField, number>> = {
    crafting_speed: 0,
    productivity: 1,
    energy_consumption_bonus: 2,
    speed_bonus: 3,
    enable_control: 4,
    recipe: 5,
    filters: 6,
    override_stack_size: 7,
    fuel: 8,
    ore: 9,
    front_end_supply: 10,
    contents: 11,
    remove_cargo: 12,
    output_end: 13,
    flow_direction: 14,
    item: 15,
    supply_rate: 16,
    lane_end: 17,
    sharing: 18,
    stack_size: 19,
    export_rate: 20,
};

function entityMarkOf(
    { build, chosen_marks, whole_marks, used_circuit_recipes }: MergeMarksContext,
    at: number,
    field: StatedEntityField | "override_stack_size",
    has_section: boolean,
    removed: ReadonlySet<number>,
): StatedMark {
    if (field === "recipe") return used_circuit_recipes.has(at) ? { state: "used", calculated: NO_CALCULATED } : UNUSED_MARK;
    if (field === "output_end") {
        const chosen_mark = chosen_marks.entity.get(`${at}:output_end`);
        if (chosen_mark !== undefined) return chosen_mark;
        return has_section ? whole_marks.entity.get(`${at}:output_end`) ?? UNUSED_MARK : UNUSED_MARK;
    }
    const source = has_section && removed.has(at) ? whole_marks : chosen_marks;
    const mark = source.entity.get(`${at}:${field}`);
    if (build.stated_contradictions?.some(c => c.entity_number === at && c.field === field)) {
        return { state: "used", calculated: mark?.calculated ?? NO_CALCULATED };
    }
    return mark ?? UNUSED_MARK;
}

function beltMarkOf(
    { chosen_marks, whole_marks }: MergeMarksContext,
    line: number,
    has_section: boolean,
): StatedMark {
    const source = !has_section || chosen_marks.active_lines.has(line) ? chosen_marks : whole_marks;
    return source.belt.get(line) ?? UNUSED_MARK;
}

function laneMarkOf(
    { build, chosen_marks, whole_marks }: MergeMarksContext,
    line: number,
    lane: 1 | 2,
    field: StatedLaneField,
    has_section: boolean,
): StatedMark {
    const source = !has_section || chosen_marks.active_lines.has(line) ? chosen_marks : whole_marks;
    const mark = source.lane.get(`${line}:${lane}:${field}`);
    if (build.stated_contradictions?.some(c => c.entity_number === line && c.lane === lane && c.field === field)) {
        return { state: "used", calculated: mark?.calculated ?? NO_CALCULATED };
    }
    return mark ?? UNUSED_MARK;
}

/** Builds the single sorted list of stated values from the winning whole and chosen marks. */
export function statedValuesOf(ctx: MergeMarksContext, inputs: StatedInputsForResult): StatedValue[] {
    const has_section = ctx.build.whole !== null;
    const removed = new Set(ctx.build.removed_entities);
    const entries: StatedValue[] = [];

    for (const addition of inputs.entities) {
        const mark = entityMarkOf(ctx, addition.at, addition.field, has_section, removed);
        entries.push({
            entity_number: addition.at,
            field: addition.field,
            value: addition.value,
            state: mark.state,
            calculated: mark.calculated,
        } as StatedValue);
    }

    for (const { entity_number, value } of inputs.unused_loader_filters) {
        entries.push({
            entity_number,
            field: "filters",
            value,
            state: "unused",
            calculated: NO_CALCULATED,
        });
    }

    for (const { entity_number, value } of inputs.inserter_hands ?? []) {
        const mark = entityMarkOf(ctx, entity_number, "override_stack_size", has_section, removed);
        entries.push({
            entity_number,
            field: "override_stack_size",
            value,
            state: mark.state,
            calculated: mark.calculated as CalculatedValue<number>,
        });
    }

    for (const { addition, tiles } of inputs.agreed_belts) {
        if (addition.on === "belt") {
            const mark = beltMarkOf(ctx, addition.at, has_section);
            for (const tile of tiles) {
                entries.push({
                    entity_number: tile,
                    line: addition.at,
                    field: "flow_direction",
                    value: addition.value,
                    state: mark.state,
                    calculated: mark.calculated as CalculatedValue<StatedOfBelt["flow_direction"]>,
                });
            }
        } else {
            const mark = laneMarkOf(ctx, addition.at, addition.lane, addition.field, has_section);
            for (const tile of tiles) {
                entries.push({
                    entity_number: tile,
                    line: addition.at,
                    lane: addition.lane,
                    field: addition.field,
                    value: addition.value,
                    state: mark.state,
                    calculated: mark.calculated,
                } as StatedValue);
            }
        }
    }

    for (const conflict of inputs.conflicts) {
        const line = conflict.subject.entity_number;
        const lane = conflict.subject.lane;
        for (const { value, tiles } of conflict.values) {
            for (const tile of tiles) {
                if (conflict.field === "flow_direction") {
                    entries.push({
                        entity_number: tile,
                        line,
                        field: "flow_direction",
                        value: value as StatedOfBelt["flow_direction"],
                        state: "waiting",
                        calculated: NO_CALCULATED,
                    });
                } else {
                    entries.push({
                        entity_number: tile,
                        line,
                        lane: lane!,
                        field: conflict.field,
                        value,
                        state: "waiting",
                        calculated: NO_CALCULATED,
                    } as StatedValue);
                }
            }
        }
    }

    for (const addition of inputs.astray_belts) {
        if (addition.on === "belt") {
            entries.push({
                entity_number: addition.at,
                field: "flow_direction",
                value: addition.value,
                state: "unused",
                calculated: NO_CALCULATED,
            });
        } else {
            entries.push({
                entity_number: addition.at,
                lane: addition.lane,
                field: addition.field,
                value: addition.value,
                state: "unused",
                calculated: NO_CALCULATED,
            } as StatedValue);
        }
    }

    return entries.sort((a, b) =>
        byNumber(a.entity_number, b.entity_number)
        || (("lane" in a ? a.lane : 0) - ("lane" in b ? b.lane : 0))
        || (FIELD_ORDER[a.field] - FIELD_ORDER[b.field]));
}

/** Derives the legacy `unused` list directly from `stated`. Blueprint-only fields (`override_stack_size`) are excluded to match prior `unused` semantics. */
export function unusedOfStated(stated: readonly StatedValue[]): UnusedAddition[] {
    return stated
        .filter(entry => entry.state === "unused" && entry.field !== "override_stack_size")
        .map(entry => ({
            entity_number: entry.entity_number,
            field: entry.field,
            ...("lane" in entry && { lane: entry.lane }),
        }));
}

/** Everything that keeps a resolved build partial; empty if and only if the build is ready for the planner. */
export function missingOf(
    build: ImportBuild,
    questions: readonly (ImportQuestion | BeltAdditionQuestion)[],
    setpoint_item: ItemRef | null,
): ReadMissing[] {
    const missing: ReadMissing[] = [];
    if (setpoint_item === null) missing.push({ kind: "setpoint-item" });
    for (const question of questions) {
        if (question.kind === "belt-addition") missing.push({ kind: "belt-conflict", key: question.key, question });
        else if (isBlockingQuestion(question)) missing.push({ kind: "question", key: question.key, question });
    }
    for (const entity_number of build.missing_circuit_recipes ?? []) missing.push({ kind: "missing-circuit-recipe", entity_number });
    for (const blocker of build.requester_blockers ?? []) missing.push({ kind: "requester-blocker", blocker });
    for (const blocker of build.silo_blockers ?? []) missing.push({ kind: "silo-blocker", blocker });
    for (const cause of build.paste_causes) missing.push({ kind: "paste-cause", cause });
    for (const contradiction of build.stated_contradictions ?? []) missing.push({ kind: "stated-contradiction", contradiction });
    return missing;
}

/** Whether a paste answer (or circuit recipe/filter) was used in the resolved build (chosen section or whole paste). */
export function isPasteAnswerUsed(ctx: MergeMarksContext, addition: StatedInput): boolean {
    const has_section = ctx.build.whole !== null;
    const views = has_section ? [ctx.chosen_marks, ctx.whole_marks] : [ctx.chosen_marks];
    if (addition.on === "lane" && addition.field !== "item") {
        const key = `${addition.at}:${addition.lane}:${addition.field}`;
        const marks = !has_section || ctx.chosen_marks.active_lines.has(addition.at) ? ctx.chosen_marks : ctx.whole_marks;
        return marks.paste_lane_answers.has(key);
    }
    if (addition.on === "entity") {
        if (addition.field === "recipe") return ctx.used_circuit_recipes.has(addition.at);
        const key = `${addition.at}:${addition.field}`;
        return views.some(marks => marks.entity.get(key)?.state === "used")
            || (ctx.build.stated_contradictions?.some(c => c.entity_number === addition.at && c.field === addition.field) ?? false);
    }
    if (addition.on === "belt") {
        return views.some(marks => marks.belt.get(addition.at)?.state === "used");
    }
    const key = `${addition.at}:${addition.lane}:${addition.field}`;
    return views.some(marks => {
        const state = marks.lane.get(key)?.state;
        return state === "used" || state === "waiting";
    }) || (ctx.build.stated_contradictions?.some(c => c.entity_number === addition.at && c.lane === addition.lane && c.field === addition.field) ?? false);
}
