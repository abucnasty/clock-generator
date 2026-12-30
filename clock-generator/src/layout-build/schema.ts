/**
 * The schema of a build that is saved as its blueprint and what the user added (docs/maintainer/layout-build-format.md).
 * The values have the shape that they have in a configuration, by the schemas of the configuration. Unlike those, this one
 * refuses each field that it does not know, at every depth but inside `blueprint`: `layoutBuildOf` is the way in.
 */
import { z } from "zod";
import { BeltFlowDirectionConfigSchema, ConfigOverridesSchema, ExportBeltLaneConfigSchema, ItemCountConfigSchema, RocketSiloConfigSchema, SlotContentConfigSchema } from "../config/schema";
import { EnableControlOverrideConfigSchema, ItemRefSchema, MachineConfigurationSchema, MapPositionSchema, MiningDrillConfigSchema, RecipeRefSchema, TargetProductionRateConfigSchema } from "../config/schema-entities";
import { FrontEndSupplySchema } from "../config/pickup-capture";
import { ResearchBlockSchema } from "../config/research-block";
import { exceedsRatePrecision, RATE_PRECISION_ERROR } from "../config/setpoint-rate";
import { strictObject } from "../config/zod-issues";
import { OUTPUT_END_ANSWERS } from "../import/outcome";
import { LAYOUT_BUILD_FORMAT, layoutBuildFormatMessage, layoutBuildFormatProblem } from "./format";
import { HIGHEST_ROW_NUMBER } from "./numbers";

export const PART_COPIES_ERROR = "The number of copies must be a whole number, 1 or more: a build with a smaller last copy is pasted whole as one build.";

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** A key that is the `entity_number` of an entity of the blueprint, as JSON writes a number */
const entity_key = z.string().refine(key => Number.isSafeInteger(Number(key)) && String(Number(key)) === key, "Use the number of an entity of the blueprint.");
const byEntity = <Value extends z.ZodType>(value: Value) => z.record(entity_key, value);

const machine = MachineConfigurationSchema.out.shape;
const setpoint = TargetProductionRateConfigSchema.shape;
const research = ResearchBlockSchema.shape;
const overrides = ConfigOverridesSchema.out.shape;
const lane = ExportBeltLaneConfigSchema.shape;

const EntityAdditionSchema = strictObject({
    crafting_speed: machine.crafting_speed,
    productivity: machine.productivity,
    energy_consumption_bonus: machine.energy_consumption_bonus,
    fuel: ItemRefSchema,
    recipe: RecipeRefSchema,
    filters: z.array(ItemRefSchema),
    enable_control: EnableControlOverrideConfigSchema,
    front_end_supply: FrontEndSupplySchema,
    ore: ItemRefSchema,
    speed_bonus: MiningDrillConfigSchema.shape.speed_bonus,
    // a list by slot for a car, tank or cargo wagon, and one without slots for a rocket silo
    contents: z.union([z.array(SlotContentConfigSchema), z.array(ItemCountConfigSchema)]),
    remove_cargo: RocketSiloConfigSchema.shape.remove_cargo,
    output_end: z.enum(OUTPUT_END_ANSWERS),
}).partial();
export type EntityAddition = z.infer<typeof EntityAdditionSchema>;

const LaneAdditionSchema = strictObject({
    item: ItemRefSchema.nullable(),
    supply_rate: lane.supply_rate,
    lane_end: z.enum(["dead_end", "infinite", "unknown"]),
    sharing: lane.sharing,
    stack_size: lane.stack_size,
    export_rate: lane.consumption_per_second,
}).partial();
export type LaneAddition = z.infer<typeof LaneAdditionSchema>;

const BeltAdditionSchema = strictObject({
    flow_direction: BeltFlowDirectionConfigSchema,
    lane_1: LaneAdditionSchema,
    lane_2: LaneAdditionSchema,
}).partial();
export type BeltAddition = z.infer<typeof BeltAdditionSchema>;

/** What a circuit of the pasted blueprint set on an entity (circuits.ts) */
export const CIRCUIT_KINDS = ["recipe", "filters", "requests", "enabled"] as const;
export type CircuitKind = (typeof CIRCUIT_KINDS)[number];

const row_numbers = byEntity(z.number().int().positive().max(HIGHEST_ROW_NUMBER));

