/**
 * What the fields of a record take, without zod: the page's main thread edits a build and loads no schema. A taker gives the
 * value as the record has it, and `undefined` for one that the record cannot have. takers.test.ts holds each of them against
 * the schema of its record, so that no edit makes a build that does not open again.
 */
import { ComparisonOperator, EnableControlMode, EntityReference, RuleOperator, ValueReferenceType } from "../../common/enable-control-types";
import type { ValueReference } from "../../config/schema-entities";
import { isItemQuality } from "../../data/item-ref";
import { isRecord } from "../../entities/record/refusal";

export type Taker = (value: unknown) => unknown;
type Takers = Readonly<Record<string, Taker>>;

const when = (fits: (value: unknown) => boolean): Taker => value => fits(value) ? value : undefined;
export const oneOf = (...values: readonly unknown[]): Taker => when(value => values.includes(value));
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

export const anyText = when(value => typeof value === "string");
export const yesOrNo = when(value => typeof value === "boolean");
export const anyNumber = when(isNumber);
export const aboveZero = when(value => isNumber(value) && value > 0);
export const atLeast = (least: number): Taker => when(value => isNumber(value) && value >= least);
export const wholeFrom = (least: number): Taker => when(value => Number.isSafeInteger(value) && (value as number) >= least);
export const wholeBetween = (least: number, most: number): Taker => when(value => Number.isSafeInteger(value) && (value as number) >= least && (value as number) <= most);
export const orNull = (taker: Taker): Taker => value => value === null ? null : taker(value);
export const flowDirection = oneOf(0, 4, 8, 12);

export const listOf = (row: Taker, least = 0): Taker => value => {
    if (!Array.isArray(value) || value.length < least) return undefined;
    const rows = value.map(row);
    return rows.includes(undefined) ? undefined : rows;
};

/** The fields that the takers know, or nothing where one is wrong or a needed one is left out. `others` are all other keys. */
function takenFields(value: Readonly<Record<string, unknown>>, needed: Takers, stated: Takers): { own: Record<string, unknown>; others: [string, unknown][] } | undefined {
    const takers = { ...needed, ...stated };
    const given = Object.entries(value).filter(([, one]) => one !== undefined);
    const own = given.filter(([key]) => Object.hasOwn(takers, key)).map(([key, one]) => [key, takers[key](one)] as const);
    if (own.some(([, one]) => one === undefined) || Object.keys(needed).some(key => value[key] === undefined)) return undefined;
    return { own: Object.fromEntries(own), others: given.filter(([key]) => !Object.hasOwn(takers, key)) };
}

/** An object of the game. The keys that the record does not own go to its `blueprint_rest`, and an owned key that is there goes, since the value says all that counts. */
export const gameObject = (needed: Takers, stated: Takers): Taker => value => {
    if (!isRecord(value)) return undefined;
    const { blueprint_rest = {}, ...keys } = value;
    const taken = isRecord(blueprint_rest) ? takenFields(keys, needed, stated) : undefined;
    if (taken === undefined) return undefined;
    const rest = [...Object.entries(blueprint_rest as object).filter(([key]) => !Object.hasOwn(needed, key) && !Object.hasOwn(stated, key)), ...taken.others];
    return { ...taken.own, ...(rest.length > 0 && { blueprint_rest: Object.fromEntries(rest) }) };
};

/** An object that the user states: it has no other key */
const statedObject = (needed: Takers, stated: Takers = {}): Taker => value => {
    const taken = isRecord(value) ? takenFields(value, needed, stated) : undefined;
    return taken === undefined || taken.others.length > 0 ? undefined : taken.own;
};

const itemReference = statedObject({ name: when(value => typeof value === "string" && value !== "" && !value.includes("/")), quality: when(isItemQuality) });
/** An item or a recipe. A record always has its quality, and one that is left out is the normal one. */
export const anyItem: Taker = value => itemReference(isRecord(value) ? { ...value, quality: value.quality ?? "normal" } : value);

export const contentsBySlot = listOf(statedObject({ slot: wholeFrom(1), item: anyItem, count: wholeFrom(1) }));
export const contentsWithoutSlots = listOf(statedObject({ item: anyItem, count: wholeFrom(1) }));

const eitherEnd = oneOf(...Object.values(EntityReference));
type Status = Extract<ValueReference, { type: "MACHINE_STATUS" }>["status"];
const STATUSES: Readonly<Record<Status, true>> = { INGREDIENT_SHORTAGE: true, WORKING: true, OUTPUT_FULL: true, NO_FUEL: true };
/** What each side of a condition has beside its `type` */
const SIDES: Readonly<Record<ValueReferenceType, [needed: Takers, stated?: Takers]>> = {
    CONSTANT: [{ value: anyNumber }],
    INVENTORY_ITEM: [{ entity: eitherEnd, item_name: anyItem }],
    AUTOMATED_INSERTION_LIMIT: [{ entity: eitherEnd, item_name: anyItem }],
    OUTPUT_BLOCK: [{ entity: eitherEnd }],
    CRAFTING_PROGRESS: [{ entity: eitherEnd }],
    BONUS_PROGRESS: [{ entity: eitherEnd }],
    HAND_QUANTITY: [{}, { item_name: anyItem }],
    MACHINE_STATUS: [{ entity: eitherEnd, status: oneOf(...Object.keys(STATUSES)) }],
    INSERTER_STACK_SIZE: [{}],
};

/** One of several objects, told apart by a key */
const byKey = (key: string, forms: Readonly<Record<string, [needed: Takers, stated?: Takers]>>): Taker => {
    const takers = new Map(Object.entries(forms).map(([name, [needed, stated]]) => [name, statedObject({ [key]: oneOf(name), ...needed }, stated)]));
    return value => isRecord(value) ? takers.get(value[key] as string)?.(value) : undefined;
};
const conditionSide = byKey("type", SIDES);
const conditionRule = statedObject({ left: conditionSide, operator: oneOf(...Object.values(ComparisonOperator)), right: conditionSide });
const anyRule: Taker = value => isRecord(value) && "rules" in value ? ruleSet(value) : conditionRule(value);
const ruleSet = statedObject({ operator: oneOf(...Object.values(RuleOperator)), rules: listOf(anyRule, 1) });

const windowFields = statedObject({ start: wholeFrom(0), end: wholeFrom(0) });
const swingWindow: Taker = value => {
    const taken = windowFields(value) as { start: number; end: number } | undefined;
    return taken?.end === 0 && taken.start !== 0 ? undefined : taken;
};

export const enableControl = byKey("mode", {
    AUTO: [{}],
    ALWAYS: [{}],
    CLOCKED: [{ ranges: listOf(swingWindow, 1) }, { window_cycle_ticks: wholeFrom(1), decider_build_order: wholeFrom(0), latency_ticks: wholeFrom(0) }],
    CONDITIONAL: [{ rule_set: ruleSet }, { latch: statedObject({ release: ruleSet }) }],
} satisfies Record<EnableControlMode, [Takers, Takers?]>);
