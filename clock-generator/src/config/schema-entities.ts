import { BELT_PICKUP_LAYOUTS } from '../common/belt-pickup-layout';
import { BETWEEN_FIELDS } from './between-fields';
import { BeltPickupCaptureSchema, FrontEndSupplySchema } from './pickup-capture';
import { sideLoadedPickupRefusal } from './errors';
import { exceedsRatePrecision, isRatePair, RATE_PRECISION_ERROR } from './setpoint-rate';
import { z } from 'zod';
import { MiningDrillType } from '../common/entity-types';
import { EnableControlMode, EntityReference, ComparisonOperator, ValueReferenceType, RuleOperator, TargetType } from '../common/enable-control-types';
import { MachineStatus } from '../state/entity-status';
import { COPIES_DECIMAL_ERROR, isShortDecimalCopies } from './copies-value';
import { strictObject } from './zod-issues';
import { ITEM_QUALITIES, type ItemQuality, type ItemRef, type RecipeRef } from '../data/item-ref';

// ============================================================================
// Machine Configuration
// ============================================================================

/**
 * Where an entity stands in the game, as the sidecar reads it (tile centres are at .5). Kept for tools: no engine
 * decision reads it, and copies of a build differ in it.
 */
export const MapPositionSchema = z.object({ x: z.number().describe("The x coordinate, in tiles."), y: z.number().describe("The y coordinate, in tiles.") });


/** The direction an entity faces, one of the game's 16 (0 north, 4 east, 8 south, 12 west). Kept for tools, as its position */
const DirectionSchema = z.number().int().min(0).max(15);


/** The number of the entity a row stands for in the blueprint of `pasted_build` (pasted-build.ts); no clock reads it */
export const EntityNumberSchema = z.number().int().positive();


/** The qualities of the game, for the fields that name one */
export const ItemQualitySchema = z.enum(ITEM_QUALITIES);

const MachineQualitySchema = ItemQualitySchema;


export const ItemRefSchema: z.ZodType<ItemRef, { name: string; quality?: ItemQuality }> = strictObject({
    name: z.string().min(1).regex(/^[^/]+$/, "Item name must not contain '/'.")
        .describe("The prototype name of the item or fluid in the game data, for example \"iron-plate\"."),
    quality: ItemQualitySchema.default("normal").describe("The quality of the item; \"normal\" when left out."),
});


export const RecipeRefSchema: z.ZodType<RecipeRef, { name: string; quality?: ItemQuality }> = strictObject({
    name: z.string().min(1).regex(/^[^/]+$/, "Recipe name must not contain '/'.")
        .describe("The prototype name of the recipe in the game data, for example \"iron-gear-wheel\". It cannot contain \"/\"."),
    quality: ItemQualitySchema.default("normal").describe("The quality of the recipe; \"normal\" when left out."),
});


/**
 * A machine of the build. What it is is its `prototype`, whose game data gives the rule it is simulated under (a furnace
 * holds a stack of its product, a biochamber burns nutrients, any other crafting machine stops at its overload
 * multiplier; `entities/machine/machine-rule.ts`). That rule is internal: no config field names or sets it.
 */
