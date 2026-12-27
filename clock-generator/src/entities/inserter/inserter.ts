import { itemLabel } from "../../data/item-ref";
import { ItemMap, ItemSet, sameItem } from "../../data/item-ref";
import { BeltPickupLayout, laneEndsBeforePickup, pickupLengthForLayout, pickupLayoutProblem } from "../../common/belt-pickup-layout";
import { dropSpotLaneOf, type BeltDropSpot } from "../../common/belt-drop-spot";
import { assertPickupCaptureSupported, isMirroredPickup } from "../../config/pickup-capture";
import { assertInserterInScope, cellOfFacts } from "../../config/inserter-scope";
import { filteredBeltItems } from "../../config/belt-buffer";
import { InserterConfig } from "../../config";
import { FactorioDataService, ItemName } from "../../data";
import { BeltStackSize, Lane } from "../belt";
import { EntityType } from "../entity-type";
import { InserterMetadata } from "./metadata/inserter-metadata";
import { InserterAnimation } from "./inserter-animation";
import assert from "../../common/assert";
import { assertIsBelt, assertIsChest, assertIsMachine, Entity } from "../entity";
import { Chest } from "../chest";
import { EntityId } from "../entity-id";
import { EntityRegistry } from "../entity-registry";
import { BeltDropMetadata } from "./metadata/animation";
import { assertSupportedInserterKind, configuredHandSize } from "./metadata/inserter-spec";
import { DEFAULT_INSERTER_QUALITY, InserterType } from "./metadata/inserter-type";
import { machineRecipeSelection } from "../machine/machine";
import { LaneFacts, LaneFactsOfBuild } from "../traits/lane-facts";
import type { SplitterFeed } from "../../config/schema-entities";

export interface InserterTarget {
    item_names: ItemSet;
    entity_id: EntityId;
}


export interface Inserter extends Entity {
    metadata: InserterMetadata;
    sink: InserterTarget;
    source: InserterTarget;
    filtered_items: ItemSet;
    /** Items per hand for each item it carries; see handSizeFor */
    hand_sizes?: ItemMap<number>;
    animation: InserterAnimation;
    /** Where it drops on a shared output lane; omitted geometry uses an independent local tile with retained stock */
    drop?: BeltDropSpot;
    /** Physical exposed length of a belt input, retained for both moving and backpressure supply. */
    pickup_length?: 0.5 | 1;
    pickup_layout?: BeltPickupLayout;
    pickup_lane_lines?: readonly (1 | 2)[];
    /**
     * The facts of the two lanes of the source belt, by lane (the first entry is lane 1): the end of a lane decides what
     * its pickup stock is. Belt availability is independent of geometry;
     * absent only for non-belt sources.
     */
    belt_lane_facts?: readonly LaneFacts[];
    /** Physical input lane to try first, including when both lanes carry the same item. */
    near_lane?: 1 | 2;
    /** The one lane that brings the inserter items, where the belt's other lane ends before the pickup */
    only_lane?: 1 | 2;
    /** Inserters whose drops on another belt reach this pickup through splitters, absent where there are none */
    splitter_feeds?: readonly SplitterFeed[];
}

/**
 * Whether a belt is an either-lane belt: the inserters drop onto it at spots that name no lane, so a drop may land on
 * either lane. The schema holds such a belt to the old one-lane belt's shape (its item on lane 1, lane 2 empty).
 */
export function isEitherLaneBelt(inserters: readonly { sink: { type: string; id: number; drop?: { lane?: 1 | 2 } } }[], belt_id: number): boolean {
    return inserters.some(({ sink }) => sink.type === "belt" && sink.id === belt_id && sink.drop !== undefined && sink.drop.lane === undefined);
}

/**
 * Items an inserter moves per swing of an item. A hand never holds more than the item stacks to, and a stack inserter
 * dropping on a belt unloads early rather than wait for a count that would leave a partial stack on the belt: an
 * item that stacks to 10 on a belt lane of 4 moves 8 per swing, not 10 (it would drop 4, 4 and 2). Every other
 * inserter puts down one item a drop (beltDropSize) and keeps its whole hand.
 */
export function handSizeFor(inserter: Inserter, item_name: ItemName): number {
    return inserter.hand_sizes?.get(item_name) ?? inserter.metadata.stack_size;
}

