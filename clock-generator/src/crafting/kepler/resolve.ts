import type { Config } from "../../config/schema";
import type { InserterConfig } from "../../config";
import { withoutPastedBuild } from "../../config/pasted-build";
import { FactorioDataService as data } from "../../data";
import { itemRef, sameItem } from "../../data/item-ref";
import { configuredHandSize, fullResearchHandSize, inserterSpecFor } from "../../entities/inserter/metadata/inserter-spec";
import { DEFAULT_INSERTER_QUALITY, InserterType } from "../../entities/inserter/metadata/inserter-type";
import { OverloadMultiplier } from "../../entities/machine/traits/overload-multiplier";

const items = { iron: itemRef("iron-plate"), cable: itemRef("copper-cable"), product: itemRef("electronic-circuit") };
export type Roles = Record<keyof typeof items, number>;
export type ResolutionFailure = "unsupported" | "ambiguous" | "rate" | "service" | "routing";

function only(value: object, ...fields: string[]): boolean {
    return Object.entries(value).every(([key, entry]) => entry === undefined || fields.includes(key));
}

function distinctIds(group: readonly { id?: number }[]): boolean {
    const ids = group.map(entity => entity.id);
    return ids.every(id => id !== undefined && Number.isSafeInteger(id) && id > 0) && new Set(ids).size === ids.length;
}

function ordinaryArm(arm: InserterConfig): boolean {
    return only(arm, "id", "source", "sink", "prototype", "quality", "stack_size", "filters", "filter_mode", "position", "direction")
        && (arm.prototype ?? InserterType.STACK_INSERTER) === "stack-inserter"
        && (arm.quality ?? DEFAULT_INSERTER_QUALITY) === "legendary"
        && (arm.filter_mode ?? "whitelist") === "whitelist" && arm.filters?.length === 1;
}

// The loader has already validated the Config. Keep the graph and both physical lanes in their original order.
function bind(given: Readonly<Config>) {
    const config = withoutPastedBuild(given);
    const { setpoint, machines, belts, chests, inserters } = config;
    if (!chests || !only(config, "setpoint", "machines", "belts", "chests", "inserters", "research", "format")
        || !only(setpoint, "item", "items_per_second", "copies", "counts") || !sameItem(setpoint.item, items.product)
        || setpoint.copies !== 1 || (setpoint.counts ?? "made") !== "made") return "unsupported";
    const rate = setpoint.items_per_second;
    if (typeof rate === "number" ? rate !== 2 : rate.numerator !== 2 || rate.denominator !== 1) return "rate";
    if (![machines, belts, chests, inserters].every(distinctIds)) return "ambiguous";
    if (machines.length !== 1 || belts.length !== 1 || chests.length !== 2 || inserters.length !== 3) return "unsupported";

    const [machine] = machines;
    const [belt] = belts;
    if (!only(machine, "id", "prototype", "quality", "recipe", "crafting_speed", "productivity", "position", "direction", "mirror")
        || machine.prototype !== "assembling-machine-3" || (machine.quality ?? "normal") !== "normal"
        || !sameItem(machine.recipe, items.product) || machine.crafting_speed !== 1.25 || machine.productivity !== 0
        || !only(belt, "id", "type", "strategy", "lanes") || belt.type !== "turbo-transport-belt"
        || (belt.strategy ?? "normal") !== "normal" || belt.lanes.length !== 2
        || !belt.lanes.every(lane => only(lane, "ingredient", "stack_size", "lane_end")
            && sameItem(lane.ingredient, items.iron) && lane.stack_size === 4
            && lane.lane_end?.kind === "dead_end" && only(lane.lane_end, "kind"))) return "unsupported";

    const containers = new Map(chests.map(chest => [chest.id, chest]));
    const arms: Partial<Roles> = {};
    const hands: Partial<Roles> = {};
    for (const arm of inserters) {
        const { source, sink, id } = arm;
        if (id === undefined || !ordinaryArm(arm)) return "service";
        if (!only(sink, "type", "id") || (source.type !== "belt" && !only(source, "type", "id"))) return "routing";
        let role: keyof Roles;
        if (source.type === "belt" && sink.type === "machine" && sink.id === machine.id) {
            if (!only(source, "type", "id", "near_lane", "pickup_length", "pickup_layout", "front_end_supply")
                || source.id !== belt.id || source.near_lane !== 1 || (source.pickup_length ?? 1) !== 1
                || source.pickup_layout !== "front-straight-end" || source.front_end_supply !== "kept_fed") return "routing";
            role = "iron";
        } else {
            const feed = source.type === "chest" && sink.type === "machine" && sink.id === machine.id;
            const drain = source.type === "machine" && source.id === machine.id && sink.type === "chest";
            if (!feed && !drain) return "routing";
            const chest = containers.get(feed ? source.id : sink.id);
            if (chest?.type !== "infinity-chest" || !only(chest, "id", "type", "item_filter", "remove_unfiltered_items", "position")) return "routing";
            if (!Array.isArray(chest.item_filter)) return "routing";
            const [filter] = chest.item_filter;
            if (feed) {
                if (chest.remove_unfiltered_items || chest.item_filter.length !== 1 || !filter || !only(filter, "item_name", "request_count")
                    || !sameItem(filter.item_name, items.cable) || filter.request_count !== 192) return "routing";
                role = "cable";
            } else {
                if (!chest.remove_unfiltered_items || chest.item_filter.length !== 0) return "routing";
                role = "product";
            }
            containers.delete(chest.id);
        }
        if (arms[role] !== undefined) return "ambiguous";
        const hand = configuredHandSize(arm);
        if (!sameItem(arm.filters?.[0], items[role]) || hand !== (role === "cable" ? 6 : 16)
            || data.findItemOrThrow(items[role]).stack_size < hand) return "service";
        arms[role] = id;
        hands[role] = hand;
    }
    // Exactly three unique roles consumed the three edges.
    return { arms: arms as Roles, hands: hands as Roles, machine, stack: belt.lanes[0].stack_size,
        rate: typeof rate === "number" ? rate : rate.numerator };
}