export const MachineConfigurationSchema = z.preprocess((input, ctx) => {
    if (typeof input === "object" && input !== null) {
        for (const key of ["recipe_quality", "use_recipe_quality"]) {
            if (Object.prototype.hasOwnProperty.call(input, key)) {
                ctx.addIssue({ code: "custom", path: [key], message: "Set the quality in the machine's recipe." });
            }
        }
    }
    return input;
}, z.object({
    id: z.number().int().positive().describe("The number that identifies the machine in the configuration."),
    recipe: RecipeRefSchema.describe("The recipe and quality that the machine makes."),
    productivity: z.number().min(0).describe("The productivity bonus of the machine, in percent."),
    crafting_speed: z.number().positive().describe("The crafting speed of the machine, with its modules and beacons."),
    energy_consumption_bonus: z.number().min(-80).optional().describe("The change in energy consumption of the machine from modules and beacons, in percent."),
    fuel: ItemRefSchema.optional().describe("The fuel item that the machine burns. Without it, the machine burns the first fuel, in the game data's order, that the build brings to it. It burns fuel of a higher quality only when the build brings it no fuel of a lower quality."),
    /**
 * The machine's prototype name in the game data ("electric-furnace", "assembling-machine-3"): its game data gives the
 * rule it is simulated under and the recipes it can make (a recipe it cannot make is warned about), and the clock's
 * descriptions show it as its icon. Its speed and productivity come from `crafting_speed` and `productivity` alone.
 * A machine without one (or with one the data does not hold) is simulated as an assembling machine, and the
 * descriptions name it by its id. Sidecar exports it.
 */
    prototype: z.string().optional().describe("The prototype name of the machine in the game data, for example \"assembling-machine-3\"."),
    /**
 * The machine's quality, which its crafting speed already counts; kept for labels. The engine reads it only to tell which
 * of the game's speeds a rounded one is (game-speeds.ts). Sidecar exports it.
 */
    quality: MachineQualitySchema.optional().describe("The quality of the machine, for labels, and to look for an exact speed of the game that rounds to the crafting speed. The crafting speed already includes the quality."),
    /** Where the machine stands (MapPositionSchema). Sidecar exports it. */
    position: MapPositionSchema.optional().describe("Where the machine is in the game, in tiles, from the blueprint."),
    direction: DirectionSchema.optional().describe("The direction the machine faces in the blueprint (0 north, 4 east, 8 south, 12 west)."),
    mirror: z.boolean().optional().describe("Whether the machine is mirrored in the blueprint."),
    entity_number: EntityNumberSchema.optional().describe("The number of the machine in the blueprint of pasted_build."),
    /**
     * The machine or container a machine that places its results itself (a recycler, by its prototype's game data) puts them
     * into: the one that stands at its result spot, as a drill's `target`. Each tick the machine puts what waits in its
     * output into it as far as it has room. Only such a machine takes one; without it the machine keeps its results in
     * its output for inserters to take.
     */
    result_target: z.discriminatedUnion("type", [z.object({
        type: z.literal(TargetType.CHEST).describe("The entity that receives the results is a chest."),
        id: z.number().int().positive().describe("The id of the chest that receives the results."),
    }), z.object({
        type: z.literal(TargetType.MACHINE).describe("The entity that receives the results is a machine."),
        id: z.number().int().positive().describe("The id of the machine that receives the results."),
    })], { error: issue => (issue.input as { type?: unknown } | undefined)?.type === "belt"
        ? "Machines that place their results, including recyclers, cannot target a belt." : undefined
    }).optional().describe("The machine or chest into which a machine that puts its own results, such as a recycler, puts them."),
}));


export type MachineConfiguration = z.infer<typeof MachineConfigurationSchema>;


// ============================================================================
// Target Production Rate Configuration
// ============================================================================

/**
 * Schema for target production rate configuration.
 * 
 * @property item - The name of the item that the setpoint counts
 * @property items_per_second - Target production rate in items per second
 * @property copies - How many identical units the build holds side by side. The config describes ONE unit, and the
 *   generator plans that unit and multiplies the output rate by `copies`. It is a positive number and may be
 *   fractional, such as 5.5: the build then holds a partial block, and its rate is planned as that fraction of one
 *   block's (5.5 copies of a block of 4 machines that make 240 a second make 480/11 a second per block). The unit
 *   itself is still whole. The number is read as an exact fraction, so it must be a whole number or a short decimal
 *   (a denominator of at most 1000 once reduced); 1/3 written as 0.3333333333333333 is refused. This assumes:
 *   - the units are identical: the same machines, recipes, crafting speeds, productivity, inserters, filters, stack
 *     sizes and chests;
 *   - no inserter joins one unit to another: machine-to-machine and machine-to-chest-to-machine inserters stay
 *     inside a unit;
 *   - the belts are shared between the units: every unit takes from and drops onto the same belt lanes.
 *   A config that itself holds several identical units (copies of one unit side by side, each with its own inserters)
 *   is clocked as given, every inserter where it stands; one unit with `copies` set to the number of units is simpler.
 */
/** What a target's rate counts: the item made and taken out, or the item taken in and destroyed */
export const TARGET_COUNTS = ["made", "destroyed"] as const;

export type TargetCounts = typeof TARGET_COUNTS[number];


const SetpointRateSchema = z.union([z.number().positive(), strictObject({
    numerator: z.number().int().positive().describe("A positive whole number, in lowest terms with the denominator."),
    denominator: z.number().int().positive().describe("The positive whole number that divides the numerator."),
}).refine(isRatePair, "Use a reduced positive fraction.")]);

const CopiesSchema = z.number().positive().refine(isShortDecimalCopies, { message: COPIES_DECIMAL_ERROR });