/** What an inserter of the prototype puts down in one drop on a lane: the lane's stack up to the prototype's `max_belt_stack_size` (4 for a stack inserter, 1 for every other inserter) */
export function beltDropSize(prototype: string, lane_stack_size: number): number {
    return Math.min(lane_stack_size, FactorioDataService.findInserterOrThrow(prototype).max_belt_stack_size ?? 1);
}

/** `belt_drop_size`: what the inserter puts down in one drop on the lane it drops on (beltDropSize), where it drops on a belt */
export function effectiveHandSize(inserter_stack_size: number, item_name: ItemName, belt_drop_size?: number): number {
    let item_stack_size = Number.POSITIVE_INFINITY;
    try {
        item_stack_size = FactorioDataService.findItemOrThrow(item_name).stack_size;
    } catch {
        // an item the data does not know has no stack size to limit the hand
    }
    const capacity = Math.min(inserter_stack_size, item_stack_size);
    if (belt_drop_size === undefined || capacity < belt_drop_size) {
        return capacity;
    }
    return Math.floor(capacity / belt_drop_size) * belt_drop_size;
}

/**
 * The items of an inserter in the order it takes them off a belt (GOALS.md, "What an inserter takes off a belt first").
 * As recorded in the game, an inserter with nothing in its hand takes from the lane nearest to it when its sink takes
 * what is on both lanes, and from the far lane only when the sink takes nothing more of the near one. The order of its
 * filters has no say in it. Recorded on the utility science scaffold in Factorio: the inserter that brings
 * processing units and low density structures took the low density structures first while they were on its near lane,
 * and the processing units first once the two lanes were swapped, with the same filters both times. The pickup phase
 * takes the first item of this order its sink still takes.
 */
export function nearestLaneFirst(items: ItemSet, lanes: readonly Lane[], near_lane: 1 | 2): ItemSet {
    const near_item = lanes[near_lane - 1]?.ingredient_name;
    if (near_item == null || !items.has(near_item)) {
        return items;
    }
    return new ItemSet([near_item, ...items]);
}

export class InserterFactory {
    constructor(
        public readonly entity_registry: EntityRegistry,
        private readonly lane_facts: LaneFactsOfBuild,
    ) { }


