import { MiningDrillType } from "../common/entity-types";
// the game's own shapes of the fields resources/filter-raw.js keeps from the manifest (resources/trait-fields.json)
import type * as Game from "./generated/prototype-types";
import type { ItemRef } from "./item-ref";

export type ItemName = ItemRef;

export interface Ingredient<Name extends string | ItemRef = string> {
  type: "item" | "fluid",
  name: Name,
  amount: number
  /** A result's chance on its own roll (the jellynut seed's 0.02) */
  independent_probability?: number
  /** A result's slice of one roll that the recipe's results share (uranium processing: uranium-235 takes 0 to 0.007) */
  shared_probability?: { min: number, max: number }
  /** The amount of the item that the game leaves out of its production statistics: the catalyst or the chunk a recipe returns */
  ignored_by_stats?: number
  fluidbox_index?: number
  optional_fluidbox_indexes?: number[]
  fluidbox_multiplier?: number
}

export type RecipeName = string;

export type Recipe<Name extends string | ItemRef = string> = {
  type: "recipe"
  name: RecipeName
  enabled: boolean
  energy_required: number
  ingredients: Ingredient<Name>[]
  results: Ingredient<Name>[]
  allow_productivity: boolean
  /**
 * The crafting categories the recipe can be made in. Factorio gives a recipe several (`categories` in the
 * data; before 2.1 one `category`, with combined ones such as "organic-or-assembling"); resources/filter-raw.js
 * writes the list for either, "crafting" when the data names none.
 */
  categories: string[]
} & Record<string, any>

export type Item<Name extends string | ItemRef = ItemRef> = {
  type: "item"
  name: Name
  stack_size: number
  /** The ticks the item takes to spoil; absent for an item that does not spoil */
  spoil_ticks?: number
}

/**
 * The manifest's other fields of an item where the prototype has them (the `item_prototype` section, beside `item`, whose
 * entries travel whole in a generation's results and so keep their shape): `fuel_value` (energy as the game writes it,
 * "2MJ") and `fuel_categories` of a fuel, `spoil_result`, and the `ammo_category` of ammunition. Not its weight: every item's is `item_weight`, the running game's.
 */
export type ItemPrototypeFields = Pick<Game.ItemPrototype, "hidden" | "fuel_value" | "fuel_categories" | "spoil_result" | "quality_affects_spoil_ticks"> & Partial<Pick<Game.AmmoItemPrototype, "ammo_category">>

/** The tiles an entity takes on the map, across and down as it stands unturned (resources/filter-raw.js, tileSize) */
export interface TileSize {
  tile_width: number
  tile_height: number
}

/** A mining drill prototype, with the manifest's fields of its class and its tiles (resources/filter-raw.js keeps these) */
export interface MiningDrillSpec extends Omit<Game.MiningDrillPrototype, "type" | "name">, TileSize {
  type: "mining-drill"
  name: MiningDrillType
  mining_speed: number
}

export type Minable = {
  minable: {
    mining_time: number
    result: string
  }
}

export type ResourceName = string;
export type Resource = {
  type: "resource"
} & Minable


export type InserterPrototypeName = string;

/**
 * What the generator reads of an inserter prototype: its swing and its hand, then the manifest's other fields of its
 * class where the prototype sets them, each absent at the game's default (`wait_for_full_hand`, `max_belt_stack_size`,
 * `grab_less_to_match_belt_stack`, `filter_count`, ...; resources/filter-raw.js keeps these)
 */
export interface InserterPrototype extends Omit<Game.InserterPrototype, "name" | "rotation_speed" | "extension_speed" | "stack_size_bonus" | "bulk" | "pickup_position" | "insert_position"> {
  name: InserterPrototypeName
  /** Turns of the arm per tick, at normal quality; one full swing from pickup to drop is half a turn */
  rotation_speed: number
  extension_speed: number
  /** What the prototype adds to the hand of 1, 0 when the data names none */
  stack_size_bonus?: number
  /** Bulk inserters (the bulk and the stack inserter) take their research from the bulk capacity bonus */
  bulk?: boolean
  pickup_position: [number, number]
  insert_position: [number, number]
}

export type QualityName = string;

