import type { z } from "zod";
import { BeltStrategy } from "../common/entity-types";
import { FactorioDataService } from "../data/factorio-data-service";
import { sameItem, type ItemRef } from "../data/item-ref";
import Fraction, { fraction } from "../data-types/fraction";
import { Entity, EntityId, handSizeFor, type ReadableEntityRegistry } from "../entities";
import { takersOf } from "./splitter-feeds";
import { createEntityRegistryFromConfig } from "../crafting/sequence/config-registry";
import { outputPartsOf, outputPathOf } from "../crafting/sequence/cycle/swing-counts";
import { rateSharesOf, recipeSharesOf } from "../crafting/sequence/cycle/output-shares";
import { exceedsRatePrecision, isRatePair, perCopyRateOf, RATE_PRECISION_ERROR } from "./setpoint-rate";
import { setpointRefusalIssueOf, setpointSchemaRefusalOf } from "./setpoint-check";
import { SetpointListConfigSchema, type TargetProductionRateConfig } from "./schema-entities";
import type { Config } from "./schema";

type Issue = Parameters<z.RefinementCtx["addIssue"]>[0];
type Entry = z.output<typeof SetpointListConfigSchema>["setpoints"][number];
type RawObject = Record<string, unknown>;
type RawLane = RawObject & { consumption_per_second?: unknown };
type RawBelt = RawObject & { lanes?: RawLane[] };

/** Whether the ingredient a lane of the file states, not read yet, is `item` (the quality "normal" where it states none) */
const statesItem = (ingredient: unknown, item: ItemRef): boolean => typeof ingredient === "object" && ingredient !== null
    && "name" in ingredient && ingredient.name === item.name && ("quality" in ingredient ? ingredient.quality : "normal") === item.quality;

const label = (item: ItemRef): string => FactorioDataService.itemNameInSentence(item);

/**
 * A configuration that states `setpoints` read as today's form: the first setpoint as `setpoint`, with the copies, and
 * each other one as `consumption_per_second` on the lanes of its output belts, which become export belts. Any other value
 * is given back as it is, with no work. `parse` is the schema of today's form, which checks the build before the rates are
 * divided; a build that it refuses is given back in today's form without the rates, so that it reports its own issues.
 */
export function withSetpointList(value: unknown, context: z.RefinementCtx, parse: (config: unknown) => { success: boolean; data?: unknown }): unknown {
    if (typeof value !== "object" || value === null || !("setpoints" in value)) return value;
    const raw = value as RawObject;
    const refuse = (issue: Issue) => context.addIssue(issue);
    if ("setpoint" in raw) {
        refuse({ code: "custom", path: ["setpoints"], message: "The configuration states setpoint and setpoints. State one of them." });
        return value;
    }
    const list = SetpointListConfigSchema.safeParse({ setpoints: raw.setpoints, copies: raw.copies, copy_offset: raw.copy_offset });
    if (!list.success) {
        for (const issue of list.error.issues) refuse({ code: "custom", path: issue.path as (string | number)[], message: issue.message });
        return value;
    }
    const { copies, copy_offset } = list.data;
    let { setpoints } = list.data;
    if (!listIsReadable(setpoints, copies, raw.belts, refuse)) return value;
    const { setpoints: _list, copies: _copies, copy_offset: _offset, ...rest } = raw;
    const setpointOf = (entry: Entry): TargetProductionRateConfig => ({ ...entry, copies, ...(copy_offset !== undefined && { copy_offset }) });
    let first_form: RawObject = { ...rest, setpoint: setpointOf(setpoints[0]) };
    if (setpoints.length === 1) return first_form;
    if (!FactorioDataService.isAvailable()) {
        refuse({ code: "custom", path: ["setpoints"], message: "The game data is not loaded, so the rates of setpoints cannot be divided over the belts." });
        return value;
    }
    let parsed = parse(first_form);
    if (!parsed.success) return first_form;
    // the setpoint is counted whole where its output inserters drop it: the first product that the build does not take back sets
    // the clock, and the others follow in their order. The order of the list is no promise to the user.
    const kept = setpoints.findIndex(entry => !isTakenBack(parsed.data as Config, entry.item));
    if (kept === -1) {
        refuse({ code: "custom", path: ["setpoints"], message: "The build takes back every product of setpoints off the belts it leaves on. "
            + "The clock needs one product that leaves the build whole. Let one product leave on a belt that nothing in the build takes from." });
        return value;
    }
    if (kept > 0) {
        setpoints = [setpoints[kept], ...setpoints.filter((_entry, index) => index !== kept)];
        first_form = { ...rest, setpoint: setpointOf(setpoints[0]) };
        parsed = parse(first_form);
        if (!parsed.success) return first_form;
    }
    const build = parsed.data as Config;
    const rates = new Map<number, Map<number, number>>();
    let refused = false;
    setpoints.forEach((entry, index) => {
        // the place of the entry in the list as the user wrote it
        const at = list.data.setpoints.indexOf(entry);
        const mixed = mixedHandsOf(build, entry.item);
        if (mixed !== null) {
            refuse({ code: "custom", path: ["setpoints", at, "item"], message: mixed });
            refused = true;
        }
        if (index === 0 || mixed !== null) return;
        const config = { ...build, setpoint: setpointOf(entry) };
        const path = ["setpoints", at, "item"];
        const refusal = setpointSchemaRefusalOf(config);
        if (refusal !== null) {
            refuse(setpointRefusalIssueOf(refusal, path));
            refused = true;
            return;
        }
        const lanes = laneRatesOf(config, entry.item, perCopyRateOf(entry.items_per_second, copies));
        if (typeof lanes === "string") {
            refuse({ code: "custom", path, message: lanes });
            refused = true;
            return;
        }
        for (const [belt, by_lane] of lanes) {
            const known = rates.get(belt) ?? new Map<number, number>();
            by_lane.forEach((rate, lane) => known.set(lane, rate));
            rates.set(belt, known);
        }
    });
    if (refused) return value;
    // the schema keeps the order of the belts
    const belts = (rest.belts as RawBelt[]).map((belt, belt_index) => {
        const by_lane = rates.get(build.belts[belt_index].id);
        if (by_lane === undefined) return belt;
        const lanes = belt.lanes!.map((lane, index) => {
            const rate = by_lane.get(index);
            if (rate === undefined) return lane;
            const { lane_end: _end, ...kept } = lane;
            return { ...kept, consumption_per_second: rate };
        });
        return { ...belt, strategy: BeltStrategy.EXPORT, lanes };
    });
    return { ...first_form, belts };
}

