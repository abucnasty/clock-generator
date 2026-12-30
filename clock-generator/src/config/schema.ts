import { configuredPickupLaneLength, malformedPickupLines, pickupLayoutProblem } from '../common/belt-pickup-layout';
import { BETWEEN_FIELDS } from './between-fields';
import { normalizePickupCaptureConfig, pickupCaptureProblem } from './pickup-capture';
import { z } from 'zod';
import { retiredPeriodSettingMessage, retiredPeriodSettingsIn } from './format';
import { BeltType, BeltStrategy, ChestType } from '../common/entity-types';
import { EnableControlMode, TargetType } from '../common/enable-control-types';
import { reasonString } from './setpoint-refusal';
import { refusalOfFluidSetpoint, refusalOfSetpoint, unsupportedFluidRefusalOf } from './setpoint-check';
import { FactorioDataService } from '../data/factorio-data-service';
import { sameItem } from '../data/item-ref';
import { machinePlacesResults } from './machine-prototype';
import { OutputBeltSchema, outputBeltProblems } from './output-belt';
import { OutputLinesSchema, outputLinesProblems } from './output-lines';
import { FluidTopologySchema } from './fluid-topology';
import { ResearchBlockSchema } from './research-block';
import { withoutOutletWords } from './infinite-end';
import { beltBufferItemsOf, isBeltChestOfNoItem } from './belt-buffer';
import { removedCargoProblem } from './removed-cargo';
import { withReadablePastedBuild } from './readable-pasted-build';
import { drillBeltProblems } from './drill-belt';
import { dropSpotLaneOf } from '../common/belt-drop-spot';
import { DrillsConfigSchema, EntityNumberSchema, InserterConfigSchema, ItemQualitySchema, ItemRefSchema, MachineConfigurationSchema, MapPositionSchema, TargetProductionRateConfigSchema } from './schema-entities';
import type { InserterConfig, TargetProductionRateConfig } from './schema-entities';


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
export const BeltFlowDirectionConfigSchema = z.union([z.literal(0), z.literal(4), z.literal(8), z.literal(12)]);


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
     * the config's copy). The run of the copies starts the lane there (crafting/shared-lanes/shared-lane-layout.ts `sharedLaneLayoutOf`),
     * full, so the stock on it is the game's, and a supply stop stops the items there. Without it the lane starts 1 tile
     * before copy 1's pickup.
     */
    supply_tiles: z.number().finite().positive().optional().describe("The belt before copy 1's pickup, in tiles: from the middle of the first tile where the items come onto the lane "
        + "to the middle of copy 1's pickup tile, along the flow. Without it, the items come onto the lane 1 tile before copy 1's pickup."),
    /**
     * Where the game cuts the lane into lines: the middle of each underground entrance that has an exit after it, in tiles
     * along the lane from the middle of copy 1's pickup tile (the most upstream taker of the config's copy), upstream
     * negative, from upstream to downstream. A lane that states them runs as lines cut there
     * (world/belts/shared_lane.rs of the core), so that a stack can wait one tick at an entrance as in the game; without them the lane is one line.
     * An entrance at or upstream of where the lane starts in the run of the copies is left out, and so is one at or past the
     * last copy's reach. Read only on a lane the copies share that ends in a dead end: any other lane runs as one line.
     */
    underground_entrances: z.array(z.number().finite()).optional().describe("The underground entrances of a lane that the copies share: the middle of each "
        + "entrance that has an exit after it, in tiles along the lane from the middle of copy 1's pickup tile, upstream negative, from upstream to downstream. "
        + "A stack waits one tick at an entrance as in the game. Read only on a shared lane with a dead end. Without it, the lane runs as one line."),
});


export const ExportBeltLaneConfigSchema = BeltLaneConfigSchema.extend({
    /** Items per second taken off this lane by consumers outside the config */
    consumption_per_second: z.number().positive().optional().describe("The items per second that entities outside the configuration take off this lane."),
});