    public fromConfig(id: number, config: InserterConfig): Inserter {
        const source = config.source
        const sink = config.sink
        assertPickupCaptureSupported(id, source);

        // its hand is the one that all the research gives its prototype unless the config sets the stack size
        const { prototype, quality } = inserterKindOf(config)
        assertSupportedInserterKind(prototype, quality)
        assertInserterInScope(id, config)
        const stack_size = configuredHandSize(config)

        if (sink.type === EntityType.BELT && source.type === EntityType.BELT) {
            throw new Error("Source and sink cannot both be a belt ya silly goose")
        }

        if (source.type === EntityType.BELT) {
            assertIsBelt(this.entity_registry.getEntityByIdOrThrow(EntityId.forBelt(source.id)))
        }

        const ends = inserterEndItems(source, sink, this.end_view);
        const { source_items: source_provided_items, sink_items: sink_consumed_items } = ends;

        if (sink.type === EntityType.CHEST) {
            const chest = this.entity_registry.getEntityByIdOrThrow(EntityId.forChest(sink.id))
            assertIsChest(chest)
            assert(!Chest.isInfinityChest(chest) || chest.item_filters.length > 0 || chest.remove_unfiltered_items,
                `Chest ${sink.id}: enable Remove unfiltered items to use an empty infinity chest as an output, or configure a filter.`);
        }

        if (config.filter_mode !== "blacklist" && config.filters?.length) {
            // a machine takes only its ingredients and fuel; a belt or a chest takes any item the filter names, such as
            // the spoilage an inserter clears off a machine, which no recipe lists
            config.filters.forEach(it => {
                if (sink.type === EntityType.MACHINE) {
                    const machine = this.entity_registry.getEntityByIdOrThrow(EntityId.forMachine(sink.id));
                    assertIsMachine(machine);
                    // a furnace (a recycler too) picks its recipe from what it is brought (its RecipeSelection trait, by its
                    // prototype's class): another item would switch it
                    assert(sink_consumed_items.has(it) || machineRecipeSelection(machine).mode !== "by-input",
                        `Inserter ${config.id} brings ${itemLabel(it)} into Machine ${sink.id}, which makes ${machine.metadata.recipe.name} from `
                        + `${Array.from(machine.inputs.keys(), item => itemLabel(item)).join(" and ")}. A furnace or a recycler picks its recipe from the items it is `
                        + "brought, so it would switch to another recipe for this one, with what the old one left in it: a build that "
                        + "brings it more than its recipe's items is not planned.");
                    assert(sink_consumed_items.has(it), `Inserter filter ${itemLabel(it)} is not a valid item for sink entity ${sink.id} of type ${sink.type}`);
                } else {
                    // it has to be an item of the game, or the inserter would never fire
                    assert(FactorioDataService.isItem(it.name), `Inserter filter ${itemLabel(it)} is not an item of the game (sink entity ${sink.id} of type ${sink.type})`);
                }
            })
            if (sink.type === EntityType.CHEST) {
                const chest = this.entity_registry.getEntityByIdOrThrow(EntityId.forChest(sink.id));
                assertIsChest(chest);
                if (Chest.isInfinityChest(chest)) config.filters.forEach(item =>
                    assert(chest.acceptsItem(item), `Chest ${sink.id} does not accept ${itemLabel(item)}. Enable Remove unfiltered items or configure that item in the chest.`));
            }
        }

        const filtered_items = carriedItems(config, this.end_view, ends);

        if (source.type === EntityType.BELT) {
            // the belt pickup lookup (inserter-scope.ts cellOf), on the belt and the lane ends of the build
            const belt = this.entity_registry.getEntityByIdOrThrow(EntityId.forBelt(source.id));
            assertIsBelt(belt);
            const ends = this.lane_facts.lanesOf(source.id);
            const cell = cellOfFacts({
                prototype, quality, hand: stack_size, belt: belt.prototype ?? null,
                layout: source.pickup_layout ?? "side-straight", near_lane: source.near_lane, pickup_lane_lines: source.pickup_lane_lines,
                mirrored: isMirroredPickup(source),
                lanes: belt.lanes.map((lane, index) => {
                    const end = ends[index]?.lane_end.kind;
                    return { item: laneEndsBeforePickup(source, index + 1) ? null : lane.ingredient_name, stack: lane.stack_size, end: end === "dead_end" || end === "infinite" || end === "unknown" ? end : null };
                }),
                items: [...filtered_items],
            });
            assert(cell.outcome !== "refused", cell.outcome === "refused" ? `Inserter ${id}: ${cell.problem}` : "");
        }

        // Calculate belt drop metadata if sink is a belt
        let belt_drop_metadata: BeltDropMetadata | undefined;
        let hand_sizes: ItemMap<number>;
        let drop_spot: BeltDropSpot | undefined;
        if (sink.type === EntityType.BELT) {
            const belt = this.entity_registry.getEntityByIdOrThrow(EntityId.forBelt(sink.id));
            assertIsBelt(belt);
            drop_spot = sink.drop;
            if (drop_spot?.lane !== undefined) {
                assert(drop_spot.lane <= belt.lanes.length, `Inserter ${id} drops on lane ${drop_spot.lane} of belt ${sink.id}, which has ${belt.lanes.length}`);
            }
            const hands = inserterHands(stack_size, filtered_items, { lanes: belt.lanes, prototype, drop: drop_spot });
            hand_sizes = hands.hand_sizes;
            belt_drop_metadata = {
                belt_speed: belt.belt_speed,
                belt_stack_size: hands.belt_drop!.belt_stack_size,
                inserter_stack_size: hands.belt_drop!.inserter_stack_size,
            };
        } else {
            hand_sizes = inserterHands(stack_size, filtered_items).hand_sizes;
        }

        const metadata = InserterMetadata.create(
            config.source.type,
            config.sink.type,
            stack_size,
            config.filter_mode === "blacklist" ? [...filtered_items] : config.filters ?? [],
            config.overrides?.animation ?? {},
            belt_drop_metadata,
            { prototype, quality }
        )

        const inserter: Inserter = {
            entity_id: EntityId.forInserter(id),
            metadata,
            source: {
                entity_id: EntityId.forEntity(source.id, source.type),
                item_names: source_provided_items
            },
            sink: {
                entity_id: EntityId.forEntity(sink.id, sink.type),
                item_names: sink_consumed_items
            },
            filtered_items,
            hand_sizes,
            animation: InserterAnimation.fromMetadata(metadata.animation),
        }

        if (source.type === EntityType.BELT) {
            if (source.near_lane !== undefined) {
                inserter.near_lane = source.near_lane;
            }
            const ended = ([1, 2] as const).find(lane => laneEndsBeforePickup(source, lane));
            if (ended !== undefined && this.lane_facts.lanesOf(source.id).length === 2) inserter.only_lane = ended === 1 ? 2 : 1;
            if (source.splitter_feeds?.length) inserter.splitter_feeds = source.splitter_feeds;
            const layout_problem = pickupLayoutProblem(source, this.lane_facts.lanesOf(source.id).length);
            assert(layout_problem === null, layout_problem ?? "Invalid pickup layout");
            if (source.pickup_lane_lines !== undefined) inserter.pickup_lane_lines = source.pickup_lane_lines;
            inserter.pickup_layout = source.pickup_layout ?? "side-straight";
            inserter.pickup_length = source.pickup_length ?? pickupLengthForLayout(inserter.pickup_layout);
            inserter.belt_lane_facts = this.lane_facts.lanesOf(source.id);
        }

        if (drop_spot !== undefined) {
            inserter.drop = drop_spot;
        }

        return inserter;
    }