export const TargetProductionRateConfigSchema = z.object({
    item: ItemRefSchema.describe("The item or fluid that the setpoint counts."),
    items_per_second: SetpointRateSchema.describe("The rate of the setpoint for all copies together, in items per second, as a positive number or a reduced fraction. For a fluid, the rate is fluid units per second across all copies."),
    copies: CopiesSchema.describe("The number of identical builds in the game, which can be partial, for example 2.25. "
        + "The fraction is a part copy: on each lane that the copies share, it holds that fraction of a copy's inserters, with the machines that they feed. "
        + "In the check of the shared lanes, a machine of the part copy is held to its share of a whole copy's target "
        + "([stability](../../clock-generator/docs/stability.md#copies-that-share-a-lane))."),
    /**
     * Where the next copy stands from this one, in tiles and in the coordinates of the exported positions. It lets the
     * result check whether the copies' drops onto a shared belt fit between each other (config/drop-spacing.ts); nothing
     * else reads it. Omitted where it is not known.
     */
    copy_offset: MapPositionSchema.optional().describe("The distance from this build to the next copy, in tiles."),
    /**
 * What the rate counts. "made" (the default; every config has no `counts` and is read so): the item
 * `item` names is made by the build and taken out of it. "destroyed": the item is taken into the build from
 * outside it and destroyed there, by a machine that places its results itself (a recycler that voids ore); the rate
 * is what the inserters that bring it in from outside put into those machines, and what the machines give back of
 * it is not counted.
 */
    counts: z.enum(TARGET_COUNTS).optional().describe("What the rate counts: \"made\" (default) for items that the build makes, or \"destroyed\" for items that it destroys."),
}).superRefine(({ items_per_second, copies }, ctx) => {
    if (isRatePair(items_per_second) && exceedsRatePrecision(items_per_second, copies)) {
        ctx.addIssue({ code: "custom", path: ["items_per_second"], message: RATE_PRECISION_ERROR, params: { ...BETWEEN_FIELDS.params, rate_precision: true } });
    }
});


export type TargetProductionRateConfig = z.infer<typeof TargetProductionRateConfigSchema>;


/**
 * The form of a configuration with several products: a list of setpoints in place of `setpoint`, with the copies once beside
 * it. The schema reads it as `setpoint` and lane rates (config/setpoint-list.ts), so a parsed configuration has no list.
 */
export const SetpointListConfigSchema = z.object({
    setpoints: z.array(z.object({
        item: ItemRefSchema.describe("The item that the setpoint counts."),
        items_per_second: SetpointRateSchema.describe("The rate of the item for all copies together, in items per second, as a positive number or a reduced fraction."),
        counts: z.enum(TARGET_COUNTS).optional().describe("What the rate counts: \"made\" (default) or \"destroyed\". With more than one setpoint, every one counts an item made."),
    })).min(1).describe("In place of setpoint: the products that the build must make, each with the rate it must hold. The first one sets the output cycle, "
        + "as setpoint does. Each other one is a rate on the lanes of its output belts. A product without a rate is left out."),
    copies: CopiesSchema.describe("With setpoints: the number of identical builds in the game, as in setpoint. Every rate of setpoints is for all copies together."),
    copy_offset: MapPositionSchema.optional().describe("With setpoints: the distance from this build to the next copy, in tiles, as in setpoint."),
});


/**
 * Range for clocked enable control.
 */
export const EnableControlRangeSchema = z.object({
    start: z.number().int().min(0).describe("First enabled tick in the period, counting from 0."),
    end: z.number().int().min(0).describe("Last enabled tick, inclusive. An end of 0 requires a start of 0. Older format 2 readers reject this one-tick window.")
}).refine(({ start, end }) => end !== 0 || start === 0, {
    // Keep previously accepted positive ends unchanged, including reversed pairs.
    ...BETWEEN_FIELDS, path: ["end"], message: "A window ending at tick 0 must start at tick 0.",
});


export type EnableControlRange = z.infer<typeof EnableControlRangeSchema>;


/**
 * Base schema for enable control override with mode discriminator.
 */
const EnableControlOverrideAutoSchema = z.object({
    mode: z.literal(EnableControlMode.AUTO).describe("AUTO: the generator makes the enable windows of the entity.")
});


const EnableControlOverrideAlwaysSchema = z.object({
    mode: z.literal(EnableControlMode.ALWAYS).describe("ALWAYS: the entity is always enabled.")
});


