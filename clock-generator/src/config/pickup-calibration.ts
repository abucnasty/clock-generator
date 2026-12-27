import { ItemSet, sameItem } from "../data/item-ref";
import { type ItemRef } from "../data/item-ref";
import { machineFuelOf } from "./supplied-fuel";
import { effectiveHandSize } from "../entities/inserter/inserter";
import {
    BELT_PICKUP_KNOWN_MISMATCHES, BELT_PICKUP_PLACES, beltPickupCalibrationOf, beltPickupKeyText, beltPickupPlaceHolds, configuredHandSize, type BeltPickupKey, type BeltPickupPlace,
} from "../entities/inserter/metadata/inserter-spec";
import type { Logger } from "../common/logger";
import { beltPickupKeysOf, cellOf, type BeltPickupCell } from "./inserter-scope";
import { modelLanesOf } from "../crafting/shared-lanes/shared-lane-lanes";
import { beltSpeedOf, laneItemsPerSecond } from "../entities/belt/belt-speed";
import { chestAcceptsItem } from "./chest-acceptance";
import { recipeForItemTransfers } from "./output-transfer";
import { filtersExclude } from "./inserter-filters";
import { Config } from "./schema";
import { InserterConfig } from "./schema-entities";
import { chestAsModelled } from "./modelled-chest";
import { buildToNameOf } from "../crafting/names/build-names";
import { beltNameInText, capitalized, inserterNameInText, NO_BUILD, textWords, theName, type BuildToName } from "../crafting/names/entity-name";

/**
 * A belt pickup outside what belt pickup timing was calibrated on: an item an inserter takes off a belt in stacks other
 * than 4, or with a hand other than 16, or where a recording shows a known mismatch. Nothing was measured there, or it
 * differs from the game, so the simulator's timing is untested.
 */
export interface UncalibratedBeltPickup {
    inserter_id: number;
    belt_id: number;
    item: ItemRef;
    /** The stack sizes other than 4 of the belt's lanes that carry the item, smallest first; empty when all are 4 */
    lane_stack_sizes: number[];
    /** The inserter's hand for the item, when it is not 16 */
    hand_size: number | null;
    /** The item's own stack size, when it is what makes the hand smaller than the inserter's */
    item_stack_size: number | null;
    /**
     * Only for another inserter than the legendary stack inserter: the hands its belt pickup was recorded with in the
     * game. Its `hand_size` is set when its hand is none of them.
     */
    recorded_hands?: readonly number[];
    /**
     * Only for another inserter than the legendary stack inserter: a lane it takes from that is not the one of the
     * recordings (one inserter on a full lane), because the copies share it or because it is supplied with less than it carries.
     */
    lane_supply?: "shared" | "underfed";
}

/** What the sink of an inserter takes of an item, as the coverage check reads it: a machine its ingredients and fuel */
function sinkTakes(config: Config, inserter: InserterConfig, item: ItemRef): boolean {
    const sink = inserter.sink;
    if (sink.type === "machine") {
        const machine = config.machines.find(it => it.id === sink.id);
        if (machine === undefined) return false;
        return recipeForItemTransfers(machine.recipe).ingredients.some(it => sameItem(it.name, item))
            || sameItem(machineFuelOf(machine, config), item);
    }
    if (sink.type === "chest") {
        const chest = config.chests?.find(it => it.id === sink.id);
        return chest !== undefined && chestAcceptsItem(chestAsModelled(config, chest), item);
    }
    return false;
}

/**
 * The belt pickup of another inserter than the legendary stack inserter where it is outside the game recordings and
 * runs all the same (inserter-scope.ts cellOf): a hand that was not recorded, or a lane that the copies share or that is
 * supplied with less than it carries (the recordings have one inserter on a full lane). One entry for each item it takes
 * where that holds; a refused pickup gives none.
 */
function otherInserterPickupsOf(config: Config, inserter: InserterConfig, inserter_id: number, belt: Config["belts"][number]): UncalibratedBeltPickup[] {
    const cell = cellOf(config, inserter);
    if (cell === null || cell.outcome === "legacy" || cell.outcome === "refused") return [];
    const items = cell.outcome === "hand not recorded" ? [cell.item] : cell.keys.length === 0 ? []
        : [...new ItemSet(belt.lanes.flatMap(lane => lane.ingredient === null ? [] : [lane.ingredient]))].filter(it => !filtersExclude(inserter, it) && sinkTakes(config, inserter, it));
    return items.flatMap(item => otherInserterPickupOf(config, inserter, inserter_id, belt, cell, item));
}