const NormalBeltConfigSchema = z.object({
    id: z.number().int().positive().describe("The number that identifies the belt in the configuration."),
    type: BeltTypeSchema.describe("The prototype name of the belt."),
    strategy: z.literal(BeltStrategy.NORMAL).optional().describe("normal (default): only the build takes items off the belt."),
    flow_direction: BeltFlowDirectionConfigSchema.optional().describe("The direction in which the belt flows along the row of copies: 0 north, 4 east, 8 south, 12 west. Without it, the check runs the items in the two directions along the copies. A direction across copy_offset, on a lane that the copies share, is refused."),
    entity_number: EntityNumberSchema.optional().describe("The lowest number of the belt's pieces in the blueprint of pasted_build."),
    lanes: z.tuple([BeltLaneConfigSchema, BeltLaneConfigSchema])
        .describe("The two lanes of the belt, the left lane in the direction of travel first. A lane with no item has a null ingredient.")
});


const ExportBeltConfigSchema = z.object({
    id: z.number().int().positive().describe("The number that identifies the belt in the configuration."),
    type: BeltTypeSchema.describe("The prototype name of the belt."),
    strategy: z.literal(BeltStrategy.EXPORT).describe("export: entities outside the configuration also take items off the belt."),
    flow_direction: BeltFlowDirectionConfigSchema.optional().describe("The direction in which the belt flows along the row of copies: 0 north, 4 east, 8 south, 12 west. Without it, the check runs the items in the two directions along the copies. A direction across copy_offset, on a lane that the copies share, is refused."),
    entity_number: EntityNumberSchema.optional().describe("The lowest number of the belt's pieces in the blueprint of pasted_build."),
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
    /** The chest's prototype name in the game data ("steel-chest"), which the clock's descriptions show as its icon; without it they name it by its id. Sidecar exports it. */
    prototype: z.string().optional().describe("The prototype name of the chest in the game data, for example \"steel-chest\"."),
    /** Where the chest stands (MapPositionSchema). Sidecar exports it. */
    position: MapPositionSchema.optional().describe("Where the chest is in the game, in tiles, from the blueprint."),
    entity_number: EntityNumberSchema.optional().describe("The number of the chest in the blueprint of pasted_build."),
});


export type BufferChestConfig = z.infer<typeof BufferChestConfigSchema>;



export const InfinityFilterConfigSchema = z.object({
    /**
     * The entity name of the item to request
     */
    item_name: ItemRefSchema.describe("The name of the item that the filter is for."),
    /**
     * The count of items to request from the infinity chest each time.
     */
    request_count: z.number().int().nonnegative().describe("The number of items that the chest keeps. With 0 the chest removes the item.")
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
    item_filter: z.array(InfinityFilterConfigSchema).default([]).describe("The items that the chest supplies or, with a request_count of 0, removes."),
    /** Remove incoming items that are not configured supplies. Omitted in legacy builds. */
    remove_unfiltered_items: z.boolean().optional().describe("Whether the chest removes the items that are not in its filters."),
    /** Where the chest stands (MapPositionSchema). Sidecar exports it. */
    position: MapPositionSchema.optional().describe("Where the chest is in the game, in tiles, from the blueprint."),
    entity_number: EntityNumberSchema.optional().describe("The number of the chest in the blueprint of pasted_build."),
});


export type InfinityChestConfig = z.infer<typeof InfinityChestConfigSchema>;