const EnableControlOverrideClockedSchema = z.object({
    mode: z.literal(EnableControlMode.CLOCKED).describe("CLOCKED: the entity is enabled during the enable windows that you give."),
    ranges: z.array(EnableControlRangeSchema).min(1).describe("The enable windows of the entity, as tick ranges of the period."),
    window_cycle_ticks: z.number().int().positive().optional().describe("The period of these enable windows, in ticks; the default is the period of each clock."),
    /**
     * Where the entity stands in the order in which the clock's entities are wired to their deciders, 0 the first: set by
     * the check of an exported clock, which wires them as the recorder does. Of two inserters whose windows open
     * in the same tick the game updates the one wired last to its decider first. Where it is left out on either
     * of two such inserters, the one that waits for the other's take goes a tick after it, the later of the two ticks
     * the game can have.
     */
    decider_build_order: z.number().int().nonnegative().optional().describe("The position, from 0, of the entity in the order in which the entities of the clock are wired to their decider combinators."),
    /**
     * Ticks of circuit latency the ranges carry: set by the check of an exported clock, which moves the windows of its
     * deciders by the latency. A clock of the game counts from its start, so in that many ticks after it starts no
     * window has reached an inserter yet. Left out, nothing is dark at the start.
     */
    latency_ticks: z.number().int().nonnegative().optional().describe("The circuit latency of these enable windows, in ticks."),
});


// ============================================================================
// Conditional Enable Control Configuration
// ============================================================================

const EntityReferenceSchema = z.enum([EntityReference.SOURCE, EntityReference.SINK]);


const ComparisonOperatorSchema = z.enum([
    ComparisonOperator.GREATER_THAN,
    ComparisonOperator.LESS_THAN,
    ComparisonOperator.GREATER_THAN_OR_EQUAL,
    ComparisonOperator.LESS_THAN_OR_EQUAL,
    ComparisonOperator.EQUAL,
    ComparisonOperator.NOT_EQUAL,
]);


const ValueReferenceConstantSchema = z.object({
    type: z.literal(ValueReferenceType.CONSTANT).describe("CONSTANT: a fixed number."),
    value: z.number().describe("The number.")
});


const ValueReferenceInventoryItemSchema = z.object({
    type: z.literal(ValueReferenceType.INVENTORY_ITEM).describe("INVENTORY_ITEM: the count of an item in the source or sink."),
    entity: EntityReferenceSchema.describe("The end that the value comes from: SOURCE or SINK."),
    item_name: ItemRefSchema.describe("The name of the item to count.")
});


const ValueReferenceAutomatedInsertionLimitSchema = z.object({
    type: z.literal(ValueReferenceType.AUTOMATED_INSERTION_LIMIT).describe("AUTOMATED_INSERTION_LIMIT: the automated insertion limit of the source or sink for an item."),
    entity: EntityReferenceSchema.describe("The end that the value comes from: SOURCE or SINK."),
    item_name: ItemRefSchema.describe("The name of the item.")
});


const ValueReferenceOutputBlockSchema = z.object({
    type: z.literal(ValueReferenceType.OUTPUT_BLOCK).describe("OUTPUT_BLOCK: the count of items at which the output of the source or sink is full."),
    entity: EntityReferenceSchema.describe("The end that the value comes from: SOURCE or SINK.")
});


const ValueReferenceCraftingProgressSchema = z.object({
    type: z.literal(ValueReferenceType.CRAFTING_PROGRESS).describe("CRAFTING_PROGRESS: the crafting progress of the source or sink."),
    entity: EntityReferenceSchema.describe("The end that the value comes from: SOURCE or SINK.")
});


const ValueReferenceBonusProgressSchema = z.object({
    type: z.literal(ValueReferenceType.BONUS_PROGRESS).describe("BONUS_PROGRESS: the productivity bonus progress of the source or sink."),
    entity: EntityReferenceSchema.describe("The end that the value comes from: SOURCE or SINK.")
});


const ValueReferenceHandQuantitySchema = z.object({
    type: z.literal(ValueReferenceType.HAND_QUANTITY).describe("HAND_QUANTITY: the count of items in the hand of the inserter."),
    item_name: ItemRefSchema.optional().describe("The name of the item to count; without it, all items in the hand count.")
});


const ValueReferenceMachineStatusSchema = z.object({
    type: z.literal(ValueReferenceType.MACHINE_STATUS).describe("MACHINE_STATUS: 1 when the source or sink shows the status, else 0."),
    entity: EntityReferenceSchema.describe("The end that the value comes from: SOURCE or SINK."),
    status: z.enum([
        MachineStatus.INGREDIENT_SHORTAGE,
        MachineStatus.WORKING,
        MachineStatus.OUTPUT_FULL,
        MachineStatus.NO_FUEL,
    ]).describe("The machine status to compare with.")
});


const ValueReferenceInserterStackSizeSchema = z.object({
    type: z.literal(ValueReferenceType.INSERTER_STACK_SIZE).describe("INSERTER_STACK_SIZE: the number of items that the hand of the inserter holds.")
});


