/** What the user states for an entity or a belt and the blueprint cannot hold */
import { MAX_BELT_STACK_SIZE } from "../../config/research-values";
import type { EnableControlOverrideConfig } from "../../config/schema-entities";
import type { EntityRecord } from "../../entities/record/all";
import { handValueOf } from "../../entities/record/hand-value";
import type { KindName } from "../../entities/record/kinds";
import { isRecord } from "../../entities/record/refusal";
import { lineOfPiece } from "./belt-changes";
import { appliedBeltStatements } from "./belt-statements";
import { PLACES, type StatedOfBelt, type StatedOfEntity, type StatedOfLane } from "./places";
import { fieldOf, isEmpty, recordsByNumber, standingOf, statementsIn, unchanged, withRecords, withStatements, type LayoutEdit } from "./records";
import { missingEntity, refused } from "./refusals";
import { withFields } from "./standing";
import { aboveZero, atLeast, contentsWithoutSlots, contentsBySlot, enableControl, anyItem, flowDirection, listOf, anyNumber, oneOf, orNull, wholeBetween, yesOrNo, type Taker } from "./takers";
import type { EditRefusal } from "./types";

/** A change of what is stated for an entity: `undefined` removes a field, any other value states it */
export type EntityAdditionPatch = { [Key in keyof StatedOfEntity]?: StatedOfEntity[Key] | undefined };

/** A change of what is stated for a belt: a lane's fields one by one, and `undefined` to remove a field or all of a lane */
export type BeltAdditionPatch = { [Key in keyof StatedOfBelt]?: StatedOfBelt[Key] | undefined };

type Field = keyof StatedOfEntity;

/** The kinds of entities that have each field, with what it takes there */
const TAKERS: Readonly<Record<Field, Readonly<Partial<Record<KindName, Taker>>>>> = {
    crafting_speed: { machine: aboveZero, "rocket-silo": aboveZero },
    productivity: { machine: atLeast(0), "rocket-silo": atLeast(0), drill: atLeast(0) },
    energy_consumption_bonus: { machine: atLeast(-80) },
    speed_bonus: { drill: anyNumber },
    enable_control: { inserter: enableControl, drill: enableControl },
    recipe: { machine: orNull(anyItem) },
    filters: { inserter: orNull(listOf(anyItem)), loader: orNull(listOf(anyItem)) },
    fuel: { machine: anyItem },
    ore: { drill: anyItem },
    front_end_supply: { inserter: oneOf("kept_fed", "moving", "drained") },
    contents: { vehicle: contentsBySlot, "rocket-silo": contentsWithoutSlots },
    remove_cargo: { "rocket-silo": yesOrNo },
    output_end: { "underground-belt": oneOf("drain", "shut") },
};

/** What to do about a value that the record cannot have */
const ADVICE: Readonly<Partial<Record<Field, string>>> = {
    crafting_speed: "Enter a crafting speed above zero.",
    productivity: "Enter a productivity of zero percent or more.",
    energy_consumption_bonus: "Enter an energy consumption that is lower by eighty percent at most.",
    contents: "Enter a whole number of items above zero, and a slot for each item in a vehicle.",
};

function problemOf(record: EntityRecord, field: Field, value: unknown): EditRefusal | undefined {
    const { entity_number, kind } = record;
    const taker = TAKERS[field][kind];
    if (taker === undefined) return refused("not-a-setting", [entity_number]);
    if (field === "recipe" && value !== null && "recipe" in record && record.recipe !== undefined) {
        return refused("not-a-setting", [entity_number], { reason: "A circuit sets the recipe of this machine, and the machine has one of its own too. Clear one of the two in the game and paste the build again." });
    }
    const taken = taker(value);
    if (taken === undefined) return refused("wrong-value", [entity_number], ADVICE[field] === undefined ? {} : { reason: ADVICE[field] });
    if (field === "enable_control" && kind === "drill" && handValueOf(taken as EnableControlOverrideConfig) !== undefined) {
        return refused("wrong-value", [entity_number], { reason: "A mining drill has no hand. Choose a value that is not about the hand of an inserter." });
    }
    return undefined;
}

function withStated(record: EntityRecord, field: Field, value: unknown): EntityRecord {
    const [outer, inner] = PLACES[field];
    if (inner === undefined) return withFields(record, { [outer]: value });
    const group = fieldOf(record, outer) ?? {};
    // the circuit still sets it, and `null` says that the user has not answered
    if (outer === "circuit_set") return group[inner] === undefined ? record : withFields(record, { circuit_set: { ...group, [inner]: value ?? null } });
    const stated = withFields({ ...group }, { [inner]: value });
    return withFields(record, { [outer]: isEmpty(stated) ? undefined : stated });
}

