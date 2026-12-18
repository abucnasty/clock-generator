import { BELT_PICKUP_LAYOUTS, configuredPickupLaneLength, pickupLayoutProblem } from "../common/belt-pickup-layout";
import { BeltPickupCaptureSchema, FrontEndSupplySchema, normalizePickupCaptureConfig, pickupCaptureProblem } from "./pickup-capture";
import { sideLoadedPickupRefusal } from "./errors";
import { exactRateUnits, isRatePair, RATE_PRECISION_ERROR } from "./setpoint-rate";
import { z } from "zod";
import { retiredPeriodSettingMessage, retiredPeriodSettingsIn } from "./format";
import { MiningDrillType, BeltType, BeltStrategy, ChestType } from "../common/entity-types";
import {
    EnableControlMode,
    EntityReference,
    ComparisonOperator,
    ValueReferenceType,
    RuleOperator,
    TargetType,
} from "../common/enable-control-types";
import { MachineStatus } from "../state/entity-status";
import { COPIES_DECIMAL_ERROR, isShortDecimalCopies } from "./copies-value";
import { reasonString } from "./setpoint-refusal";
import { refusalOfFluidSetpoint, refusalOfSetpoint, unsupportedFluidRefusalOf } from "./setpoint-check";
import { FactorioDataService } from "../data/factorio-data-service";
import { ITEM_QUALITIES, itemRef, ItemSet, sameItem, type ItemQuality, type ItemRef, type RecipeRef } from "../data/item-ref";
import { machinePlacesResults } from "./machine-prototype";
import { OutputBeltSchema, outputBeltProblems } from "./output-belt";
import { OutputLinesSchema, outputLinesProblems } from "./output-lines";
import { FluidTopologySchema } from "./fluid-topology";
import { ResearchBlockSchema } from "./research-block";
import { withoutOutletWords } from "./infinite-end";
import { beltBufferItemsOf, isBeltChestOfNoItem } from "./belt-buffer";
import { drillBeltProblems } from "./drill-belt";
import { dropSpotLaneOf } from "../entities/inserter/inserter";

/**
 * A machine's results are trapped in a silo's input slots when they match its fixed recipe's ingredient and quality.
 */
function resultsTrappedInSilo(machine: MachineConfiguration, chest: RocketSiloConfig): ItemRef[] {
    const silo_recipe = FactorioDataService.findRecipeOrThrow(FactorioDataService.findRocketSiloOrThrow(chest.type).fixed_recipe);
    const ingredients = new ItemSet(silo_recipe.ingredients.map(ingredient => itemRef(ingredient.name.name, chest.recipe_quality)));
    const recipe = FactorioDataService.findRecipe(machine.recipe);
    if (recipe === null) return []; // an unknown recipe is refused where recipes are read
    const quality = machine.recipe.quality;
    return recipe.results.filter(result => result.type !== "fluid")
        .map(result => itemRef(result.name, quality)).filter(name => ingredients.has(name));
}

// ============================================================================
// Machine Configuration
// ============================================================================

/**
 * Where an entity stands in the game, as the sidecar reads it (tile centres are at .5). Kept for tools: no engine
 * decision reads it, and copies of a build differ in it.
 */
const MapPositionSchema = z.object({ x: z.number().describe("The x coordinate, in tiles."), y: z.number().describe("The y coordinate, in tiles.") });

/** The direction an entity faces, one of the game's 16 (0 north, 4 east, 8 south, 12 west). Kept for tools, as its position */
const DirectionSchema = z.number().int().min(0).max(15);

/** The qualities of the game, for the fields that name one */
export const ItemQualitySchema = z.enum(ITEM_QUALITIES);
const MachineQualitySchema = ItemQualitySchema;

export const ItemRefSchema: z.ZodType<ItemRef, { name: string; quality?: ItemQuality }> = z.strictObject({
    name: z.string().min(1).regex(/^[^/]+$/, "Item name must not contain '/'.")
        .describe("The prototype name of the item or fluid in the game data, for example \"iron-plate\"."),
    quality: ItemQualitySchema.default("normal").describe("The quality of the item; \"normal\" when left out."),
});