const QualityNameSchema = ItemQualitySchema;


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
    /** Where it stands (MapPositionSchema). Sidecar exports it. */
    position: MapPositionSchema.optional().describe("Where the entity is in the game, in tiles, from the blueprint."),
    entity_number: EntityNumberSchema.optional().describe("The number of the entity in the blueprint of pasted_build."),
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
 * A rocket silo as a chest. It takes items into its rocket inventory, as far as the rocket lifts their weight. A build
 * that puts its recipe's ingredients into its input slots is refused. No craft is run.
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
    contents: z.array(ItemCountConfigSchema).optional().describe("The items that the rocket silo holds when the build starts. The simulator does not support it yet and refuses it."),
    /** Cargo goes out of the rocket as fast as inserters bring it, so the silo never fills: production only, no launch (modelled-chest.ts) */
    remove_cargo: z.boolean().optional().describe("Whether the cargo is taken out of the rocket silo continuously, so that the silo does not fill. No launch is modelled."),
    storage_size: storage_size_refused.describe("Not used: the game data gives the slots, and the generator refuses a configuration with this field."),
    /** Where it stands (MapPositionSchema). Sidecar exports it. */
    position: MapPositionSchema.optional().describe("Where the rocket silo is in the game, in tiles, from the blueprint."),
    entity_number: EntityNumberSchema.optional().describe("The number of the rocket silo in the blueprint of pasted_build."),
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
    terminal_swing_count: z.number().int().positive().optional().describe("The number of output swings in a row of each output machine, or the average where output machines of unequal speed can get unequal shares; where a container stands between the machines and their output inserters, the machines can make another number; for an item to destroy, the number of input swings in a row of each machine that destroys it; without it, the generator chooses the number."),
    /**
     * Run every search that applies for every build: Time-Study Windows, Moved Output Swing, Phase-Shifted Batch, Pitch
     * Pickups and the search for repeated groups. They take most of the time of a generation.
     *
     * By default they only run when no clock made without a search can be selected as stable. Where one can, a
     * search may still find a stable clock with fewer wake-ups; when enabled, the searches run for that too.
     *
     * @default false
     */
    search_for_fewer_wake_ups: z.boolean().optional().describe("Whether the generator always tries all searches that apply, the search for repeated groups included, to find a clock with fewer wakeups."),
    /**
     * Try every clock from other starts than the plain judged start too: with the clock standing 30,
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
     * moves the output on it (crafting/shared-lanes/output-belt-run.ts), where the simulator can run it (`outputBeltsNotRun`).
     */
    output_belt: OutputBeltSchema.optional().describe("The output belt: the side belt that each copy's output inserter drops on, and the stretches "
        + "of belt from the copies to the infinite end, in tiles. Where the output inserters that it names drop onto turbo belts with stacks of 4, the run of the copies moves the output on it, "
        + "and an output blockage shuts its infinite end. Any other output belt is not checked."),
    /**
     * The output lines that the import reads from the blueprint: the join model's layout written out as data, with the drops of
     * the output inserters on it (config/output-lines.ts). The import writes it; a hand config states `output_belt` instead.
     */
    output_lines: OutputLinesSchema.optional().describe("The output lines: the belt lines from the output inserters to where the items leave the build, "
        + "as the import reads them from the blueprint. The import writes this section; a config written by hand states output_belt instead. "
        + "A config states output_belt or output_lines, not both."),
    fluid_topology: FluidTopologySchema.optional(),
    research: ResearchBlockSchema.optional().describe("The research that the values of the build were made with. Nothing reads it when the clock is made."),
    /** The blueprint the build was pasted from (pasted-build.ts), which the site keeps with the build */
    pasted_build: z.object({
        blueprint: z.string().describe("The blueprint string, without circuits."),
        changed: z.literal(true).optional().describe("true when the build is not the same as the blueprint."),
    }).optional().describe("The blueprint from which the build was pasted. Nothing reads it when the clock is made. A blueprint that cannot be read is ignored."),
});


type ConfigWithOptionalSetpoint = Omit<z.output<typeof config_fields>, "setpoint"> & { setpoint?: TargetProductionRateConfig };