/** States or removes what the blueprint of these entities cannot hold */
export function setEntityAdditions(numbers: readonly number[], patch: EntityAdditionPatch): LayoutEdit {
    return build => {
        if (numbers.length === 0) return unchanged(build);
        const present = recordsByNumber(build);
        const missing = missingEntity(present, numbers);
        if (missing !== undefined) return missing;
        const fields = Object.entries(patch) as [Field, unknown][];
        if (fields.some(([field]) => !Object.hasOwn(PLACES, field))) return refused("not-a-setting", numbers);
        for (const field of ["recipe", "filters"] as const) {
            const held = patch[field] === undefined ? [] : numbers.filter(number => fieldOf(present.get(number)!, "circuit_set")?.[field] === undefined);
            if (held.length > 0) return refused("not-a-setting", held, { reason: "No circuit sets this, so it is a setting of the blueprint." });
        }
        const changed = withRecords(build, numbers, given => {
            let record = given;
            for (const [field, value] of fields) {
                const problem = value === undefined ? undefined : problemOf(record, field, value);
                if (problem !== undefined) return problem;
                record = withStated(record, field, value === undefined ? undefined : TAKERS[field][record.kind]!(value));
            }
            return record;
        });
        return "kind" in changed ? changed : { ...unchanged(build), build: changed };
    };
}

type LaneField = keyof StatedOfLane;

const LANE_TAKERS: Readonly<Record<LaneField, Taker>> = {
    item: orNull(anyItem),
    supply_rate: aboveZero,
    lane_end: oneOf("dead_end", "infinite", "unknown"),
    sharing: oneOf("shared", "per_copy"),
    stack_size: wholeBetween(1, MAX_BELT_STACK_SIZE),
    export_rate: aboveZero,
};

const LANE_ADVICE: Readonly<Partial<Record<LaneField, string>>> = {
    supply_rate: "Enter a supply rate above zero.",
    export_rate: "Enter a secondary setpoint above zero.",
    stack_size: "Enter a whole number from one to four.",
};

/** Validates a belt addition patch and returns the checked patch with normalized values, or a refusal */
function checkedBeltPatch(piece: number, patch: BeltAdditionPatch): BeltAdditionPatch | EditRefusal {
    const checked: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(patch)) {
        if (key === "flow_direction") {
            if (value === undefined) {
                checked[key] = undefined;
                continue;
            }
            const taken = flowDirection(value);
            if (taken === undefined) return refused("wrong-value", [piece], { reason: "Choose north, east, south or west." });
            checked[key] = taken;
        } else if (key === "lane_1" || key === "lane_2") {
            if (value === undefined) {
                checked[key] = undefined;
                continue;
            }
            if (!isRecord(value)) return refused("wrong-value", [piece]);
            const lane: Record<string, unknown> = {};
            for (const [field, one] of Object.entries(value)) {
                if (!Object.hasOwn(LANE_TAKERS, field)) return refused("not-a-setting", [piece]);
                if (one === undefined) {
                    lane[field] = undefined;
                    continue;
                }
                const taken = LANE_TAKERS[field as LaneField](one);
                if (taken === undefined) return refused("wrong-value", [piece], LANE_ADVICE[field as LaneField] === undefined ? {} : { reason: LANE_ADVICE[field as LaneField] });
                lane[field] = taken;
            }
            checked[key] = lane;
        } else {
            return refused("not-a-setting", [piece]);
        }
    }
    return checked as BeltAdditionPatch;
}

/** States what is for a belt on one piece (keeping an agreed single holder when `keep_holder` is true), or removes it from the whole belt */
export function setBeltAdditions(piece: number, patch: BeltAdditionPatch, options?: { keep_holder?: boolean }): LayoutEdit {
    return (build, data) => {
        const found = lineOfPiece(recordsByNumber(build), build.entities.map(standingOf), data, piece);
        if ("kind" in found) return found;
        const checked = checkedBeltPatch(piece, patch);
        if ("kind" in checked) return checked;
        const statements = appliedBeltStatements(statementsIn(build.entities), new Set(found.line), piece, checked, options);
        return { ...unchanged(build), build: { ...build, entities: withStatements(build.entities, statements) } };
    };
}
