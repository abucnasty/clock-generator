/** The head of a saved build: all of it but the entities. It is checked by itself first, and against the entities when their records are read. */
import { z } from "zod";
import { BLUEPRINT_LISTS, BLUEPRINT_VERSION, CIRCUIT_WIRE_ERROR, misplacedKeyOfHead } from "../blueprint-io/blueprint";
import { keepReferences } from "../blueprint-io/references";
import { ResearchBlockSchema } from "../config/research-block";
import { ConfigOverridesSchema } from "../config/schema";
import { MapPositionSchema, TargetProductionRateConfigSchema } from "../config/schema-entities";
import { exceedsRatePrecision, RATE_PRECISION_ERROR } from "../config/setpoint-rate";
import { strictObject } from "../config/zod-issues";
import { BlueprintRestSchema } from "../entities/record/fields";
import { droppedField, isRecord, refusal, refusalOfIssue, unknownField, type FieldPath, type Refusal } from "../entities/record/refusal";
import { StatedItemSchema } from "../entities/record/stated";
import { buildFormatOf } from "./format";
import { misplacedReason } from "./read-record";

const COPIES_ERROR = "The number of copies must be a whole number, 1 or more: a build with a smaller last copy is pasted whole as one build.";

const { items_per_second, counts } = TargetProductionRateConfigSchema.shape;
const { profile, template, bonuses } = ResearchBlockSchema.shape;
const { terminal_swing_count, search_for_fewer_wake_ups, judged_start } = ConfigOverridesSchema.out.shape;
const { tiles, wires, stock_connections, schedules } = BLUEPRINT_LISTS;

const HeadSchema = strictObject({
    name: z.string().optional(),
    setpoint: strictObject({
        item: StatedItemSchema.nullable(),
        items_per_second,
        copies: z.number().refine(copies => Number.isSafeInteger(copies) && copies >= 1, COPIES_ERROR),
        copy_offset: MapPositionSchema.optional(),
        counts,
    }).superRefine(({ items_per_second, copies }, context) => {
        if (exceedsRatePrecision(items_per_second, copies)) context.addIssue({ code: "custom", path: ["items_per_second"], message: RATE_PRECISION_ERROR });
    }),
    research: strictObject({ profile, template, bonuses }),
    /** A configuration has the first one as `overrides.terminal_swing_count` */
    advanced: strictObject({ setpoint_swing_count: terminal_swing_count, search_for_fewer_wake_ups, judged_start }).optional(),
    /** The part of the build that gets clocks */
    section: strictObject({ entities: z.array(z.number().int()), product: StatedItemSchema }).partial().optional(),
    tiles: tiles.schema.optional(),
    wires: wires.schema.optional(),
    stock_connections: stock_connections.schema.optional(),
    schedules: schedules.schema.optional(),
    blueprint_version: BLUEPRINT_VERSION.schema.optional(),
    blueprint_rest: BlueprintRestSchema.optional(),
});
export type BuildHead = z.output<typeof HeadSchema>;

/** The head of a saved build, and its entities as they stand there, each for `readRecord`; or why the data is no build */
export function readHead(build: unknown): { kind: "head"; head: BuildHead; entities: unknown[] } | Refusal {
    const format = buildFormatOf(build);
    if (format.kind === "refused") return refusal(["format"], () => format.reason);
    if (format.kind === "configuration" || !isRecord(build)) return { kind: "refused", reason: "This is a configuration, not a build that is saved with its entities." };
    const { format: _format, entities, ...value } = build;
    const { success, data: head, error } = HeadSchema.safeParse(value);
    if (!success) return refusalOfIssue(value, error.issues[0], [COPIES_ERROR, RATE_PRECISION_ERROR, CIRCUIT_WIRE_ERROR]);
    const dropped = droppedField(value, head);
    if (dropped !== undefined) return unknownField(dropped);
    const misplaced = misplacedKeyOfHead(head);
    if (misplaced !== undefined) return refusal(misplaced, misplacedReason);
    if (!Array.isArray(entities)) return refusal(["entities"], field => entities === undefined ? `The build does not have the field ${field}.` : `The field ${field} has a wrong value.`);
    return { kind: "head", head, entities };
}

/** Why the head and these entities are not one build: two entities have the same number, or the head names an entity that is not there */
export function referenceProblemOf(head: BuildHead, entities: readonly { entity_number: number }[]): Refusal | undefined {
    const numbers = new Set<number>();
    for (const [index, { entity_number }] of entities.entries()) {
        if (numbers.has(entity_number)) return refusal(["entities", index, "entity_number"], () => `The build has more than one entity with the number ${entity_number}.`);
        numbers.add(entity_number);
    }
    const in_section = (head.section?.entities ?? []).map((value, index): { path: FieldPath; value: unknown } => ({ path: ["section", "entities", index], value }));
    const missing = [...keepReferences(head, entity_number => numbers.has(entity_number)).missing, ...in_section].find(({ value }) => !numbers.has(value as number));
    return missing && refusal(missing.path, field => `The field ${field} names entity ${missing.value}, and the build has no entity with this number.`);
}