function validateConfigFields(config: ConfigWithOptionalSetpoint, context: z.RefinementCtx) {
    for (const problem of drillBeltProblems(config)) {
        context.addIssue({ code: "custom", ...problem });
    }
    // a setpoint counts one output of one recipe, and the engine counts the one it counts today: a pick of another output,
    // or of a recipe that has no item result, is refused with the code and its data (the page words it,
    // and opens a build by the reason, as it does by the mark of a rule between fields)
    if (FactorioDataService.isAvailable() && config.setpoint !== undefined) {
        const { item, counts } = config.setpoint;
        const recipes = config.machines.map(machine => machine.recipe.name);
        const fluid = FactorioDataService.isFluid(item.name);
        if (fluid && item.quality !== "normal") {
            context.addIssue({ code: "custom", ...BETWEEN_FIELDS, path: ["setpoint", "item"],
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
            context.addIssue({ code: "custom", ...problem, path: ["output_belt", ...problem.path] });
        }
    }
    if (config.output_belt !== undefined && config.output_lines !== undefined) {
        context.addIssue({ code: "custom", ...BETWEEN_FIELDS, path: ["output_lines"], message: "The config states output_belt and output_lines. A config states one of them: "
            + "output_lines is what the import reads from the blueprint, output_belt is written by hand. Remove one." });
    } else if (config.output_lines !== undefined) {
        for (const problem of outputLinesProblems(config.output_lines, config)) {
            context.addIssue({ code: "custom", ...problem, path: ["output_lines", ...problem.path] });
        }
    }
    config.inserters.forEach((inserter, index) => {
        if (inserter.source.type === TargetType.BELT && inserter.source.path_position !== undefined) {
            const path = ["inserters", index, "source", "path_position"];
            const lane_count = config.belts.find(belt => belt.id === inserter.source.id)?.lanes.length ?? 0;
            if ((config.setpoint?.copies ?? 1) > 1) {
                context.addIssue({ code: "custom", ...BETWEEN_FIELDS, path, message: "Pickup path positions require one copy or less." });
            }
            for (const lane of ["1", "2"] as const) {
                if (inserter.source.path_position[lane] !== undefined && Number(lane) > lane_count) {
                    context.addIssue({ code: "custom", ...BETWEEN_FIELDS, path: [...path, lane], message: "Pickup path position names a lane the belt does not have." });
                }
            }
        }
        if (inserter.source.type === TargetType.BELT && (!inserter.source.pickup_capture || inserter.source.pickup_lane_lines !== undefined)) {
            const source = inserter.source;
            const lane_count = config.belts.find(belt => belt.id === source.id)?.lanes.length;
            const problem = pickupLayoutProblem(source, lane_count);
            if (problem) context.addIssue({code: "custom", ...(!malformedPickupLines(source.pickup_lane_lines) && BETWEEN_FIELDS), path: ["inserters", index, "source", "pickup_layout"], message: problem});
        }
        if (inserter.source.type === TargetType.BELT && inserter.source.pickup_capture?.status === "supported") {
            const problem = pickupCaptureProblem(inserter.source);
            if (problem) context.addIssue({code: "custom", ...BETWEEN_FIELDS, path: ["inserters", index, "source", "pickup_capture"], message: problem});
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
        if (chest.type === ChestType.ROCKET_SILO && chest.remove_cargo === true) {
            const problem = removedCargoProblem(config.inserters, chest.id);
            if (problem !== null) context.addIssue({ code: "custom", ...BETWEEN_FIELDS, path: ["chests", index, "remove_cargo"], message: problem });
        }
        // a belt pickup that moves an item into it makes it a chest of that item (belt-buffer.ts), which the scope check judges;
        // so does a belt pickup whose active filters admit none of the belt items, which the scope check refuses
        if (chest.type === ChestType.INFINITY_CHEST && !chest.item_filter.length && !chest.remove_unfiltered_items
            && config.inserters.some(inserter => inserter.sink.type === TargetType.CHEST && inserter.sink.id === chest.id)
            && beltBufferItemsOf(config, chest.id).length === 0 && !isBeltChestOfNoItem(config, chest)) {
            context.addIssue({ code: "custom", path: ["chests", index, "item_filter"], params: { ...BETWEEN_FIELDS.params, editable_chest_settings: true },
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
                context.addIssue({ code: "custom", ...BETWEEN_FIELDS, path: [...path, "id"], message: `Machine ${machine.id} places its results into machine ${chest_id}, which is not in the configuration` });
            } else if (target.id === machine.id) {
                context.addIssue({ code: "custom", ...BETWEEN_FIELDS, path, message: `Machine ${machine.id} cannot place its results into itself. Pick the machine at its output side.` });
            }
        } else if (!config.chests?.some(chest => chest.id === chest_id)) {
            context.addIssue({ code: "custom", ...BETWEEN_FIELDS, path: ["machines", index, "result_target", "id"],
                message: `Machine ${machine.id} places its results into chest ${chest_id}, which is not in the configuration` });
        }
        // the prototype's game data says whether it places its results itself; without the data this is checked when it loads
        if (FactorioDataService.isAvailable() && !machinePlacesResults(machine)) {
            context.addIssue({ code: "custom", ...BETWEEN_FIELDS, path: ["machines", index, "result_target"],
                message: `Machine ${machine.id}${machine.prototype === undefined ? " names no prototype, so it" : ` (${machine.prototype})`} `
                    + "does not place its results itself: only a machine that does (a recycler) has a `result_target`; "
                    + "an inserter takes the results out of any other" });
        }
    });
    config.drills?.configs.forEach((drill, index) => {
        if (drill.target.type !== TargetType.CHEST) return;
        const chest_id = drill.target.id;
        if (!config.chests?.some(chest => chest.id === chest_id)) {
            context.addIssue({ code: "custom", ...BETWEEN_FIELDS, path: ["drills", "configs", index, "target", "id"],
                message: `Drill ${drill.id} drops into chest ${chest_id}, which is not in the configuration` });
        }
        // a drill into a chest is on the windows the generator makes for it (AUTO), on its own (CLOCKED) or always on;
        // a condition needs an inserter's hand to read
        const mode = drill.overrides?.enable_control?.mode;
        if (mode === EnableControlMode.CONDITIONAL) {
            context.addIssue({ code: "custom", ...BETWEEN_FIELDS, path: ["drills", "configs", index, "overrides", "enable_control"],
                message: `Drill ${drill.id} drops into a chest; its override can be AUTO, CLOCKED or ALWAYS, not ${mode}` });
        }
    });
    // what leaves the end of an export lane is its consumption: a lane end beside it would say the same twice, or two things
    config.belts.forEach((belt, belt_index) => {
        (belt.lanes as readonly { consumption_per_second?: number; lane_end?: unknown }[]).forEach((lane, lane_index) => {
            if (lane.consumption_per_second === undefined || lane.lane_end === undefined) return;
            context.addIssue({ code: "custom", ...BETWEEN_FIELDS, path: ["belts", belt_index, "lanes", lane_index, "lane_end"],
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
                context.addIssue({ code: "custom", ...BETWEEN_FIELDS, path, message: `${name} states supply_tiles ${lane.supply_tiles}, and no inserter takes ${lane.ingredient === null ? "an item" : FactorioDataService.itemErrorLabel(lane.ingredient)} from it. `
                    + "The supply length is the belt before the first pickup of a lane. Remove supply_tiles." });
                return;
            }
            const half = Math.max(...takers.map(source => configuredPickupLaneLength(source, lane_index + 1))) / 2;
            if (lane.supply_tiles < half) {
                context.addIssue({ code: "custom", ...BETWEEN_FIELDS, path, message: `${name} states supply_tiles ${lane.supply_tiles}, less than half the pickup of an inserter that takes from it `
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
                context.addIssue({ code: "custom", ...BETWEEN_FIELDS, path, message: "The front drop position must be on the last tile of the belt." });
                continue;
            }
            if (belt !== undefined && belt.type !== BeltType.TURBO_TRANSPORT_BELT) {
                context.addIssue({ code: "custom", ...BETWEEN_FIELDS, path, message: "sink.drop.front_end_position is supported only on turbo belts." });
                continue;
            }
            const laneUnits = (tiles: number) => Math.sign(tiles) * Math.round(Math.abs(tiles) * 256);
            const end_units = laneUnits(end);
            const position_units = laneUnits(drop.position);
            if (!Number.isFinite(end_units) || !Number.isFinite(position_units) || end_units - position_units !== 179) {
                context.addIssue({
                    code: "custom", ...BETWEEN_FIELDS, path,
                    message: `sink.drop.front_end_position: position ${drop.position} must be 179/256 tile before the end after rounding.`,
                });
                continue;
            }
            const lane = dropSpotLaneOf(drop);
            const previous = front_ends.get(lane);
            if (previous !== undefined && previous !== end) {
                context.addIssue({ code: "custom", ...BETWEEN_FIELDS, path, message: `Lane ${lane} of belt ${belt_id} has conflicting front end positions.` });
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
                    code: "custom", ...BETWEEN_FIELDS, path: ["inserters", index, "sink", "drop", "position"],
                    message: `The drop is beyond the end of lane ${lane} of belt ${belt_id}.`
                });
            }
        }
        // an either-lane belt: the drops onto it all name a lane or none does, and it lists their item on lane 1 only
        const spots = on_belt.flatMap(it => it.sink.drop !== undefined ? [{ ...it, drop: it.sink.drop }] : []);
        const unnamed = spots.filter(it => it.drop.lane === undefined);
        if (unnamed.length > 0 && unnamed.length < spots.length) {
            context.addIssue({ code: "custom", ...BETWEEN_FIELDS, path: ["inserters", unnamed[0].index, "sink", "drop", "lane"],
                message: `Give every drop onto belt ${belt_id} a lane, or none.` });
        }
        if (unnamed.length > 0 && belt !== undefined && (belt.lanes[0].ingredient === null || belt.lanes[1].ingredient !== null)) {
            context.addIssue({ code: "custom", ...BETWEEN_FIELDS, path: ["belts", config.belts.indexOf(belt), "lanes"],
                message: "A belt whose drops name no lane lists its item on lane 1 and leaves lane 2 empty." });
        }
        const without = on_belt.filter(it => it.sink.drop === undefined);
        if (without.length === on_belt.length || without.length === 0) {
            continue;
        }
        const names = without.map(it => it.inserter.id !== undefined ? String(it.inserter.id) : `at index ${it.index}`);
        context.addIssue({
            code: "custom", ...BETWEEN_FIELDS,
            path: ["inserters", without[0].index, "sink", "drop"],
            message: `Belt ${belt_id}: inserter ${names.join(", ")} drop(s) on it without \`drop\`, while others have it; ` +
                "give every inserter that drops on a belt a `drop` (position, and lane where known), or none"
        });
    }
}


export const ConfigSchema = z.preprocess(withReadablePastedBuild, z.preprocess(normalizePickupCaptureConfig, config_fields.superRefine(validateConfigFields)));


/** Validate pasted build rows before a setpoint is chosen for a repeat. */
export const RepeatedUnitConfigSchema = z.preprocess(withReadablePastedBuild, z.preprocess(normalizePickupCaptureConfig,
    config_fields.omit({ output_belt: true }).partial({ setpoint: true }).superRefine(validateConfigFields)));


/** Parsed configs have explicit pickup geometry on every belt source. */
export type ParsedConfig = z.infer<typeof ConfigSchema>;

/** Public engine inputs also accept inserters whose pickup length uses the straight-belt default. */
export type Config = Omit<ParsedConfig, "inserters"> & { inserters: InserterConfig[] };