export const ValueReferenceSchema = z.discriminatedUnion("type", [
    ValueReferenceConstantSchema,
    ValueReferenceInventoryItemSchema,
    ValueReferenceAutomatedInsertionLimitSchema,
    ValueReferenceOutputBlockSchema,
    ValueReferenceCraftingProgressSchema,
    ValueReferenceBonusProgressSchema,
    ValueReferenceHandQuantitySchema,
    ValueReferenceMachineStatusSchema,
    ValueReferenceInserterStackSizeSchema
]);


export type ValueReference = z.infer<typeof ValueReferenceSchema>;


export const ConditionSchema = z.object({
    left: ValueReferenceSchema.describe("The value on the left side of the comparison."),
    operator: ComparisonOperatorSchema.describe("The comparison operator."),
    right: ValueReferenceSchema.describe("The value on the right side of the comparison.")
});


export type Condition = z.infer<typeof ConditionSchema>;


const RuleOperatorSchema = z.enum([RuleOperator.AND, RuleOperator.OR]);


export type RuleSet = {
    operator: RuleOperator;
    rules: (Condition | RuleSet)[];
};


export const RuleSetSchema: z.ZodType<RuleSet> = z.lazy(() =>
    z.object({
        operator: RuleOperatorSchema.describe("AND: all rules must be true. OR: one rule must be true."),
        rules: z.array(z.union([ConditionSchema, RuleSetSchema])).min(1).describe("The conditions and the rule sets that this rule set combines.")
    })
);


const LatchConfigSchema = z.object({
    release: RuleSetSchema.describe("The rule set that disables the entity again when it is true.")
});


const EnableControlOverrideConditionalSchema = z.object({
    mode: z.literal(EnableControlMode.CONDITIONAL).describe("CONDITIONAL: the entity is enabled while its rule set is true."),
    rule_set: RuleSetSchema.describe("The rule set that enables the entity when it is true."),
    latch: LatchConfigSchema.optional().describe("Keeps the entity enabled after its rule set is true, until the release rule set is true.")
});



export const EnableControlOverrideConfigSchema = z.discriminatedUnion("mode", [
    EnableControlOverrideAutoSchema,
    EnableControlOverrideAlwaysSchema,
    EnableControlOverrideClockedSchema,
    EnableControlOverrideConditionalSchema
]);


export type EnableControlOverrideConfig = z.infer<typeof EnableControlOverrideConfigSchema>;


// ============================================================================
// Mining Drill Configuration
// ============================================================================

const MiningDrillTypeSchema = z.enum([
    MiningDrillType.ELECTRIC_MINING_DRILL,
    MiningDrillType.BURNER_MINING_DRILL,
    MiningDrillType.BIG_MINING_DRILL
]);


const DrillTargetMachineConfigSchema = z.object({
    type: z.literal(TargetType.MACHINE).describe("The drill puts its items into a machine."),
    id: z.number().int().positive().describe("The id of the machine."),
    stop_margin: z.number().int().min(0).optional().describe("Items added to the larger of the item's stack size and the machine's automated insertion limit. Defaults to 64, including when a research block is present.")
});


/** A chest of any type the drill drops into, by its rules: slots and room, weight and routing for a silo */
const DrillTargetChestConfigSchema = z.object({
    type: z.literal(TargetType.CHEST).describe("The drill puts its items into a chest."),
    id: z.number().int().positive().describe("The id of the chest."),
    stop_margin: z.never({ error: "stop_margin requires a machine target" }).optional().describe("Machine targets only.")
});


const DrillTargetBeltConfigSchema = z.object({
    type: z.literal(TargetType.BELT).describe("The drill places full stacks of stone on a belt."),
    id: z.number().int().positive().describe("The id of the turbo belt that receives the stone."),
    drop: z.object({
        kind: z.literal("side-straight").describe("A drill beside a straight belt."),
        lane: z.literal(2).describe("The right lane in the direction of travel."),
        tile: z.literal(2).describe("The result tile, numbered from 1 along the belt."),
        front_end_position: z.literal(6).describe("The downstream edge of the last tile in lane coordinates. Tile k spans k minus 1 up to k."),
    }).describe("Where the drill puts stone onto the belt."),
    stop_margin: z.never({ error: "stop_margin requires a machine target" }).optional().describe("Machine targets only."),
});


const DrillTargetConfigSchema = z.discriminatedUnion("type", [
    DrillTargetMachineConfigSchema, DrillTargetChestConfigSchema, DrillTargetBeltConfigSchema,
]);


/**
 * Overrides configuration for mining drills.
 */