export const RecipeRefSchema: z.ZodType<RecipeRef, { name: string; quality?: ItemQuality }> = z.strictObject({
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
    fuel: ItemRefSchema.optional().describe("The name of the fuel item that the machine burns. Without it, the machine burns the first fuel, in the game data's order, that the build brings to it."),
    /**
     * The machine's prototype name in the game data ("electric-furnace", "assembling-machine-3"): its game data gives the
     * rule it is simulated under and the recipes it can make (a recipe it cannot make is warned about), and the clock's
     * descriptions show it as its icon. Its speed and productivity come from `crafting_speed` and `productivity` alone.
     * A machine without one (or with one the data does not hold) is simulated as an assembling machine, and the
     * descriptions name it by its id. Sidecar 0.12.0 exports it.
     */
    prototype: z.string().optional().describe("The prototype name of the machine in the game data, for example \"assembling-machine-3\"."),
    /**
     * The machine's quality, which its crafting speed already counts; kept for labels, it changes nothing the engine
     * simulates. Sidecar 0.12.0 exports it.
     */
    quality: MachineQualitySchema.optional().describe("The quality of the machine, for labels only: the crafting speed already includes it."),
    /** Where the machine stands (MapPositionSchema). Sidecar 0.12.0 exports it. */
    position: MapPositionSchema.optional().describe("Where the machine is in the game, in tiles, from the blueprint."),
    direction: DirectionSchema.optional().describe("The direction the machine faces in the blueprint (0 north, 4 east, 8 south, 12 west)."),
    mirror: z.boolean().optional().describe("Whether the machine is mirrored in the blueprint."),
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

export const TargetProductionRateConfigSchema = z.object({
    item: ItemRefSchema.describe("The item or fluid that the setpoint counts."),
    items_per_second: z.union([z.number().positive(), z.strictObject({
        numerator: z.number().int().positive().describe("A positive whole number, in lowest terms with the denominator."),
        denominator: z.number().int().positive().describe("The positive whole number that divides the numerator."),
    }).refine(isRatePair, "Use a reduced positive fraction.")]).describe("The rate of the setpoint for all copies together, in items per second, as a positive number or a reduced fraction. For a fluid, the rate is fluid units per second across all copies."),
    copies: z.number().positive().refine(isShortDecimalCopies, {
        message: COPIES_DECIMAL_ERROR,
    }).describe("The number of identical builds in the game, which can be partial, for example 2.25. "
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
     * What the rate counts. "made" (the default; every config before 0.24.0 has no `counts` and is read so): the item
     * `item` names is made by the build and taken out of it. "destroyed": the item is taken into the build from
     * outside it and destroyed there, by a machine that places its results itself (a recycler that voids ore); the rate
     * is what the inserters that bring it in from outside put into those machines, and what the machines give back of
     * it is not counted.
     */
    counts: z.enum(TARGET_COUNTS).optional().describe("What the rate counts: \"made\" (default) for items that the build makes, or \"destroyed\" for items that it destroys."),
}).superRefine(({ items_per_second, copies }, ctx) => {
    if (!isRatePair(items_per_second) || copies <= 0 || !isShortDecimalCopies(copies)) return;
    try { exactRateUnits(items_per_second, copies); }
    catch { ctx.addIssue({ code: "custom", path: ["items_per_second"], message: RATE_PRECISION_ERROR, params: { rate_precision: true } }); }
});

export type TargetProductionRateConfig = z.infer<typeof TargetProductionRateConfigSchema>;

// ============================================================================
// Enable Control Override Configuration
// ============================================================================

export { EnableControlMode };

/**
 * Range for clocked enable control.
 */
export const EnableControlRangeSchema = z.object({
    start: z.number().int().min(0).describe("The tick of the window cycle at which the enable window starts."),
    end: z.number().int().positive().describe("The tick of the window cycle at which the enable window ends.")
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
    ranges: z.array(EnableControlRangeSchema).min(1).describe("The enable windows of the entity, as tick ranges of the window cycle."),
    window_cycle_ticks: z.number().int().positive().optional().describe("The window cycle time of these enable windows, in ticks; the default is the time of the planned output cycles."),
    /**
     * Where the decider of these windows stands in the order the clock's deciders are built, 0 the first: set by the
     * check of an exported clock, which builds them in the order of its blueprint. Of two inserters whose windows open
     * in the same tick the game updates the one whose decider was built last first. Where it is left out on either
     * of two such inserters, the one that waits for the other's take goes a tick after it, the later of the two ticks
     * the game can have.
     */
    decider_build_order: z.number().int().nonnegative().optional().describe("The position, from 0, of the decider combinator for these enable windows in the order of the clock's blueprint."),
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
export { EntityReference };

const ComparisonOperatorSchema = z.enum([
    ComparisonOperator.GREATER_THAN,
    ComparisonOperator.LESS_THAN,
    ComparisonOperator.GREATER_THAN_OR_EQUAL,
    ComparisonOperator.LESS_THAN_OR_EQUAL,
    ComparisonOperator.EQUAL,
    ComparisonOperator.NOT_EQUAL,
]);
export { ComparisonOperator };

const ValueReferenceConstantSchema = z.object({
    type: z.literal(ValueReferenceType.CONSTANT).describe("CONSTANT: a fixed number."),
    value: z.number().describe("The number.")
});

const ValueReferenceInventoryItemSchema = z.object({
    type: z.literal(ValueReferenceType.INVENTORY_ITEM).describe("INVENTORY_ITEM: the count of an item in the source or sink."),
    entity: EntityReferenceSchema.describe("The end of the inserter that the value comes from: SOURCE or SINK."),
    item_name: ItemRefSchema.describe("The name of the item to count.")
});

const ValueReferenceAutomatedInsertionLimitSchema = z.object({
    type: z.literal(ValueReferenceType.AUTOMATED_INSERTION_LIMIT).describe("AUTOMATED_INSERTION_LIMIT: the automated insertion limit of the source or sink for an item."),
    entity: EntityReferenceSchema.describe("The end of the inserter that the value comes from: SOURCE or SINK."),
    item_name: ItemRefSchema.describe("The name of the item.")
});

const ValueReferenceOutputBlockSchema = z.object({
    type: z.literal(ValueReferenceType.OUTPUT_BLOCK).describe("OUTPUT_BLOCK: the count of items at which the output of the source or sink is full."),
    entity: EntityReferenceSchema.describe("The end of the inserter that the value comes from: SOURCE or SINK.")
});

const ValueReferenceCraftingProgressSchema = z.object({
    type: z.literal(ValueReferenceType.CRAFTING_PROGRESS).describe("CRAFTING_PROGRESS: the crafting progress of the source or sink."),
    entity: EntityReferenceSchema.describe("The end of the inserter that the value comes from: SOURCE or SINK.")
});

const ValueReferenceBonusProgressSchema = z.object({
    type: z.literal(ValueReferenceType.BONUS_PROGRESS).describe("BONUS_PROGRESS: the productivity bonus progress of the source or sink."),
    entity: EntityReferenceSchema.describe("The end of the inserter that the value comes from: SOURCE or SINK.")
});

const ValueReferenceHandQuantitySchema = z.object({
    type: z.literal(ValueReferenceType.HAND_QUANTITY).describe("HAND_QUANTITY: the count of items in the hand of the inserter."),
    item_name: ItemRefSchema.optional().describe("The name of the item to count; without it, all items in the hand count.")
});

const ValueReferenceMachineStatusSchema = z.object({
    type: z.literal(ValueReferenceType.MACHINE_STATUS).describe("MACHINE_STATUS: 1 when the source or sink shows the status, else 0."),
    entity: EntityReferenceSchema.describe("The end of the inserter that the value comes from: SOURCE or SINK."),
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

export { ValueReferenceType };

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
export { RuleOperator };

interface RuleSetType {
    operator: RuleOperator;
    rules: (Condition | RuleSetType)[];
}

export const RuleSetSchema: z.ZodType<RuleSetType> = z.lazy(() =>
    z.object({
        operator: RuleOperatorSchema.describe("AND: all rules must be true. OR: one rule must be true."),
        rules: z.array(z.union([ConditionSchema, RuleSetSchema])).min(1).describe("The conditions and the rule sets that this rule set combines.")
    })
);

export type RuleSet = z.infer<typeof RuleSetSchema>;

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
    /** Where the drill stands and the way it faces (MapPositionSchema, DirectionSchema). Sidecar 0.12.0 exports them. */
    position: MapPositionSchema.optional().describe("Where the drill is in the game, in tiles, from the blueprint."),
    direction: DirectionSchema.optional().describe("The direction that the drill faces: 0 north, 4 east, 8 south, 12 west."),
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

const BeltPathPositionSchema = z.object({
    "1": z.number().finite().nonnegative().optional(),
    "2": z.number().finite().nonnegative().optional(),
}).strict().refine(position => position["1"] !== undefined || position["2"] !== undefined);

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
    /** Exposed pickup line in tiles: 1 on a straight belt (default), 0.5 at either underground endpoint.
     * Geometry is independent of whether the lane is backed up or moving (its end).
     */
    pickup_length: z.union([z.literal(0.5), z.literal(1)]).default(1).describe("The length of belt from which the inserter can take items, in tiles: 1 on a straight belt, 0.5 at an underground belt end."),
    /** Physical approach and endpoint; required for manual underground pickups. */
    pickup_layout: z.enum(BELT_PICKUP_LAYOUTS).optional().describe("The layout of the belt at the pickup, which a manual underground pickup must have."),
    path_position: BeltPathPositionSchema.optional().describe("Pickup midpoints in tiles along the belt path, by configured lane."),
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
     * Sidecar 0.13.0 marks a drop whose stream side-loads onto a belt that is fed from behind, `tiles` along the belt
     * from the drop. It is a note for the result and changes nothing in the clock (docs/game-data-and-scope.md).
     */
    drop_capture: SideLoadedDropCaptureSchema.optional().describe("A note from the blueprint import that the drop side-loads onto another belt; it does not change the clock."),
    /**
     * The way the belt runs at the drop tile (DirectionSchema, the cardinal ones), which Sidecar 0.14.0 exports. It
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

export { TargetType };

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
    /** Where the inserter stands and the way it faces (MapPositionSchema, DirectionSchema). Sidecar 0.12.0 exports them. */
    position: MapPositionSchema.optional().describe("Where the inserter is in the game, in tiles, from the blueprint."),
    direction: DirectionSchema.optional().describe("The direction that the inserter faces: 0 north, 4 east, 8 south, 12 west."),
});

/** Input may omit pickup length; schema parsing and entity construction both resolve it to 1. */
type InserterBeltSource = z.output<typeof InserterBeltSourceConfigSchema>;
export type InserterConfig = Omit<z.infer<typeof InserterConfigSchema>, "source"> & {
    source: Exclude<z.output<typeof InserterConfigSchema>["source"], InserterBeltSource>
        | (Omit<InserterBeltSource, "pickup_length"> & Partial<Pick<InserterBeltSource, "pickup_length">>);
};

// ============================================================================
// Belt Configuration
// ============================================================================

const BeltTypeSchema = z.enum([
    BeltType.TRANSPORT_BELT,
    BeltType.FAST_TRANSPORT_BELT,
    BeltType.EXPRESS_TRANSPORT_BELT,
    BeltType.TURBO_TRANSPORT_BELT
]);

/**
 * What happens to an item at the downstream end of a lane, as `LaneEnd` in entities/traits/lane-facts.ts has it. A dead
 * end holds the items until a hand takes them; an infinite end takes every item that reaches it, at the lane's capacity
 * (which follows the belt and the stack size); "unknown" is an end that the build does not show. The words of the lane
 * end before the infinite end are refused (infinite-end.ts).
 */
const LaneEndConfigSchema = withoutOutletWords(z.discriminatedUnion("kind", [
    z.object({
        kind: z.literal("dead_end").describe("dead_end: the lane stops, and the items stay on it until a hand takes them."),
    }),
    z.object({
        kind: z.literal("infinite").describe("infinite: the lane continues, and every item that no hand takes moves on, as into an infinity chest."),
    }),
    z.object({
        kind: z.literal("unknown").describe("unknown: the configuration does not know the end of the lane."),
    }),
]));

/**
 * The way the items on a belt move along the row of copies, as a cardinal direction of the game (DirectionSchema): 0 north,
 * 4 east, 8 south, 12 west. Where the belt turns at a pickup, it is the way of the run past the copies, not of the pickup
 * piece.
 */
const BeltFlowDirectionConfigSchema = z.union([z.literal(0), z.literal(4), z.literal(8), z.literal(12)]);

/** Whether every copy of the unit takes from the same lane, or each copy has a lane of its own (`LaneSharing`) */
const LaneSharingConfigSchema = z.enum(["shared", "per_copy"]);

/**
 * One lane of a belt. The lane facts (`supply_rate`, `lane_end`, `sharing`) are optional, and each one is read alone:
 * a fact that the lane does not state is derived as entities/traits/lane-facts.ts `laneFactsOf` says. The way the items
 * move is the belt's `flow_direction`: both lanes of a belt move the same way. A field without a
 * default, so that a config that states none is written back without them.
 */
const BeltLaneConfigSchema = z.object({
    ingredient: ItemRefSchema.nullable().default(null).describe("The item on the lane. Null or omitted when the lane is empty."),
    stack_size: z.number().int().positive().describe("The number of items in each stack on the lane."),
    supply_rate: z.number().positive().optional().describe("The items per second that come onto the lane where it starts. Outside supply defaults to the lane's capacity. A drill-fed lane omits this field and gets all its stone from the drill."),
    lane_end: LaneEndConfigSchema.optional().describe("The end of the lane. Without it, the role of the lane sets the end: an input or a buffer lane is a dead end, an output lane is an infinite end."),
    sharing: LaneSharingConfigSchema.optional().describe("shared (default): all copies take from or drop onto this lane. per_copy: each copy has a lane of its own."),
    /**
     * The supply length: the belt before copy 1's pickup, in tiles along the flow from the middle of the first tile where the
     * items come onto the lane (the most upstream feeder) to the middle of copy 1's pickup tile (the most upstream taker of
     * the config's copy). The run of the copies starts the lane there (crafting/shared-lane-model.ts `sharedLaneLayoutOf`),
     * full, so the stock on it is the game's, and a supply stop stops the items there. Without it the lane starts 1 tile
     * before copy 1's pickup.
     */
    supply_tiles: z.number().finite().positive().optional().describe("The belt before copy 1's pickup, in tiles: from the middle of the first tile where the items come onto the lane "
        + "to the middle of copy 1's pickup tile, along the flow. Without it, the items come onto the lane 1 tile before copy 1's pickup."),
    /**
     * Where the game cuts the lane into lines: the middle of each underground entrance that has an exit after it, in tiles
     * along the lane from the middle of copy 1's pickup tile (the most upstream taker of the config's copy), upstream
     * negative, from upstream to downstream. A lane that states them runs as lines cut there (state/shared-lane.ts
     * `SharedLaneLines`), so that a stack can wait one tick at an entrance as in the game; without them the lane is one line.
     * An entrance at or upstream of where the lane starts in the run of the copies is left out. Read only on a lane the
     * copies share that ends in a dead end: any other lane runs as one line.
     */
    underground_entrances: z.array(z.number().finite()).optional().describe("The underground entrances of a lane that the copies share: the middle of each "
        + "entrance that has an exit after it, in tiles along the lane from the middle of copy 1's pickup tile, upstream negative, from upstream to downstream. "
        + "A stack waits one tick at an entrance as in the game. Read only on a shared lane with a dead end. Without it, the lane runs as one line."),
});

const ExportBeltLaneConfigSchema = BeltLaneConfigSchema.extend({
    /** Items per second taken off this lane by consumers outside the config */
    consumption_per_second: z.number().positive().optional().describe("The items per second that entities outside the configuration take off this lane."),
});

const NormalBeltConfigSchema = z.object({
    id: z.number().int().positive().describe("The number that identifies the belt in the configuration."),
    type: BeltTypeSchema.describe("The prototype name of the belt."),
    strategy: z.literal(BeltStrategy.NORMAL).optional().describe("normal (default): only the build takes items off the belt."),
    flow_direction: BeltFlowDirectionConfigSchema.optional().describe("The direction in which the belt flows along the row of copies: 0 north, 4 east, 8 south, 12 west. Without it, the check runs the items in the two directions along the copies. A direction across copy_offset, on a lane that the copies share, is refused."),
    lanes: z.tuple([BeltLaneConfigSchema, BeltLaneConfigSchema])
        .describe("The two lanes of the belt, the left lane in the direction of travel first. A lane with no item has a null ingredient.")
});

const ExportBeltConfigSchema = z.object({
    id: z.number().int().positive().describe("The number that identifies the belt in the configuration."),
    type: BeltTypeSchema.describe("The prototype name of the belt."),
    strategy: z.literal(BeltStrategy.EXPORT).describe("export: entities outside the configuration also take items off the belt."),
    flow_direction: BeltFlowDirectionConfigSchema.optional().describe("The direction in which the belt flows along the row of copies: 0 north, 4 east, 8 south, 12 west. Without it, the check runs the items in the two directions along the copies. A direction across copy_offset, on a lane that the copies share, is refused."),
    lanes: z.tuple([ExportBeltLaneConfigSchema, ExportBeltLaneConfigSchema])
        .describe("The two lanes of the belt, the left lane in the direction of travel first. A lane with no item has a null ingredient.")
});

export const BeltConfigSchema = z.union([NormalBeltConfigSchema, ExportBeltConfigSchema]);

export type BeltConfig = z.infer<typeof BeltConfigSchema>;

// ============================================================================
// Chest Configuration
// ============================================================================

export const BufferChestConfigSchema = z.object({
    type: z.literal(ChestType.BUFFER_CHEST).describe("A chest that holds one item."),

    id: z.number().int().positive().describe("The number that identifies the chest in the configuration."),
    storage_size: z.number().int().positive().describe("The number of slots of the chest."),
    /**
     * The single item type this chest is filtered to hold.
     * Chests only support one item type for simplicity.
     */
    item_filter: ItemRefSchema.describe("The name of the one item that the chest holds."),
    /** The chest's prototype name in the game data ("steel-chest"), which the clock's descriptions show as its icon; without it they name it by its id. Sidecar 0.12.0 exports it. */
    prototype: z.string().optional().describe("The prototype name of the chest in the game data, for example \"steel-chest\"."),
    /** Where the chest stands (MapPositionSchema). Sidecar 0.12.0 exports it. */
    position: MapPositionSchema.optional().describe("Where the chest is in the game, in tiles, from the blueprint."),
});

export type BufferChestConfig = z.infer<typeof BufferChestConfigSchema>;


export const InfinityFilterConfigSchema = z.object({
    /**
     * The entity name of the item to request
     */
    item_name: ItemRefSchema.describe("The name of the item that the chest supplies."),
    /**
     * The count of items to request from the infinity chest each time.
     */
    request_count: z.number().int().nonnegative().describe("The number of items that the chest keeps.")
});

export type InfinityFilterConfig = z.infer<typeof InfinityFilterConfigSchema>;
/**
 * Constant supplies and optional disposal of unfiltered incoming items.
 * 
 * This can be a requester chest, an infinity chest, a buffer chest, etc.
 * 
 * It can also be used to mock an input to a machine that is always available.
 */
export const InfinityChestConfigSchema = z.object({
    type: z.literal(ChestType.INFINITY_CHEST).describe("A chest that supplies items without end."),
    id: z.number().int().positive().describe("The number that identifies the chest in the configuration."),
    item_filter: z.array(InfinityFilterConfigSchema).default([]).describe("The items that the chest supplies."),
    /** Remove incoming items that are not configured supplies. Omitted in legacy builds. */
    remove_unfiltered_items: z.boolean().optional().describe("Whether the chest removes the items that are not in its filters."),
    /** Where the chest stands (MapPositionSchema). Sidecar 0.12.0 exports it. */
    position: MapPositionSchema.optional().describe("Where the chest is in the game, in tiles, from the blueprint."),
});

export type InfinityChestConfig = z.infer<typeof InfinityChestConfigSchema>;

const QualityNameSchema = MachineQualitySchema;

/** `storage_size` on a chest whose slots come from the game data: refused, not read as an override */
const storage_size_refused = z.custom<never>(() => false, {
    error: "`storage_size` is refused on a car, a tank, a cargo wagon or a rocket silo: their slots come from the game "
        + "data (a cargo wagon's by its `quality`)",
}).optional();

const BOTH_IN_SLOT_FILTER = "a slot filter names an item or is `blocked: true`, not both";

/** A slot that takes one item only, or none at all */
const SlotFilterConfigSchema = z.union([
    z.object({
        /** The slot, from 1 */
        slot: z.number().int().positive().describe("The slot number, from 1."),
        /** The only item the slot takes */
        item: ItemRefSchema.describe("The only item that the slot takes."),
        blocked: z.never({ error: BOTH_IN_SLOT_FILTER }).optional().describe("Not used with item."),
    }),
    z.object({
        /** The slot, from 1 */
        slot: z.number().int().positive().describe("The slot number, from 1."),
        /** The slot takes no item, as with the game's no-item or deconstruction planner filter */
        blocked: z.literal(true).describe("The slot takes no item."),
        item: z.never({ error: BOTH_IN_SLOT_FILTER }).optional().describe("Not used with blocked."),
    }),
]);

export const SlotContentConfigSchema = z.object({
    /** The slot, from 1 */
    slot: z.number().int().positive().describe("The slot number, from 1."),
    item: ItemRefSchema.describe("The name of the item in the slot."),
    /** At most the item's stack size */
    count: z.number().int().positive().describe("The number of items in the slot, at most one stack."),
});

export type SlotContentConfig = z.infer<typeof SlotContentConfigSchema>;

const slot_container_fields = {
    id: z.number().int().positive().describe("The number that identifies the entity in the configuration."),
    /** Slots that take one item only, or none when blocked; the other slots take any item */
    slot_filters: z.array(SlotFilterConfigSchema).optional().describe("The slots that take one item only, or no item."),
    /** What the container holds when the build starts, slot by slot; empty without it */
    contents: z.array(SlotContentConfigSchema).optional().describe("The items that the entity holds when the build starts."),
    storage_size: storage_size_refused.describe("Not used: the game data gives the slots, and the generator refuses a configuration with this field."),
    /** Where it stands (MapPositionSchema). Sidecar 0.12.0 exports it. */
    position: MapPositionSchema.optional().describe("Where the entity is in the game, in tiles, from the blueprint."),
};

/** A car as a chest: the slots of its trunk, from the game data */
export const CarConfigSchema = z.object({ type: z.literal(ChestType.CAR).describe("A car, used as a chest."), ...slot_container_fields });
/** A tank as a chest: the slots of its trunk, from the game data */
export const TankConfigSchema = z.object({ type: z.literal(ChestType.TANK).describe("A tank, used as a chest."), ...slot_container_fields });
/** A cargo wagon standing still, as a chest: its slots from the game data and its quality */
export const CargoWagonConfigSchema = z.object({
    type: z.literal(ChestType.CARGO_WAGON).describe("A cargo wagon that does not move, used as a chest."),
    ...slot_container_fields,
    /** The wagon's quality (default "normal"), which sets its slots */
    quality: QualityNameSchema.optional().describe("The quality of the wagon, which sets its slots; the default is \"normal\"."),
});

export type CarConfig = z.infer<typeof CarConfigSchema>;
export type TankConfig = z.infer<typeof TankConfigSchema>;
export type CargoWagonConfig = z.infer<typeof CargoWagonConfigSchema>;
export type SlotContainerConfig = CarConfig | TankConfig | CargoWagonConfig;

export const ItemCountConfigSchema = z.object({
    item: ItemRefSchema.describe("The name of the item."),
    count: z.number().int().positive().describe("The number of items."),
});

/**
 * A rocket silo as a chest. It takes any item into its rocket inventory, as far as the rocket lifts its weight, and its
 * recipe's ingredients into its input slots, up to the automated insertion limit. No craft is run.
 */
export const RocketSiloConfigSchema = z.object({
    type: z.literal(ChestType.ROCKET_SILO).describe("A rocket silo, used as a chest."),
    id: z.number().int().positive().describe("The number that identifies the rocket silo in the configuration."),
    /**
     * The quality of its rocket part recipe (default "normal"). Of any other quality, the ingredients the build brings
     * (all of normal quality) go into the rocket inventory instead of the input slots.
     */
    recipe_quality: QualityNameSchema.optional().describe("The quality of the rocket part recipe; the default is \"normal\"."),
    /** Its crafting speed with modules and beacons (default the game data's, 1), which sets the insertion limit */
    crafting_speed: z.number().positive().optional().describe("The crafting speed of the rocket silo, which sets its automated insertion limit."),
    /** Its productivity; no craft is run, so it changes nothing yet */
    productivity: z.number().min(0).optional().describe("The productivity bonus of the rocket silo, which changes nothing at this time."),
    /** What it holds when the build starts, placed as an inserter would place it */
    contents: z.array(ItemCountConfigSchema).optional().describe("The items that the rocket silo holds when the build starts."),
    storage_size: storage_size_refused.describe("Not used: the game data gives the slots, and the generator refuses a configuration with this field."),
    /** Where it stands (MapPositionSchema). Sidecar 0.12.0 exports it. */
    position: MapPositionSchema.optional().describe("Where the rocket silo is in the game, in tiles, from the blueprint."),
});

export type RocketSiloConfig = z.infer<typeof RocketSiloConfigSchema>;

export const ChestConfigSchema = z.discriminatedUnion("type", [
    BufferChestConfigSchema,
    InfinityChestConfigSchema,
    CarConfigSchema,
    TankConfigSchema,
    CargoWagonConfigSchema,
    RocketSiloConfigSchema,
]);

export type ChestConfig = z.infer<typeof ChestConfigSchema>;

// ============================================================================
// Config Overrides
// ============================================================================

/**
 * The belt settings of the overrides from before each lane stated its end: `backed_up_belts` and, before it,
 * `non_moving_belts`. Neither is read; a config that states one, with any value, is refused with a message that names the
 * field and says to state the end of each lane, so that no lane takes another end without a word.
 */
const RETIRED_BELT_SETTINGS = ["backed_up_belts", "non_moving_belts"] as const;

function refuseRetiredBeltSettings(value: unknown, context: z.RefinementCtx): void {
    if (typeof value !== "object" || value === null) return;
    for (const key of RETIRED_BELT_SETTINGS) {
        if (!(key in value)) continue;
        context.addIssue({ code: "custom", path: [key],
            message: `\`overrides.${key}\` is not read. State the end of each lane instead: \`"lane_end": {"kind": "dead_end"}\` where the belt is backed up, \`{"kind": "infinite"}\` where it moves.` });
    }
}

/**
 * The retired period settings of the overrides (`lcm`, `ignored_lcm_ingredients`; config/format.ts): a config that states
 * either, with any value, is refused with one message that names each. The raw keys are read here, before the object below
 * drops them. The message stands alone (`standalone`): it names the setting itself, so no field path is put before it.
 */
function refuseRetiredPeriodSettings(value: unknown, context: z.RefinementCtx): void {
    const retired = retiredPeriodSettingsIn(value);
    if (retired.length > 0) context.addIssue({ code: "custom", message: retiredPeriodSettingMessage(retired), params: { standalone: true } });
}

export const ConfigOverridesSchema = z.unknown().superRefine(refuseRetiredBeltSettings).superRefine(refuseRetiredPeriodSettings).pipe(z.object({
    /**
     * Forces the number of output swings per crafting cycle. Without it the generator picks the count and lowers it
     * until the output is stable.
     */
    terminal_swing_count: z.number().int().positive().optional().describe("The number of output swings in each output cycle; without it, the generator chooses the number."),
    /**
     * Run the four searches for every build: observed windows, uneven output swings, shifted swings and full-hand
     * output swings. They take most of the time of a generation.
     *
     * By default they only run when no clock made without a search can be selected as stable. Where one can, a
     * search may still find a stable clock with fewer wake-ups; when enabled, the searches run for that too.
     *
     * @default false
     */
    search_for_fewer_wake_ups: z.boolean().optional().describe("Whether the generator always does the four searches, to find a clock with fewer wakeups."),
    /**
     * Try every clock from other starts than the plain cold start of the staged scaffold too: with the clock standing 30,
     * 300, 700 and 1000 ticks into its window cycle at the first tick, and with the inserters that compete for one machine's
     * product served in ascending config ids and in two random orders. The clock is stable when it reaches its target
     * from every start, start-dependent when it does from some, unstable when it does from none; a start-dependent
     * clock is listed with where it reaches its target and where it settles elsewhere.
     *
     * By default every clock is judged from the start `judged_start` names alone, and the generator says that start
     * dependence was not checked. Takes a few more long runs of every clock.
     *
     * @default false
     */
    check_start_dependence: z.boolean().optional().describe("Whether the generator tests each clock from more starts than the one it is judged from (judged_start)."),
    /**
     * The start the clocks are judged from. "cold": the machines, buffers and hands are empty when the clock starts at its
     * tick 0, the belts and chests are the supplies they always are, and a machine that makes its own ingredient is given
     * its kick start (see `kick_start_items`). "backpressure": the part of the build that no clock controls is first run
     * until it has settled, with every clocked inserter and drill held off, as a staged scaffold in the game has settled
     * before its clock starts, and the clock starts from there. The runs that make the clock's windows start cold in both.
     *
     * @default "backpressure"
     */
    judged_start: z.enum(["cold", "backpressure"]).optional().describe("The start every clock is judged from: the backpressure start (the default: the unclocked part of the build filled until it settles, then the clock), or the cold start."),
    /**
     * Make the disturbance trials again on the copies that share a lane, where the copies share one: a supply stop closes
     * the entry of each shared lane that carries the item, so that the lane drains, and after each trial every copy has to
     * be back at the expected output of one copy. Made for a clock that gets back from every loss on one copy and keeps
     * every copy at its target on the shared lanes. Set false to try one copy only.
     *
     * @default true
     */
    disturbance_trials_on_copies: z.boolean().optional().describe("Whether the generator makes the disturbance trials again on the copies that share a lane."),
    /**
     * Items of its own product a machine whose recipe makes its own ingredient (pentapod eggs) is given once when a clock
     * starts on the staged scaffold: the loop cannot start itself, so the scaffold's machines get their kick start by hand.
     *
     * @default 200
     */
    kick_start_items: z.number().int().nonnegative().optional().describe("The kick start: the number of its own product that a machine gets before its clock starts, when its recipe uses that product."),
    /**
     * Derive every non-output inserter's clock window from how it behaves when only the output
     * inserters are clocked, then verify the result with a clock-only (as-built) simulation.
     * Replaces the heuristic window trimming; the result is marked unstable when no padding passes.
     * 
     * @default false
     */
    derive_clock_windows: z.boolean().optional().describe("Whether the generator finds the enable windows of other inserters from a run in which only the output inserters have a clock."),
}));

export type ConfigOverrides = z.infer<typeof ConfigOverridesSchema>;

export type JudgedStart = NonNullable<ConfigOverrides["judged_start"]>;

/** The start a clock is judged from where the config names none (`overrides.judged_start`) */
export const DEFAULT_JUDGED_START: JudgedStart = "backpressure";

/** The start the clocks of a config are judged from: its `overrides.judged_start`, else the default */
export function judgedStartOf(overrides: ConfigOverrides | undefined): JudgedStart {
    return overrides?.judged_start ?? DEFAULT_JUDGED_START;
}

// ============================================================================
// Root Config
// ============================================================================

const config_fields = z.object({
    setpoint: TargetProductionRateConfigSchema.describe("The setpoint: the product that the build must make, and the rate it must hold. The clock never changes it."),
    machines: z.array(MachineConfigurationSchema).describe("The machines of the build."),
    drills: DrillsConfigSchema.optional().describe("The mining drills of the build."),
    inserters: z.array(InserterConfigSchema).describe("The inserters of the build."),
    belts: z.array(BeltConfigSchema).describe("The belts of the build."),
    chests: z.array(ChestConfigSchema).optional().describe("The chests of the build, and the cars, tanks, cargo wagons and rocket silos that it uses as chests."),
    overrides: ConfigOverridesSchema.optional().describe("Settings that replace what the generator chooses for the configuration."),
    /**
     * The belts from the copies' output inserters to the infinite end, in tiles (config/output-belt.ts). The run of the copies
     * moves the output on it (crafting/output-belt-run.ts).
     */
    output_belt: OutputBeltSchema.optional().describe("The output belt: the side belt that each copy's output inserter drops on, and the stretches "
        + "of belt from the copies to the infinite end, in tiles. The run of the copies moves the output on it, and an output blockage shuts its infinite end."),
    /**
     * The output lines that the import reads from the blueprint: the join model's layout written out as data, with the drops of
     * the output inserters on it (config/output-lines.ts). The import writes it; a hand config states `output_belt` instead.
     */
    output_lines: OutputLinesSchema.optional().describe("The output lines: the belt lines from the output inserters to where the items leave the build, "
        + "as the import reads them from the blueprint. The import writes this section; a config written by hand states output_belt instead. "
        + "A config states output_belt or output_lines, not both."),
    fluid_topology: FluidTopologySchema.optional(),
    research: ResearchBlockSchema.optional().describe("The research that the values of the build were made with. Nothing reads it when the clock is made."),
});

type ConfigWithOptionalSetpoint = Omit<z.output<typeof config_fields>, "setpoint"> & { setpoint?: TargetProductionRateConfig };

function validateConfigFields(config: ConfigWithOptionalSetpoint, context: z.RefinementCtx) {
    for (const problem of drillBeltProblems(config)) {
        context.addIssue({ code: "custom", ...problem });
    }
    // a setpoint counts one output of one recipe, and the engine counts the one it counts today: a pick of another output,
    // or of a recipe that has no item result, is refused with the code and its data (the page words it)
    if (FactorioDataService.isAvailable() && config.setpoint !== undefined) {
        const { item, counts } = config.setpoint;
        const recipes = config.machines.map(machine => machine.recipe.name);
        const fluid = FactorioDataService.isFluid(item.name);
        if (fluid && item.quality !== "normal") {
            context.addIssue({ code: "custom", path: ["setpoint", "item"],
                message: `Fluid "${FactorioDataService.prototypeDisplayName(item.name)}" has no quality; use normal.` });
        } else {
            const invalid_item = !fluid && !FactorioDataService.isItem(item.name);
            const recipe = invalid_item && counts !== "destroyed" && recipes.includes(item.name)
                ? FactorioDataService.findRecipe(item.name) : undefined;
            const reason = invalid_item
                ? unsupportedFluidRefusalOf(recipe, item) ?? { code: "not-an-item-or-fluid" as const, name: item.name }
                : refusalOfFluidSetpoint(item, counts, recipes, config.fluid_topology)
                    ?? (counts === "destroyed" ? null : refusalOfSetpoint(item, config.machines));
            if (reason !== null) {
                context.addIssue({ code: "custom", path: ["setpoint", "item"], params: { reason },
                    message: reasonString(reason, item => FactorioDataService.itemErrorLabel(item)) });
            }
        }
    }
    if (config.output_belt !== undefined && config.setpoint !== undefined) {
        const { item, copy_offset } = config.setpoint;
        // the output inserters of a copy: those that drop the target item onto a belt that carries it
        const outputs = config.inserters.filter(inserter => inserter.sink.type === TargetType.BELT && config.belts.some(belt =>
            belt.id === inserter.sink.id && belt.lanes.some(lane => sameItem(lane.ingredient, item)))).length;
        for (const problem of outputBeltProblems(config.output_belt, copy_offset, outputs)) {
            context.addIssue({ code: "custom", path: ["output_belt", ...problem.path], message: problem.message });
        }
    }
    if (config.output_belt !== undefined && config.output_lines !== undefined) {
        context.addIssue({ code: "custom", path: ["output_lines"], message: "The config states output_belt and output_lines. A config states one of them: "
            + "output_lines is what the import reads from the blueprint, output_belt is written by hand. Remove one." });
    } else if (config.output_lines !== undefined) {
        for (const problem of outputLinesProblems(config.output_lines, config)) {
            context.addIssue({ code: "custom", path: ["output_lines", ...problem.path], message: problem.message });
        }
    }
    config.inserters.forEach((inserter, index) => {
        if (inserter.source.type === TargetType.BELT && inserter.source.path_position !== undefined) {
            const path = ["inserters", index, "source", "path_position"];
            const lane_count = config.belts.find(belt => belt.id === inserter.source.id)?.lanes.length ?? 0;
            if ((config.setpoint?.copies ?? 1) > 1) {
                context.addIssue({ code: "custom", path, message: "Pickup path positions require one copy or less." });
            }
            for (const lane of ["1", "2"] as const) {
                if (inserter.source.path_position[lane] !== undefined && Number(lane) > lane_count) {
                    context.addIssue({ code: "custom", path: [...path, lane], message: "Pickup path position names a lane the belt does not have." });
                }
            }
        }
        if (inserter.source.type === TargetType.BELT && (!inserter.source.pickup_capture || inserter.source.pickup_lane_lines !== undefined)) {
            const source = inserter.source;
            const lane_count = config.belts.find(belt => belt.id === source.id)?.lanes.length;
            const problem = pickupLayoutProblem(source, lane_count);
            if (problem) context.addIssue({code: "custom", path: ["inserters", index, "source", "pickup_layout"], message: problem});
        }
        if (inserter.source.type === TargetType.BELT && inserter.source.pickup_capture?.status === "supported") {
            const problem = pickupCaptureProblem(inserter.source);
            if (problem) context.addIssue({code: "custom", path: ["inserters", index, "source", "pickup_capture"], message: problem});
        }
        if (inserter.source.type === TargetType.BELT && inserter.source.drop !== undefined) {
            context.addIssue({
                code: "custom",
                path: ["inserters", index, "source", "drop"],
                message: "`drop` is the spot an inserter drops on a belt: it belongs on the sink, not on the source"
            });
        }
    });
    config.chests?.forEach((chest, index) => {
        // a belt pickup that moves an item into it makes it a chest of that item (belt-buffer.ts), which the scope check judges;
        // so does a belt pickup whose active filters admit none of the belt items, which the scope check refuses
        if (chest.type === ChestType.INFINITY_CHEST && !chest.item_filter.length && !chest.remove_unfiltered_items
            && config.inserters.some(inserter => inserter.sink.type === TargetType.CHEST && inserter.sink.id === chest.id)
            && beltBufferItemsOf(config, chest.id).length === 0 && !isBeltChestOfNoItem(config, chest)) {
            context.addIssue({ code: "custom", path: ["chests", index, "item_filter"], params: { editable_chest_settings: true },
                message: `Chest ${chest.id}: enable Remove unfiltered items to use an empty infinity chest as an output, or configure a filter.` });
        }
    });
    config.machines.forEach((machine, index) => {
        if (machine.result_target === undefined) return;
        const chest_id = machine.result_target.id;
        if (machine.result_target.type === "machine") {
            const target = config.machines.find(target => target.id === machine.result_target!.id);
            const path = ["machines", index, "result_target"];
            if (!target) {
                context.addIssue({ code: "custom", path: [...path, "id"], message: `Machine ${machine.id} places its results into machine ${chest_id}, which is not in the configuration` });
            } else if (target.id === machine.id) {
                context.addIssue({ code: "custom", path, message: `Machine ${machine.id} cannot place its results into itself. Pick the machine at its output side.` });
            }
        } else if (!config.chests?.some(chest => chest.id === chest_id)) {
            context.addIssue({ code: "custom", path: ["machines", index, "result_target", "id"],
                message: `Machine ${machine.id} places its results into chest ${chest_id}, which is not in the configuration` });
        }
        // the prototype's game data says whether it places its results itself; without the data this is checked when it loads
        if (FactorioDataService.isAvailable() && !machinePlacesResults(machine)) {
            context.addIssue({ code: "custom", path: ["machines", index, "result_target"],
                message: `Machine ${machine.id}${machine.prototype === undefined ? " names no prototype, so it" : ` (${machine.prototype})`} `
                    + "does not place its results itself: only a machine that does (a recycler) has a `result_target`; "
                    + "an inserter takes the results out of any other" });
        }
        const silo = machine.result_target.type === "chest" ? config.chests?.find(chest => chest.id === chest_id) : undefined;
        const trapped = silo?.type === ChestType.ROCKET_SILO && FactorioDataService.isAvailable() ? resultsTrappedInSilo(machine, silo) : [];
        if (silo?.type === ChestType.ROCKET_SILO && trapped.length > 0) {
            context.addIssue({ code: "custom", path: ["chests", config.chests!.findIndex(chest => chest.id === chest_id), "recipe_quality"],
                message: `Machine ${machine.id} places ${trapped.map(item => FactorioDataService.itemErrorLabel(item)).join(" and ")} into rocket silo ${chest_id}, whose rocket part recipe takes `
                    + `${trapped.length === 1 ? "it" : "them"} at ${silo.recipe_quality ?? "normal"} quality: ${trapped.length === 1 ? "it goes" : "they go"} into the silo's input slots, `
                    + "where no inserter takes them out, and once those are full the machine stops for good. Set the silo's `recipe_quality` "
                    + "to another quality, so that every result goes into its rocket inventory." });
        }
    });
    config.drills?.configs.forEach((drill, index) => {
        if (drill.target.type !== TargetType.CHEST) return;
        const chest_id = drill.target.id;
        if (!config.chests?.some(chest => chest.id === chest_id)) {
            context.addIssue({ code: "custom", path: ["drills", "configs", index, "target", "id"],
                message: `Drill ${drill.id} drops into chest ${chest_id}, which is not in the configuration` });
        }
        // a drill into a chest is on the windows the generator makes for it (AUTO), on its own (CLOCKED) or always on;
        // a condition needs an inserter's hand to read
        const mode = drill.overrides?.enable_control?.mode;
        if (mode === EnableControlMode.CONDITIONAL) {
            context.addIssue({ code: "custom", path: ["drills", "configs", index, "overrides", "enable_control"],
                message: `Drill ${drill.id} drops into a chest; its override can be AUTO, CLOCKED or ALWAYS, not ${mode}` });
        }
    });
    // what leaves the end of an export lane is its consumption: a lane end beside it would say the same twice, or two things
    config.belts.forEach((belt, belt_index) => {
        (belt.lanes as readonly { consumption_per_second?: number; lane_end?: unknown }[]).forEach((lane, lane_index) => {
            if (lane.consumption_per_second === undefined || lane.lane_end === undefined) return;
            context.addIssue({ code: "custom", path: ["belts", belt_index, "lanes", lane_index, "lane_end"],
                message: `Lane ${lane_index + 1} of belt ${belt.id} states a consumption rate and a lane end. The consumption rate `
                    + "states what leaves the end of the lane. Remove the lane end." });
        });
    });
    // the supply length of a lane: the belt before a pickup of the lane, so a lane with a taker, and longer than half its pickup
    config.belts.forEach((belt, belt_index) => {
        belt.lanes.forEach((lane, lane_index) => {
            if (lane.supply_tiles === undefined) return;
            const path = ["belts", belt_index, "lanes", lane_index, "supply_tiles"];
            const name = `Lane ${lane_index + 1} of belt ${belt.id}`;
            const takers = config.inserters.flatMap(inserter => inserter.source.type === TargetType.BELT && inserter.source.id === belt.id
                && (inserter.filters === undefined || inserter.filters.length === 0
                    || (inserter.filter_mode === "blacklist" ? !inserter.filters.some(item => sameItem(item, lane.ingredient)) : inserter.filters.some(item => sameItem(item, lane.ingredient))))
                ? [inserter.source] : []);
            if (takers.length === 0) {
                context.addIssue({ code: "custom", path, message: `${name} states supply_tiles ${lane.supply_tiles}, and no inserter takes ${lane.ingredient === null ? "an item" : FactorioDataService.itemErrorLabel(lane.ingredient)} from it. `
                    + "The supply length is the belt before the first pickup of a lane. Remove supply_tiles." });
                return;
            }
            const half = Math.max(...takers.map(source => configuredPickupLaneLength(source, lane_index + 1))) / 2;
            if (lane.supply_tiles < half) {
                context.addIssue({ code: "custom", path, message: `${name} states supply_tiles ${lane.supply_tiles}, less than half the pickup of an inserter that takes from it `
                    + `(${half} tiles): the items would come onto the lane inside the pickup. State the tiles from the middle of the first tile where the items come `
                    + "onto the lane to the middle of copy 1's pickup tile." });
            }
        });
    });
    // the underground entrances of a lane: some, in order. A lane each copy has to itself, or one that does not end in a
    // dead end, runs as one line whatever it states (shared-lane-model.ts `installSharedLanes`), so that a lane end or a
    // sharing chosen on the page never meets a refusal of a field the page does not show
    config.belts.forEach((belt, belt_index) => {
        (belt.lanes as readonly { underground_entrances?: number[] }[]).forEach((lane, lane_index) => {
            const entrances = lane.underground_entrances;
            if (entrances === undefined) return;
            const path = ["belts", belt_index, "lanes", lane_index, "underground_entrances"];
            const name = `Lane ${lane_index + 1} of belt ${belt.id}`;
            if (entrances.length === 0) {
                context.addIssue({ code: "custom", path, message: `${name} states no underground entrance. Remove underground_entrances from a lane with no `
                    + "underground belt, or write the middle of each entrance that has an exit after it." });
            }
            if (entrances.some((entrance, at) => at > 0 && entrance <= entrances[at - 1])) {
                context.addIssue({ code: "custom", path, message: `${name} states its underground entrances out of order or more than once. Write each entrance `
                    + "once, in tiles along the lane from the middle of copy 1's pickup tile, from upstream to downstream." });
            }
        });
    });
    // a drop spot is all or none per belt: the lane rule needs every stack on it
    const dropping = config.inserters.flatMap((inserter, index) =>
        inserter.sink.type === TargetType.BELT ? [{ inserter, index, sink: inserter.sink }] : []);
    for (const belt_id of new Set(dropping.map(it => it.sink.id))) {
        const on_belt = dropping.filter(it => it.sink.id === belt_id);
        const belt = config.belts.find(it => it.id === belt_id);
        const front_ends = new Map<number, number>();
        for (const { sink, index } of on_belt) {
            const drop = sink.drop;
            if (drop?.front_end_position === undefined) continue;
            const end = drop.front_end_position;
            const path = ["inserters", index, "sink", "drop", "front_end_position"];
            if (!(end - 1 <= drop.position && drop.position < end)) {
                context.addIssue({ code: "custom", path, message: "The front drop position must be on the last tile of the belt." });
                continue;
            }
            if (belt !== undefined && belt.type !== BeltType.TURBO_TRANSPORT_BELT) {
                context.addIssue({ code: "custom", path, message: "sink.drop.front_end_position is supported only on turbo belts." });
                continue;
            }
            const laneUnits = (tiles: number) => Math.sign(tiles) * Math.round(Math.abs(tiles) * 256);
            const end_units = laneUnits(end);
            const position_units = laneUnits(drop.position);
            if (!Number.isFinite(end_units) || !Number.isFinite(position_units) || end_units - position_units !== 179) {
                context.addIssue({
                    code: "custom", path,
                    message: `sink.drop.front_end_position: position ${drop.position} must be 179/256 tile before the end after rounding.`,
                });
                continue;
            }
            const lane = dropSpotLaneOf(drop);
            const previous = front_ends.get(lane);
            if (previous !== undefined && previous !== end) {
                context.addIssue({ code: "custom", path, message: `Lane ${lane} of belt ${belt_id} has conflicting front end positions.` });
            } else {
                front_ends.set(lane, end);
            }
        }
        for (const { sink, index } of on_belt) {
            const drop = sink.drop;
            if (drop === undefined) continue;
            const lane = dropSpotLaneOf(drop);
            const end = front_ends.get(lane);
            if (end !== undefined && drop.position > end) {
                context.addIssue({
                    code: "custom", path: ["inserters", index, "sink", "drop", "position"],
                    message: `The drop is beyond the end of lane ${lane} of belt ${belt_id}.`
                });
            }
        }
        // an either-lane belt: the drops onto it all name a lane or none does, and it lists their item on lane 1 only
        const spots = on_belt.flatMap(it => it.sink.drop !== undefined ? [{ ...it, drop: it.sink.drop }] : []);
        const unnamed = spots.filter(it => it.drop.lane === undefined);
        if (unnamed.length > 0 && unnamed.length < spots.length) {
            context.addIssue({ code: "custom", path: ["inserters", unnamed[0].index, "sink", "drop", "lane"],
                message: `Give every drop onto belt ${belt_id} a lane, or none.` });
        }
        if (unnamed.length > 0 && belt !== undefined && (belt.lanes[0].ingredient === null || belt.lanes[1].ingredient !== null)) {
            context.addIssue({ code: "custom", path: ["belts", config.belts.indexOf(belt), "lanes"],
                message: "A belt whose drops name no lane lists its item on lane 1 and leaves lane 2 empty." });
        }
        const without = on_belt.filter(it => it.sink.drop === undefined);
        if (without.length === on_belt.length || without.length === 0) {
            continue;
        }
        const names = without.map(it => it.inserter.id !== undefined ? String(it.inserter.id) : `at index ${it.index}`);
        context.addIssue({
            code: "custom",
            path: ["inserters", without[0].index, "sink", "drop"],
            message: `Belt ${belt_id}: inserter ${names.join(", ")} drop(s) on it without \`drop\`, while others have it; ` +
                "give every inserter that drops on a belt a `drop` (position, and lane where known), or none"
        });
    }
}

export const ConfigSchema = z.preprocess(normalizePickupCaptureConfig, config_fields.superRefine(validateConfigFields));

/** Validate pasted build rows before a setpoint is chosen for a repeat. */
export const RepeatedUnitConfigSchema = z.preprocess(normalizePickupCaptureConfig,
    config_fields.omit({ output_belt: true }).partial({ setpoint: true }).superRefine(validateConfigFields));

/** Parsed configs have explicit pickup geometry on every belt source. */
export type ParsedConfig = z.infer<typeof ConfigSchema>;
/** Public engine inputs also accept inserters whose pickup length uses the straight-belt default. */
export type Config = Omit<ParsedConfig, "inserters"> & { inserters: InserterConfig[] };