/** The refusals that need no division: the same item twice, several setpoints that count an item destroyed or a fluid, and a rate on a lane of an item of the list */
function listIsReadable(setpoints: readonly Entry[], copies: number, belts: unknown, refuse: (issue: Issue) => void): boolean {
    const before = { refused: false };
    const add = (issue: Issue) => {
        before.refused = true;
        refuse(issue);
    };
    setpoints.forEach((entry, index) => {
        if (isRatePair(entry.items_per_second) && exceedsRatePrecision(entry.items_per_second, copies)) {
            add({ code: "custom", path: ["setpoints", index, "items_per_second"], message: RATE_PRECISION_ERROR });
        }
        if (setpoints.findIndex(other => sameItem(other.item, entry.item)) < index) {
            add({ code: "custom", path: ["setpoints", index, "item"], message: `The list names ${FactorioDataService.isAvailable() ? label(entry.item) : entry.item.name} twice. State each item once.` });
        }
        if (setpoints.length < 2) return;
        if (entry.counts === "destroyed") {
            add({ code: "custom", path: ["setpoints", index, "counts"], message: "A setpoint that counts an item destroyed is the only setpoint of a build. Use setpoint for it." });
        } else if (FactorioDataService.isAvailable() && FactorioDataService.isFluid(entry.item.name)) {
            add({ code: "custom", path: ["setpoints", index, "item"], message: `Setpoint ${index + 1} is ${label(entry.item)}, a fluid. A fluid is the only setpoint of a build. Use setpoint for it.` });
        }
    });
    if (Array.isArray(belts)) {
        (belts as RawBelt[]).forEach((belt, belt_index) => (Array.isArray(belt?.lanes) ? belt.lanes : []).forEach((lane, lane_index) => {
            if (lane?.consumption_per_second === undefined || !setpoints.some(entry => statesItem(lane.ingredient, entry.item))) return;
            add({ code: "custom", path: ["belts", belt_index, "lanes", lane_index, "consumption_per_second"],
                message: `Lane ${lane_index + 1} of belt ${String(belt.id)} states a consumption rate for an item of setpoints. The rate in setpoints is enough. Remove the consumption rate.` });
        }));
    }
    return !before.refused;
}

/**
 * The refusal of an item that output inserters with hands of different sizes take out of the build, or null. The plan of the
 * output cycle has one hand size, so the first setpoint needs it, and the order of the list must not decide whether a build
 * is accepted. A build whose output inserters are not found has a refusal of its own.
 */
function mixedHandsOf(config: Config, item: ItemRef): string | null {
    let hands: { inserter: number; hand: number }[];
    try {
        const registry = createEntityRegistryFromConfig(config);
        hands = registry.getAll().filter(Entity.isMachine).filter(machine => sameItem(machine.output.item_name, item))
            .flatMap(machine => outputPartsOf(outputPathOf(machine, registry)))
            .map(({ inserter }) => ({ inserter: inserter.entity_id.number, hand: handSizeFor(inserter, item) }));
    } catch {
        return null;
    }
    const other = hands.find(it => it.hand !== hands[0].hand);
    return other === undefined ? null : `The output inserters of ${label(item)} have hands of different sizes: inserter ${hands[0].inserter} `
        + `has ${hands[0].hand} and inserter ${other.inserter} has ${other.hand}. Give them the same hand size.`;
}