    /** The ends of an inserter as the entities of the registry give them */
    private readonly end_view: InserterEndView = {
        beltLanes: id => {
            const belt = this.entity_registry.getEntityByIdOrThrow(EntityId.forBelt(id));
            assertIsBelt(belt);
            return belt.lanes;
        },
        machineOutputs: id => {
            const machine = this.entity_registry.getEntityByIdOrThrow(EntityId.forMachine(id));
            assertIsMachine(machine);
            return machine.outputs.map(output => output.item_name);
        },
        machineInputs: id => {
            const machine = this.entity_registry.getEntityByIdOrThrow(EntityId.forMachine(id));
            assertIsMachine(machine);
            const items = Array.from(machine.inputs.values(), input => input.ingredient.name);
            return machine.fuel_slot ? [...items, machine.fuel_slot.fuel.item_name] : items;
        },
        chestGives: id => {
            const chest = this.entity_registry.getEntityByIdOrThrow(EntityId.forChest(id));
            assertIsChest(chest);
            return chest.getItemFilters();
        },
        chestAccepts: (id, item) => {
            const chest = this.entity_registry.getEntityByIdOrThrow(EntityId.forChest(id));
            assertIsChest(chest);
            return chest.acceptsItem(item);
        },
        chestIsSilo: id => {
            const chest = this.entity_registry.getEntityByIdOrThrow(EntityId.forChest(id));
            assertIsChest(chest);
            return Chest.isRocketSilo(chest);
        },
    };
}

/** The prototype and quality of an inserter of the config: the legendary stack inserter unless the config names another */
export function inserterKindOf(config: Pick<InserterConfig, "prototype" | "quality">): { prototype: InserterType; quality: NonNullable<InserterConfig["quality"]> } {
    return { prototype: config.prototype ?? InserterType.STACK_INSERTER, quality: config.quality ?? DEFAULT_INSERTER_QUALITY };
}

/**
 * What an inserter's ends give and take, by the id of each in the config: the factory reads them off the entities of the
 * registry, the traits (entities/traits) off theirs, and inserterEndItems works out the items from them for both
 */
export interface InserterEndView {
    beltLanes(id: number): readonly Lane[];
    /** The items a machine makes, its main product first */
    machineOutputs(id: number): readonly ItemName[];
    /** The items a machine takes: its ingredients, then the fuel it burns */
    machineInputs(id: number): readonly ItemName[];
    chestGives(id: number): readonly ItemName[];
    chestAccepts(id: number, item: ItemName): boolean;
    chestIsSilo(id: number): boolean;
}

/**
 * The items an inserter's source gives (a belt's lanes, a machine's products, a chest's items), and those of them its
 * sink takes: all of them onto a belt, a machine's ingredients and fuel (whatever the source gives), what a chest accepts
 */
export function inserterEndItems(
    source: Pick<InserterConfig["source"], "type" | "id">,
    sink: Pick<InserterConfig["sink"], "type" | "id">,
    view: InserterEndView,
): { source_items: ItemSet; sink_items: ItemSet } {
    const source_items: ItemSet = new ItemSet()
    const sink_items: ItemSet = new ItemSet()

    if (source.type === EntityType.BELT) {
        // an empty lane ("") carries no item
        view.beltLanes(source.id).forEach(lane => { if (lane.ingredient_name !== null) source_items.add(lane.ingredient_name); })
    }
    if (source.type === EntityType.MACHINE) {
        view.machineOutputs(source.id).forEach(item => source_items.add(item))
    }
    if (source.type === EntityType.CHEST) {
        view.chestGives(source.id).forEach(item => source_items.add(item))
    }

    if (sink.type === EntityType.BELT) {
        source_items.forEach(it => sink_items.add(it))
    }
    if (sink.type === EntityType.MACHINE) {
        view.machineInputs(sink.id).forEach(item => sink_items.add(item))
    }
    if (sink.type === EntityType.CHEST) {
        source_items.forEach(item => { if (view.chestAccepts(sink.id, item)) sink_items.add(item); })
    }
    return { source_items, sink_items };
}