const MiningDrillOverridesConfigSchema = z.object({
    enable_control: EnableControlOverrideConfigSchema.optional().describe("The Enable Control Strategy override of the drill."),
    /**
     * For a drill into a chest on the windows the generator makes for it (no enable control, or AUTO): ticks each window
     * starts earlier than the fewest that keep the chest's takers supplied. The generator tries 1 when a clock does not
     * hold with the fewest.
     */
    extra_window_ticks: z.number().int().min(0).optional().describe("Extra ticks at the start of each enable window that the generator makes for a drill into a chest.")
});


export const MiningDrillConfigSchema = z.object({
    id: z.number().int().positive().describe("The number that identifies the drill in the configuration."),
    type: MiningDrillTypeSchema.describe("The prototype name of the drill."),
    mined_item_name: ItemRefSchema.describe("The name of the item that the drill mines."),
    /**
     * The speed bonus can be obtained by hovering over the drill and typing:
     * `/c game.print(game.player.selected.speed_bonus)`
     */
    speed_bonus: z.number().describe("The mining speed bonus of the drill, as the game gives it."),
    /**
     * The drill's mining productivity in percent, as a machine's: the force's mining productivity research and the
     * drill's productivity modules together, as the game gives it and its bonus bar uses it (not capped). The sidecar
     * exports it; the game shows it with: `/c game.print(game.player.selected.productivity_bonus * 100)`
     */
    productivity: z.number().min(0).describe("The mining productivity of the drill from research and modules, in percent."),
    target: DrillTargetConfigSchema.describe("The machine, chest or belt that receives the drill's items."),
    overrides: MiningDrillOverridesConfigSchema.optional().describe("Settings that replace what the generator chooses for this drill."),
    /** Where the drill stands and the way it faces (MapPositionSchema, DirectionSchema). Sidecar exports them. */
    position: MapPositionSchema.optional().describe("Where the drill is in the game, in tiles, from the blueprint."),
    direction: DirectionSchema.optional().describe("The direction that the drill faces: 0 north, 4 east, 8 south, 12 west."),
    entity_number: EntityNumberSchema.optional().describe("The number of the drill in the blueprint of pasted_build."),
});


export type MiningDrillConfig = z.infer<typeof MiningDrillConfigSchema>;


/** The mining drills */
export const DrillsConfigSchema = z.object({
    configs: z.array(MiningDrillConfigSchema).describe("The mining drills of the build.")
});


// ============================================================================
// Inserter Configuration
// ============================================================================

/**
 * Where an inserter drops on a belt that moves, for the simulator to time the drop by the stacks that are on the lane
 * (clock-generator/docs/simulator.md, "A stack inserter on a moving lane").
 */
const InserterBeltDropConfigSchema = z.object({
    /**
     * The lane the inserter drops on, by its place in the belt's `lanes`, 1 or 2 (the left lane in the direction of
     * travel first). Without it the drop may land on either lane: the drops onto the belt then all leave it out, and the
     * belt lists their item on lane 1 and leaves lane 2 empty.
     */
    lane: z.union([z.literal(1), z.literal(2)]).optional().describe("The lane on which the inserter drops items: 1 or 2, by its place in the belt's lanes. Without it the drop may land on either lane; then no drop onto the belt names a lane, and the belt lists the item on lane 1 and leaves lane 2 empty."),
    /**
     * Tiles along the belt's path, increasing in the direction the belt runs. The origin is free but the same for
     * every inserter that drops on the belt, and a position may be negative or a fraction: only the distances
     * between them count.
     */
    position: z.number().describe("Where the inserter drops along the belt, in tiles in the direction of travel."),
    front_end_position: z.number().optional().describe("The downstream edge of a straight turbo belt's last tile. The drop position must be 179 units of 1/256 tile before the edge after rounding each position to the nearest unit, with ties away from zero. An output_lines component claiming this drop falls back to the local lane."),
});


/**
 * A field only a side-loaded pickup has. Side-loaded pickups are out of scope, so the field is kept only to refuse a
 * config that names it: without it the schema would drop the field and read the pickup as a plain belt.
 */
const sideLoadedPickupField = (field: string) => z.custom<never>(() => false, { error: sideLoadedPickupRefusal(field) }).optional();


const BeltPathPositionSchema = strictObject({
    "1": z.number().finite().nonnegative().optional(),
    "2": z.number().finite().nonnegative().optional(),
}).refine(position => position["1"] !== undefined || position["2"] !== undefined);


const path_position_on_pickup_only = z.never({ error: "Path position belongs on a belt pickup." }).optional();


const SplitterFeedSchema = z.object({
    inserter: z.number().int().positive(),
    belt: z.number().int().positive(),
    lane: z.union([z.literal(1), z.literal(2)]),
    item: ItemRefSchema.describe("The item that can reach this pickup through the splitter."),
});