/**
 * The rate of one copy divided over the output belts of `item`, as the planner divides the setpoint over its output inserters:
 * a machine's part by its weight among the machines of its recipe (`recipeSharesOf`), over its output inserters
 * (`outputPartsOf`), and a belt's part evenly over its lanes of the item. A belt that the build takes the item from is no output
 * belt where others are. By belt id, the rate of each lane by its index. A text that a user reads where the item cannot have one.
 */
function laneRatesOf(config: Config, item: ItemRef, rate: Fraction): Map<number, Map<number, number>> | string {
    let registry;
    try {
        registry = createEntityRegistryFromConfig(config);
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
    const machines = registry.getAll().filter(Entity.isMachine).filter(machine => sameItem(machine.output.item_name, item));
    if (machines.length === 0) return `No machine of the build makes ${label(item)}. A setpoint names an item that the build makes.`;
    const weights = rateSharesOf(recipeSharesOf(config, machines, registry, 1), fraction(1));
    const leaves = `No output inserter drops ${label(item)} onto a belt that lists it. Each setpoint after the first leaves the build on a belt.`;
    const by_belt = new Map<number, Fraction>();
    for (const machine of machines) {
        let parts;
        try {
            parts = outputPartsOf(outputPathOf(machine, registry));
        } catch (error) {
            return error instanceof Error ? error.message : String(error);
        }
        if (parts.length === 0) return leaves;
        const share = rate.multiply(weights.get(machine.entity_id.id) ?? fraction(1)).divide(machines.length);
        for (const { inserter, part } of parts) {
            const sink = inserter.sink.entity_id;
            if (!EntityId.isBelt(sink) || !config.belts.some(belt => belt.id === sink.number && belt.lanes.some(lane => sameItem(lane.ingredient, item)))) {
                return EntityId.isChest(sink)
                    ? `Inserter ${inserter.entity_id.number} puts ${label(item)} into a chest. Each setpoint after the first leaves the build on a belt.`
                    : leaves;
            }
            by_belt.set(sink.number, (by_belt.get(sink.number) ?? fraction(0)).add(share.multiply(part)));
        }
    }
    const inserters = registry.getAll().filter(Entity.isInserter);
    const fillersOf = (belt: number) => inserters.filter(it => EntityId.isBelt(it.sink.entity_id) && it.sink.entity_id.number === belt);
    const takenFrom = (belt: number) => takersOf(inserters, [belt], item, fillersOf(belt), laneItemsOf(registry)).length > 0;
    const outputs = [...by_belt.keys()].filter(belt => !takenFrom(belt));
    const kept = outputs.length > 0 ? outputs : [...by_belt.keys()];
    const total = kept.reduce((sum, belt) => sum.add(by_belt.get(belt)!), fraction(0));
    const result = new Map<number, Map<number, number>>();
    for (const id of kept) {
        const belt = config.belts.find(it => it.id === id)!;
        const lanes = belt.lanes.flatMap((lane, index) => sameItem(lane.ingredient, item) ? [{ lane, index }] : []);
        const dead = lanes.find(({ lane }) => lane.lane_end?.kind === "dead_end");
        if (dead !== undefined) {
            return `Lane ${dead.index + 1} of belt ${id} is a dead end, and ${label(item)} leaves the build on it. Remove the lane end: the rate in setpoints gives the lane an infinite end.`;
        }
        const part = by_belt.get(id)!.multiply(rate).divide(total).divide(lanes.length);
        result.set(id, new Map(lanes.map(({ index }) => [index, part.toDecimal()])));
    }
    return result;
}

/** The items of the lanes of a belt of the build, by its number */
const laneItemsOf = (registry: ReadableEntityRegistry) => (belt: number) =>
    registry.getAll().filter(Entity.isBelt).find(it => it.entity_id.number === belt)?.lanes.map(lane => lane.ingredient_name) ?? [];

/**
 * Whether the build takes `item` back off a belt that the output inserters of its machines drop it onto, directly or through
 * a splitter. A build whose output inserters are not found has a refusal of its own.
 */
function isTakenBack(config: Config, item: ItemRef): boolean {
    try {
        const registry = createEntityRegistryFromConfig(config);
        const inserters = registry.getAll().filter(Entity.isInserter);
        const outputs = registry.getAll().filter(Entity.isMachine).filter(machine => sameItem(machine.output.item_name, item))
            .flatMap(machine => outputPartsOf(outputPathOf(machine, registry))).map(({ inserter }) => inserter);
        const belts = [...new Set(outputs.flatMap(it => EntityId.isBelt(it.sink.entity_id) ? [it.sink.entity_id.number] : []))];
        return takersOf(inserters, belts, item, outputs, laneItemsOf(registry)).length > 0;
    } catch {
        return false;
    }
}