/**
 * A quality a build can name; the game's hidden quality-unknown is not kept. The manifest's multipliers of its class
 * follow where the prototype sets them (absent at the game's default, which the spec gives as another of them or `level`).
 */
export interface QualitySpec extends Omit<Game.QualityPrototype, "name" | "level"> {
  name: QualityName
  level: number
}

/** What the technologies add to the hand of an inserter when all of them are researched */
export interface InserterResearch {
  /** The sum of the "inserter-stack-size-bonus" effects, for the inserters that are not bulk ones */
  inserter_stack_size_bonus: number
  /** The sum of the "bulk-inserter-capacity-bonus" effects, for the bulk ones */
  bulk_inserter_capacity_bonus: number
}

/** A vehicle or wagon an inserter can fill or empty: the slots of its trunk or cargo inventory */
export interface ContainerPrototype extends Pick<Game.EntityPrototype, "hidden" | "minable"> {
  name: string
  /** The prototype's type in the game: "car" (the car and the tank) or "cargo-wagon" */
  type: string
  inventory_size: number
  /** Whether the entity's quality multiplies its slots (the cargo wagon's, by the quality's multiplier) */
  quality_affects_inventory_size: boolean
  /** A vehicle's own fuel slots, beside its trunk; not given for a wagon */
  fuel_slots?: number
  /** The fuel categories that those slots take */
  burner_fuel_categories?: string[]
  /** One entry for each ammunition slot of a vehicle (one a gun): the ammunition categories that it takes */
  ammo_slots?: string[][]
}

/** What a quality does to an inventory whose prototype lets quality change its size */
export interface QualityInventory {
  cargo_wagon_inventory_size_multiplier: number
}

/**
 * A rocket silo: the recipe it is fixed to, its speed, and the weight a rocket lifts; then the manifest's other fields of
 * its class where the prototype sets them (its energy source and usage, the rocket parts a rocket takes, ...)
 */
export interface RocketSiloPrototype extends Omit<Game.RocketSiloPrototype, "name" | "fixed_recipe" | "crafting_speed" | "module_slots" | "lift_weight"> {
  name: string
  fixed_recipe: RecipeName
  crafting_speed: number
  module_slots: number
  lift_weight: number
}

/**
 * A crafting machine of the game data (an assembling machine or a furnace prototype): what the simulation rule of a
 * machine and the recipes it can make follow from (resources/filter-raw.js keeps these)
 */
export interface CraftingMachinePrototype extends Pick<Game.AssemblingMachinePrototype, "hidden" | "minable"
  | "crafting_speed_quality_multiplier" | "effect_receiver" | "allowed_effects" | "module_slots" | "quality_affects_module_slots"
  | "module_slots_quality_bonus" | "energy_usage_quality_multiplier" | "quality_affects_energy_usage" | "fixed_recipe">, TileSize {
  name: string
  /** The prototype's type in the game: a furnace picks its recipe from what it is given; an assembling machine is set to one */
  type: "assembling-machine" | "furnace"
  /**
   * Its subgroup, as the filter derives it: the prototype's own subgroup where it sets one, else the subgroup of the item
   * that places it, and "other" where that item names none (resources/filter-raw.js)
   */
  subgroup: string
  /** The crafting categories of the recipes it can make */
  crafting_categories: string[]
  /** The fuel categories it burns when its energy source is a burner; none for any other energy source */
  burner_fuel_categories: string[]
  /** Its base crafting speed, before modules, beacons and quality */
  crafting_speed: number
  /**
   * Where it places its results itself, from its centre in tiles, for a machine that does (the recycler): into what
   * stands there, and into its own output where nothing does. Absent for a machine whose results stay in its output.
   */
  vector_to_place_result?: [number, number]
  /**
   * How it is powered, as the game data gives it: a burner with the fuel categories it burns (which
   * `burner_fuel_categories` lists for any game version), an electric source, ...
   */
  energy_source: Game.EnergySource
  /** What it uses while crafting at 100%, as the game writes energy ("500kW") */
  energy_usage: string
}

/** A transport belt prototype: its speed in tiles per tick (the turbo belt's 0.125 is 60 items a second on its lanes) */
export type TransportBeltPrototype = Game.TransportBeltPrototype