function resolve(config: Readonly<Config>) {
    const bound = bind(config);
    if (typeof bound === "string") return bound;
    const { machine } = bound;
    const assembler = data.findCraftingMachine(machine.prototype!);
    const recipe = data.findRecipeOrThrow(machine.recipe);
    const iron = recipe.ingredients.find(i => sameItem(i.name, items.iron));
    const cable = recipe.ingredients.find(i => sameItem(i.name, items.cable));
    const [product] = recipe.results;
    if (assembler?.type !== "assembling-machine" || assembler.crafting_speed !== machine.crafting_speed
        || assembler.burner_fuel_categories.length || !recipe.categories.some(category => assembler.crafting_categories.includes(category))
        || recipe.energy_required !== 0.5 || recipe.fluid_ingredients.length || recipe.fluid_results.length
        || recipe.ingredients.length !== 2 || iron?.amount !== 1 || cable?.amount !== 3
        || recipe.results.length !== 1 || !sameItem(product.name, items.product) || product.amount !== 1
        || product.shared_probability || (product.independent_probability ?? 1) !== 1 || product.ignored_by_stats) return "unsupported";
    const spec = inserterSpecFor("stack-inserter", "legendary");
    const turn = spec.rotation.ticks, pickup = spec.machine.pickup.ticks, drop = spec.machine.drop.ticks;
    const overload = OverloadMultiplier.fromCraftingSpeed(machine.crafting_speed, recipe.energy_required).overload_multiplier;
    if (!data.findInserterOrThrow("stack-inserter").wait_for_full_hand || fullResearchHandSize("stack-inserter") !== 16
        || turn !== 3 || pickup !== 1 || drop !== 1 || spec.belt.pickup.ticks !== 4 || overload !== 4
        || data.findTransportBeltOrThrow("turbo-transport-belt").speed !== 0.125) return "service";
    return { ...bound, speed: machine.crafting_speed, seconds: recipe.energy_required, turn, pickup, drop, overload,
        amounts: { iron: iron.amount, cable: cable.amount, product: product.amount } };
}

export type ChestFacts = Exclude<ReturnType<typeof resolve>, string>;

export function resolveChest(config: Readonly<Config>): ChestFacts | ResolutionFailure {
    try {
        return resolve(config);
    } catch {
        // Missing prototype data cannot establish eligibility.
        return "unsupported";
    }
}