/** otherInserterPickupsOf for one of the items that the inserter takes */
function otherInserterPickupOf(
    config: Config, inserter: InserterConfig, inserter_id: number, belt: Config["belts"][number],
    cell: Extract<BeltPickupCell, { outcome: "admitted" | "hand not recorded" }>, item: ItemRef,
): UncalibratedBeltPickup[] {
    const carried = belt.lanes.filter(lane => sameItem(lane.ingredient, item));
    const underfed = carried.some(lane => lane.supply_rate !== undefined
        && lane.supply_rate < laneItemsPerSecond(beltSpeedOf(belt.type), lane.stack_size).toDecimal());
    // as the run decides it: a lane that two or more takers take from together (shared-lane-lanes.ts)
    const shared = modelLanesOf(config).some(lane => lane.belt_id === belt.id && lane.shared && sameItem(belt.lanes[lane.lane - 1]?.ingredient, item));
    const lane_supply = underfed ? "underfed" : shared ? "shared" : undefined;
    const hand_size = cell.outcome === "hand not recorded" ? cell.hand : null;
    if (hand_size === null && lane_supply === undefined) return [];
    const recorded_hands = cell.outcome === "hand not recorded" ? cell.recorded_hands : [effectiveHandSize(configuredHandSize(inserter), item)];
    return [{ inserter_id, belt_id: belt.id, item, lane_stack_sizes: [], hand_size,
        item_stack_size: hand_size !== null && hand_size < configuredHandSize(inserter) ? hand_size : null,
        recorded_hands, ...(lane_supply && { lane_supply }) }];
}

/** Whether a recording of this pickup shows a known mismatch of the legendary stack inserter */
const isKnownMismatch = (key: BeltPickupKey): boolean => BELT_PICKUP_KNOWN_MISMATCHES.some(mismatch => mismatch.key === beltPickupKeyText(key));

/**
 * Whether the recordings of a place clear the legendary stack inserter's "not tested" warning for this pickup: the place
 * says so (clears_not_tested_warning), it was recorded there with each supply its lanes may have, and none of these is a
 * known mismatch.
 */
function clearedByRecordings(config: Config, inserter: InserterConfig, places: readonly BeltPickupPlace[]): boolean {
    const clearing = places.filter(place => place.clears_not_tested_warning);
    if (clearing.length === 0) return false;
    const keys = beltPickupKeysOf(config, inserter);
    return keys !== null && keys.every(key => clearing.some(place => beltPickupPlaceHolds(place, key))
        && !isKnownMismatch(key));
}

/** The belt pickups of an inserter that are outside the calibration, one per item it takes off its belt */
function uncalibratedPickupsOf(config: Config, inserter: InserterConfig, inserter_id: number, places: readonly BeltPickupPlace[]): UncalibratedBeltPickup[] {
    const source = inserter.source;
    const belt = source.type === "belt" ? config.belts.find(it => it.id === source.id) : undefined;
    // the hand and the belt stack the calibration row was measured with (inserter-spec.ts); a kind outside it is refused
    const calibration = beltPickupCalibrationOf(inserter);
    if (belt === undefined) return [];
    if (calibration === null) return otherInserterPickupsOf(config, inserter, inserter_id, belt);
    if (clearedByRecordings(config, inserter, places)) return [];
    const mismatch = beltPickupKeysOf(config, inserter)?.some(isKnownMismatch) === true;
    const hand = configuredHandSize(inserter);
    const items = [...new ItemSet(belt.lanes.flatMap(lane => lane.ingredient === null ? [] : [lane.ingredient]))]
        .filter(item => !filtersExclude(inserter, item) && sinkTakes(config, inserter, item));
    return items.flatMap(item => {
        const lane_stack_sizes = [...new Set(belt.lanes.filter(lane => sameItem(lane.ingredient, item)).map(lane => lane.stack_size))]
            .filter(size => size !== calibration.belt_stack_size).sort((a, b) => a - b);
        // the simulator's own pickup hand: the item's stack size cuts it, the belt stack does not
        const item_hand = effectiveHandSize(hand, item);
        const hand_size = item_hand === calibration.hand_size ? null : item_hand;
        if (lane_stack_sizes.length === 0 && hand_size === null && !mismatch) return [];
        return [{ inserter_id, belt_id: belt.id, item, lane_stack_sizes, hand_size,
            item_stack_size: hand_size !== null && hand_size < hand ? hand_size : null }];
    });
}