/**
 * What a pasted blueprint names besides the machines, belts and inserters above (resources/filter-raw.js keeps these
 * with the manifest's fields of each class, where the prototype sets them; an absent one is at the game's default).
 * A beacon: its effectivity and the quality's bonus to it, its supply area, its slots and the `profile` of what each
 * further beacon in range adds. A module: its own `effect`, and how quality scales each effect.
 */
export type BeaconPrototype = Game.BeaconPrototype
export type ModulePrototype = Game.ModulePrototype
/** An underground belt: its belt speed and how far its entrance reaches its exit (`max_distance`) */
export type UndergroundBeltPrototype = Game.UndergroundBeltPrototype
export type SplitterPrototype = Game.SplitterPrototype
/** A loader (the 2x1 `loader` types and `loader-1x1`; the section holds both) */
export type LoaderPrototype = Game.LoaderPrototype
/** A chest of the game: a plain, logistic, infinity or linked one; the type field tells which */
export type ChestPrototype = Game.ContainerPrototype | Game.LogisticContainerPrototype | Game.InfinityContainerPrototype | Game.LinkedContainerPrototype

/** A collision box as the dump gives it: the left-top and the right-bottom corner, in tiles from the entity's centre */
export type CollisionBox = [[number, number], [number, number]]

/**
 * The place an entity takes on the map (resources/filter-raw.js derives it for every prototype of the types a blueprint
 * names): its prototype type, its collision box (the game's empty box where the prototype sets none) and its tiles
 */
export interface EntityFootprint extends TileSize {
  type: string
  collision_box: CollisionBox
}

export interface FluidPortPrototype {
  position?: [number, number]
  positions?: [number, number][]
  direction?: number
  alt_direction?: number
  flow_direction?: "input" | "output" | "input-output"
  connection_type?: string
  connection_category?: string | string[]
  max_underground_distance?: number
  underground_layers?: string[]
}

export interface FluidBoxPrototype {
  volume?: number
  production_type?: "input" | "output" | "input-output" | "none"
  filter?: string
  max_pipeline_extent?: number
  pipe_connections: FluidPortPrototype[]
}

export interface FluidPrototypes {
  version: string
  build: number
  default_pipeline_extent: number
  entities: Record<string, FluidBoxPrototype[]>
  tiles: string[]
  /** Pinned tile names by collision layer used by underground fluid ports. */
  tile_obstructions: Record<string, string[]>
}

export interface FactorioData {
  "recipe": Record<RecipeName, Recipe>
  "item": Record<string, Item<string>>
  "item_prototype": Record<string, ItemPrototypeFields>
  "mining-drill": Record<MiningDrillType, MiningDrillSpec>
  "resource": Record<ResourceName, Resource>
  "inserter": Record<InserterPrototypeName, InserterPrototype>
  "quality": Record<QualityName, QualitySpec>
  "inserter_research": InserterResearch
  "container": Record<string, ContainerPrototype>
  "quality_inventory": Record<QualityName, QualityInventory>
  "rocket_silo": Record<string, RocketSiloPrototype>
  "crafting_machine": Record<string, CraftingMachinePrototype>
  "transport_belt": Record<string, TransportBeltPrototype>
  "beacon": Record<string, BeaconPrototype>
  "module": Record<string, ModulePrototype>
  "underground_belt": Record<string, UndergroundBeltPrototype>
  "splitter": Record<string, SplitterPrototype>
  "loader": Record<string, LoaderPrototype>
  "chest": Record<string, ChestPrototype>
  "entity_footprint": Record<string, EntityFootprint>
  "fluid_prototypes"?: FluidPrototypes
  /** Every item's weight as the running game holds it (in 1/65536 parts; resources/dump-item-weights.js) */
  "item_weight": Record<string, number>
  /**
   * Every item in the order the game sorts an inventory (item group, subgroup, then the item, each by its `order` and
   * then its name; resources/filter-raw.js): an infinity chest's slots are in this order
   */
  "item_order": string[]
  /** The game's English names by id, items (entities and fluids too) and recipes apart (resources/locale-names.js) */
  "names"?: { item: Record<string, string>; recipe: Record<string, string> }
}
