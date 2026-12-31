/** What the user states for an entity and the blueprint cannot hold */
import type { EnableControlOverrideConfig } from "../../config/schema-entities";
import type { EntityRecord } from "../../entities/record/all";
import { handValueOf } from "../../entities/record/hand-value";
import type { KindName } from "../../entities/record/kinds";
import { PLACES, type StatedOfEntity } from "./places";
import { fieldOf, isEmpty, recordsByNumber, unchanged, withRecords, type LayoutEdit } from "./records";
import { missingEntity, refused } from "./refusals";
import { withFields } from "./standing";
import { aboveZero, atLeast, contentsWithoutSlots, contentsBySlot, enableControl, anyItem, listOf, anyNumber, oneOf, yesOrNo, type Taker } from "./takers";
import type { EditRefusal } from "./types";

/** A change of what is stated for an entity: `undefined` removes a field, any other value states it */
export type EntityAdditionPatch = { [Key in keyof StatedOfEntity]?: StatedOfEntity[Key] | undefined };

type Field = keyof StatedOfEntity;

/** What the user answers for a circuit, or `null` for no answer */
const answer = (taker: Taker): Taker => value => value === null ? null : taker(value);

/** The kinds of entities that have each field, with what it takes there */
const TAKERS: Readonly<Record<Field, Readonly<Partial<Record<KindName, Taker>>>>> = {
    crafting_speed: { machine: aboveZero, "rocket-silo": aboveZero },
    productivity: { machine: atLeast(0), "rocket-silo": atLeast(0), drill: atLeast(0) },
    energy_consumption_bonus: { machine: atLeast(-80) },
    speed_bonus: { drill: anyNumber },
    enable_control: { inserter: enableControl, drill: enableControl },
    recipe: { machine: answer(anyItem) },
    filters: { inserter: answer(listOf(anyItem)), loader: answer(listOf(anyItem)) },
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