const LayoutBuildSchema = strictObject({
    format: z.literal(LAYOUT_BUILD_FORMAT),
    name: z.string().optional(),
    /** The object that a blueprint string holds under `blueprint`, without circuits. The import reads it; nothing here does. */
    blueprint: z.custom<Record<string, unknown>>(isRecord),
    setpoint: strictObject({
        item: ItemRefSchema.nullable(),
        items_per_second: setpoint.items_per_second,
        copies: z.number().refine(copies => Number.isSafeInteger(copies) && copies >= 1, PART_COPIES_ERROR),
        copy_offset: MapPositionSchema.optional(),
        counts: setpoint.counts,
    }).superRefine(({ items_per_second, copies }, context) => {
        if (exceedsRatePrecision(items_per_second, copies)) context.addIssue({ code: "custom", path: ["items_per_second"], message: RATE_PRECISION_ERROR });
    }),
    research: strictObject({ profile: research.profile, template: research.template, bonuses: research.bonuses }),
    advanced: strictObject({
        terminal_swing_count: overrides.terminal_swing_count,
        search_for_fewer_wake_ups: overrides.search_for_fewer_wake_ups,
        judged_start: overrides.judged_start,
    }).optional(),
    section: strictObject({ entities: z.array(z.number().int()), product: ItemRefSchema }).partial().optional(),
    additions: strictObject({ entities: byEntity(EntityAdditionSchema), belts: byEntity(BeltAdditionSchema) }).partial().optional(),
    circuit_set: byEntity(z.array(z.enum(CIRCUIT_KINDS))).optional(),
    numbers: strictObject({ machines: row_numbers, drills: row_numbers, inserters: row_numbers, belts: row_numbers, chests: row_numbers }).partial().optional(),
});
export type LayoutBuild = z.infer<typeof LayoutBuildSchema>;

/** Why data is no build of this format: one plain sentence, and the field where it is about one */
export interface LayoutBuildRefusal { kind: "refused"; reason: string; path?: string }

/** The path of the first field of `raw` that the parsed value does not have: a schema of the configuration drops what it does not know */
function droppedField(raw: unknown, parsed: unknown, path: readonly PropertyKey[] = []): readonly PropertyKey[] | undefined {
    if (Array.isArray(raw) && Array.isArray(parsed)) {
        for (const [index, value] of raw.entries()) {
            const dropped = droppedField(value, parsed[index], [...path, index]);
            if (dropped !== undefined) return dropped;
        }
        return undefined;
    }
    if (!isRecord(raw) || !isRecord(parsed)) return undefined;
    for (const [key, value] of Object.entries(raw)) {
        // the blueprint is not ours: it is kept as it is
        if (path.length === 0 && key === "blueprint") continue;
        const at = [...path, key];
        const dropped = Object.prototype.hasOwnProperty.call(parsed, key) ? droppedField(value, parsed[key], at) : at;
        if (dropped !== undefined) return dropped;
    }
    return undefined;
}

const refusal = (path: readonly PropertyKey[], reasonOf: (field: string) => string): LayoutBuildRefusal => {
    const field = path.map(String).join(".");
    return { kind: "refused", reason: reasonOf(field), path: field };
};
const unknownField = (path: readonly PropertyKey[]) => refusal(path, field => `The build has a field that this version does not know: ${field}.`);

function valueAt(value: unknown, path: readonly PropertyKey[]): unknown {
    return path.reduce<unknown>((at, key) => typeof at === "object" && at !== null ? (at as Record<PropertyKey, unknown>)[key] : undefined, value);
}

function refusalOfIssue(value: unknown, issue: z.core.$ZodIssue): LayoutBuildRefusal {
    if (issue.code === "unrecognized_keys") return unknownField([...issue.path, issue.keys[0]]);
    if (issue.code === "custom" && [PART_COPIES_ERROR, RATE_PRECISION_ERROR].includes(issue.message)) return refusal(issue.path, () => issue.message);
    return refusal(issue.path, field => valueAt(value, issue.path) === undefined ? `The build does not have the field ${field}.`
        : `The field ${field} has a wrong value.`);
}

/** The build that this data is, by its shape alone, or why it is none. Whether its numbers are in the blueprint is for the reader. */
export function layoutBuildOf(value: unknown): { kind: "shaped"; build: LayoutBuild } | LayoutBuildRefusal {
    if (!isRecord(value)) return { kind: "refused", reason: "This is not a build." };
    const format = layoutBuildFormatProblem(value);
    if (format !== null) return refusal(["format"], () => layoutBuildFormatMessage(format));
    const { success, data: build, error } = LayoutBuildSchema.safeParse(value);
    if (!success) return refusalOfIssue(value, error.issues[0]);
    const dropped = droppedField(value, build);
    return dropped === undefined ? { kind: "shaped", build } : unknownField(dropped);
}