export type SplitterFeed = z.infer<typeof SplitterFeedSchema>;


const InserterBeltSourceConfigSchema = z.object({
    type: z.literal(TargetType.BELT).describe("The inserter takes items from a belt."),
    id: z.number().int().positive().describe("The id of the belt."),
    /**
     * Preferred pickup lane, by its place in the belt's `lanes`, 1 or 2 (left in travel direction first).
     * This is the nearest lane beside a belt, or the lane selected by mirroring at a front underground exit.
     * The inserter takes from that lane first when its sink takes the items of both, as in the game.
     * Without it the inserter takes its items in the
     * order of its `filters`, or of the sink's ingredients when it has none, which may not be what the build does.
     */
    near_lane: z.union([z.literal(1), z.literal(2)]).optional().describe("The lane, 1 or 2, from which the inserter takes items first."),
    /** Exposed pickup line in tiles: 1 on a straight belt or a bend (default), 0.5 at either underground endpoint.
     * Geometry is independent of whether the lane is backed up or moving (its end).
     */
    pickup_length: z.union([z.literal(0.5), z.literal(1)]).default(1).describe("The length of belt from which the inserter can take items, in tiles. It is 1 on a straight belt or a bend, 0.5 at an underground belt end."),
    /** Physical approach and endpoint; required for manual underground pickups. */
    pickup_layout: z.enum(BELT_PICKUP_LAYOUTS).optional().describe("The layout of the belt at the pickup, which a manual underground pickup must have."),
    path_position: BeltPathPositionSchema.optional().describe("Pickup midpoints in tiles along the belt path, by configured lane. A position on one of two lanes says that the other lane ends before the pickup and gives it no items."),
    pickup_lane_lines: z.array(z.union([z.literal(1), z.literal(2)])).optional()
        .describe("The physical lines of the bend, in the configured lanes’ order."),
    splitter_feeds: z.array(SplitterFeedSchema).optional()
        .describe("Inserters whose drops on an upstream belt can reach this pickup lane through splitters."),
    front_end_supply: FrontEndSupplySchema.optional().describe("Supply at a straight front pickup: both lanes are full and standing at opening and stay fed (kept_fed), are under-fed and moving (moving), or drain (drained)."),
    /** Refused: side-loaded pickups, by one stream or two merging, are out of scope */
    pickup_supply: sideLoadedPickupField("pickup_supply").describe("Not supported: the generator refuses a side-loaded pickup."),
    /** Refused: side-loaded pickups, by one stream or two merging, are out of scope */
    pickup_merge: sideLoadedPickupField("pickup_merge").describe("Not supported: the generator refuses a side-loaded pickup."),
    /** Persistent capture provenance; absent on manual configurations. */
    pickup_capture: BeltPickupCaptureSchema.optional().describe("What the blueprint import recorded about the belt at the pickup; a manual configuration does not have it."),
    /** Refused: only an inserter's sink has a drop spot (see the checks of ConfigSchema) */
    drop: InserterBeltDropConfigSchema.optional().describe("Not used on a source: the generator refuses it, because a drop belongs on the sink.")
});


const SideLoadedDropCaptureSchema = z.object({
    status: z.literal("side-loaded").describe("The items that the inserter drops side-load onto another belt."),
    /** The belt tiles from the drop tile to the belt its stream side-loads onto */
    tiles: z.number().int().positive().describe("The number of belt tiles from the drop tile to the belt that the items side-load onto."),
});


const InserterBeltSinkConfigSchema = z.object({
    path_position: path_position_on_pickup_only,
    type: z.literal(TargetType.BELT).describe("The inserter drops items on a belt."),
    id: z.number().int().positive().describe("The id of the belt."),
    /**
     * Where the inserter drops on a shared lane. Omitted positions use independent local output tiles with
     * retained stock. It is all or none per belt: when any inserter that drops on a belt has it, every one must.
     */
    drop: InserterBeltDropConfigSchema.optional().describe("Where the inserter drops on a shared lane; give it to all inserters that drop on the belt, or to none."),
    /**
 * Sidecar marks a drop whose stream side-loads onto a belt that is fed from behind, `tiles` along the belt
 * from the drop. It is a note for the result and changes nothing in the clock (docs/game-data-and-scope.md).
 */
    drop_capture: SideLoadedDropCaptureSchema.optional().describe("A note from the blueprint import that the drop side-loads onto another belt; it does not change the clock."),
    /**
 * The way the belt runs at the drop tile (DirectionSchema, the cardinal ones), which Sidecar exports. It
 * orders the drops along the belt in the check of config/drop-spacing.ts and changes nothing in the clock.
 */
    belt_direction: DirectionSchema.optional().describe("The direction in which the belt moves at the drop tile.")
});