/**
 * Every belt pickup of a config whose timing is not tested. For the legendary stack inserter: an item it takes in belt
 * stacks other than 4 or with a hand other than 16, or where a recording shows a known mismatch. For any other inserter that the lookup lets run (cellOf): a hand
 * that was not recorded for its kind, a lane that the copies share, or a lane supplied with less than it carries; a
 * pickup that the lookup refuses gives none. Read from the config alone, so that the live editor can show it
 * while the build is half made: an inserter whose recipe, fuel or item the data does not know is left out, never thrown
 * on. `places` holds what was recorded; a test gives its own.
 */
export function uncalibratedBeltPickups(config: Config, places: readonly BeltPickupPlace[] = BELT_PICKUP_PLACES): UncalibratedBeltPickup[] {
    return config.inserters.flatMap((inserter, index) => {
        try {
            return uncalibratedPickupsOf(config, inserter, inserter.id ?? index + 1, places);
        } catch {
            return [];
        }
    });
}

const article = (count: number) => /^(8|1[18]$)/.test(String(count)) ? "an" : "a";

/** "Inserter 3 picks up iron plate from belt 2 in 2-item belt stacks with a 12-item hand." */
export function describeUncalibratedPickup(pickup: UncalibratedBeltPickup, names: { build: BuildToName; numbered: boolean } = { build: NO_BUILD, numbered: false }): string {
    const sizes = pickup.lane_stack_sizes;
    const stacks = sizes.length === 0 ? ""
        : ` in ${sizes.slice(0, -1).map(size => `${size}-`).join(", ")}${sizes.length > 1 ? " and " : ""}${sizes[sizes.length - 1]}-item belt stacks`;
    const hand = pickup.hand_size === null ? ""
        : ` with ${article(pickup.hand_size)} ${pickup.hand_size}-item hand`
            + (pickup.item_stack_size === null ? "" : ` (${textWords().item(pickup.item)} stacks to ${pickup.item_stack_size})`);
    const options = { numbered: names.numbered };
    const inserter = capitalized(theName(inserterNameInText(pickup.inserter_id, names.build, options)));
    const lane = pickup.lane_supply === undefined ? "" : pickup.lane_supply === "shared" ? " on a lane that the copies share" : " on a lane that is not full";
    return `${inserter} picks up ${textWords().item(pickup.item)} from ${theName(beltNameInText(pickup.belt_id, names.build, options))}${stacks}${hand}${lane}.`;
}

/** What the belt pickup of the other inserters was compared with the game on */
export const OTHER_INSERTER_BELT_PICKUP = "Belt pickup by another inserter than the legendary stack inserter is compared with the game for one inserter "
    + "on a full lane. The hands compared are 1 and 4 (bulk inserter: 10 and 12; stack inserter: 4, 15 and 16)";

/**
 * The warning for a build with belt pickups outside the calibration, the same in the log and in the live editor; null
 * when every belt pickup is inside it.
 */
export function beltPickupNotTestedNote(pickups: readonly UncalibratedBeltPickup[], build: BuildToName = NO_BUILD): string | null {
    if (pickups.length === 0) {
        return null;
    }
    // a note of the form and the log: the inserter and the belt by their items, with their numbers to find the rows by
    const described = (list: readonly UncalibratedBeltPickup[]) => list.map(pickup => describeUncalibratedPickup(pickup, { build, numbered: true })).join(" ");
    const calibrated_kind = pickups.filter(pickup => pickup.recorded_hands === undefined);
    const other = pickups.filter(pickup => pickup.recorded_hands !== undefined);
    const parts: string[] = [];
    if (calibrated_kind.length > 0) {
        parts.push(`${described(calibrated_kind)} The clock may not match the game.`);
    }
    if (other.length > 0) parts.push(`${described(other)} ${OTHER_INSERTER_BELT_PICKUP}. In other builds the clock may not match the game.`);
    return `Not tested: ${parts.join(" ")}`;
}

/** Logs the warning once for a generation whose config has belt pickups outside the calibration */
export function warnUncalibratedBeltPickups(config: Config, logger: Logger): void {
    const pickups = uncalibratedBeltPickups(config);
    const note = beltPickupNotTestedNote(pickups, pickups.length === 0 ? NO_BUILD : buildToNameOf(config));
    if (note !== null) {
        logger.warn(note);
    }
}