/**
 * The items an inserter carries: those its sink takes of what its source gives, or the items named by its whitelist.
 * A belt pickup can carry only what its belt gives. When the pickup names its near lane, that lane's item comes first.
 */
export function carriedItems(
    config: InserterConfig,
    view: InserterEndView,
    { source_items, sink_items } = inserterEndItems(config.source, config.sink, view),
): ItemSet {
    const { source, sink, filters } = config;
    const belt_source = source.type === EntityType.BELT;
    const items = belt_source && sink.type === EntityType.CHEST && view.chestIsSilo(sink.id)
        ? filteredBeltItems(source_items, config)
        : belt_source && config.filter_mode === "blacklist"
            ? filteredBeltItems([...sink_items].filter(item => source_items.has(item)), config)
        : filters?.length
            ? (belt_source ? filters.filter(item => source_items.has(item)) : filters)
            : [...sink_items].filter(item => source_items.has(item));
    const carried = new ItemSet(items);
    return source.type === EntityType.BELT && source.near_lane !== undefined
        ? nearestLaneFirst(carried, view.beltLanes(source.id), source.near_lane) : carried;
}

/**
 * An inserter's hand for each item it carries (effectiveHandSize), and when it drops on a belt the lane its drop is
 * timed on with the hand it drops there and what it puts down a drop (`belt_stack_size`: beltDropSize), and the lane
 * each item's hand is rounded to. With a drop spot (`sink.drop`) both are the lane of the spot, on which the simulator
 * drops every item; without one an item's hand is rounded to the lane that carries it, else to the lane of the drop
 */
export function inserterHands(
    stack_size: number,
    filtered_items: ItemSet,
    sink?: { lanes: readonly Lane[]; prototype: string; drop?: BeltDropSpot },
): {
    hand_sizes: ItemMap<number>;
    belt_drop?: { lane: Lane; belt_stack_size: BeltStackSize; inserter_stack_size: number; lane_of: ItemMap<Lane> };
} {
    const hand_sizes = new ItemMap<number>();
    if (sink === undefined) {
        filtered_items.forEach(item_name => hand_sizes.set(item_name, effectiveHandSize(stack_size, item_name)));
        return { hand_sizes };
    }
    const sink_lanes = sink.lanes;
    const spot_lane = sink.drop && sink_lanes[dropSpotLaneOf(sink.drop) - 1];
    const selected_lane = spot_lane ?? selectLaneForDrop(sink_lanes, filtered_items);
    const lane_of = new ItemMap<Lane>();
    filtered_items.forEach(item_name => {
        const lane = spot_lane ?? sink_lanes.find(it => sameItem(it.ingredient_name, item_name)) ?? selected_lane;
        lane_of.set(item_name, lane);
        hand_sizes.set(item_name, effectiveHandSize(stack_size, item_name, beltDropSize(sink.prototype, lane.stack_size)));
    });
    return {
        hand_sizes,
        belt_drop: {
            lane: selected_lane,
            lane_of,
            belt_stack_size: beltDropSize(sink.prototype, selected_lane.stack_size) as BeltStackSize,
            inserter_stack_size: (selected_lane.ingredient_name === null ? undefined : hand_sizes.get(selected_lane.ingredient_name))
                ?? Math.min(stack_size, ...Array.from(hand_sizes.values())),
        },
    };
}

/**
 * Select the lane to use for dropping items where the config gives no drop spot.
 * Prefers the lane matching a filtered item if found,
 * otherwise returns the lane with the maximum stack_size.
 */
function selectLaneForDrop(lanes: readonly Lane[], filtered_items: ItemSet): Lane {
    // Try to find a lane matching any of the filtered items
    for (const lane of lanes) {
        if (lane.ingredient_name !== null && filtered_items.has(lane.ingredient_name)) {
            return lane;
        }
    }

    // Fallback: return the lane with the maximum stack size
    return lanes.reduce((max_lane, lane) => 
        lane.stack_size > max_lane.stack_size ? lane : max_lane
    );
}