const InserterMachineConfigSchema = z.object({
    path_position: path_position_on_pickup_only,
    type: z.literal(TargetType.MACHINE).describe("The entity at this end of the inserter is a machine."),
    id: z.number().int().positive().describe("The id of the machine.")
});


const InserterChestConfigSchema = z.object({
    path_position: path_position_on_pickup_only,
    type: z.literal(TargetType.CHEST).describe("The entity at this end of the inserter is a chest."),
    id: z.number().int().positive().describe("The id of the chest.")
});


export const InserterAnimationOverrideConfigSchema = z.object({
    pickup_duration_ticks: z.number().int().positive().optional().describe("The number of ticks that the inserter takes to pick up items.")
});


export type InserterAnimationOverrideConfig = z.infer<typeof InserterAnimationOverrideConfigSchema>;


/**
 * Overrides configuration for inserters.
 * Contains animation overrides and enable control overrides.
 */
const InserterOverridesConfigSchema = z.object({
    animation: InserterAnimationOverrideConfigSchema.optional().describe("Settings that replace the movement times of the inserter."),
    enable_control: EnableControlOverrideConfigSchema.optional().describe("The Enable Control Strategy override of the inserter.")
});


export const InserterConfigSchema = z.object({
    id: z.number().int().positive().optional().describe("The number that identifies the inserter in the configuration."),
    source: z.discriminatedUnion("type", [
        InserterBeltSourceConfigSchema,
        InserterMachineConfigSchema,
        InserterChestConfigSchema
    ]).describe("The belt, machine or chest from which the inserter takes items."),
    sink: z.discriminatedUnion("type", [
        InserterBeltSinkConfigSchema,
        InserterMachineConfigSchema,
        InserterChestConfigSchema
    ]).describe("The belt, machine or chest into which the inserter puts items."),
    /**
     * The inserter's prototype name in the game data: "inserter", "fast-inserter", "long-handed-inserter",
     * "bulk-inserter" or "stack-inserter" (default). The burner inserter needs fuel and is refused. The prototype sets
     * how long a swing takes, with the quality, and how many items the hand holds, with the research. Only the
     * legendary stack inserter may pick up from a belt: belt pickup timing is calibrated on it alone.
     */
    prototype: z.string().optional().describe("The prototype name of the inserter in the game data; the default is \"stack-inserter\"."),
    /** The inserter's quality (default "legendary"); the higher it is, the faster the arm turns. It does not change the hand. */
    quality: z.enum(["normal", "uncommon", "rare", "epic", "legendary"]).optional().describe("The quality of the inserter, which sets how fast its arm turns; the default is \"legendary\"."),
    /**
     * Items in the hand. Without it the hand is what all the research gives the prototype (16 for a stack inserter, 12
     * for a bulk inserter, 4 for the others); with it, it overrides that, as when a technology is not researched.
     */
    stack_size: z.number().int().positive().optional().describe("The number of items that the hand holds; the default is what all research gives."),
    filters: z.array(ItemRefSchema).optional().describe("The items selected for a whitelist or excluded by a blacklist."),
    filter_mode: z.enum(["whitelist", "blacklist"]).optional().describe("A whitelist (default) selects the listed items. On supported belt pickups, a static blacklist skips the listed items. An empty blacklist skips none."),
    overrides: InserterOverridesConfigSchema.optional().describe("Settings that replace what the generator chooses for this inserter."),
    /** Where the inserter stands and the way it faces (MapPositionSchema, DirectionSchema). Sidecar exports them. */
    position: MapPositionSchema.optional().describe("Where the inserter is in the game, in tiles, from the blueprint."),
    direction: DirectionSchema.optional().describe("The direction that the inserter faces: 0 north, 4 east, 8 south, 12 west."),
    entity_number: EntityNumberSchema.optional().describe("The number of the inserter in the blueprint of pasted_build."),
});


/** Input may omit pickup length; schema parsing and entity construction both resolve it to 1. */
type InserterBeltSource = z.output<typeof InserterBeltSourceConfigSchema>;

export type InserterConfig = Omit<z.infer<typeof InserterConfigSchema>, "source"> & {
    source: Exclude<z.output<typeof InserterConfigSchema>["source"], InserterBeltSource>
        | (Omit<InserterBeltSource, "pickup_length"> & Partial<Pick<InserterBeltSource, "pickup_length">>);
};
