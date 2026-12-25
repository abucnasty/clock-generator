import { itemRef as fixtureItem } from '../../../src/data/item-ref';
import { expect } from "vitest";
import type { Config } from "../../../src/config";
import { askCorePart, type PartHand, type PartStep, type PartStock } from "../../core/core-part";
import { inputLanesAreDeadEnds } from "./fixture-mechanics";

/** Ask the native belt pickup for the hand on each tick, starting with any measured lane phases. */
export function pickupHands(config: Config, inserter: string, ticks: number[], seed: PartStep[] = []): PartHand[] {
    const pickups = ticks.map(tick => ({pickup: {inserter, tick}}));
    return askCorePart(config, [...seed, ...pickups]).answers.slice(seed.length) as PartHand[];
}

export function pickupTicks(start: number, count: number): number[] {
    return Array.from({length: count}, (_, index) => start + index);
}

export function grabPattern(hands: PartHand[]): string {
    const grabs = hands.flatMap((hand, i) => hand.quantity > (hands[i - 1]?.quantity ?? 0) ? [i] : []);
    return grabs.map(tick => tick - grabs[0]).join(",");
}

/** Compare the item on every tick up to and including the first full hand. */
export function countsUntilFull(config: Config, id: string, start: number, count: number, item: string): number[] {
    const hands = pickupHands(config, id, pickupTicks(start, count));
    const full = hands.findIndex(hand => hand.quantity === 16);
    expect(full, "the hand fills").toBeGreaterThanOrEqual(0);
    return hands.slice(0, full + 1).map(hand => {
        expect(hand.item).toEqual(fixtureItem(item));
        return hand.quantity;
    });
}

/** One pattern per moving lane phase, one for a backed-up belt. */
export function firstHandPatterns(config: Config, hand_size = 16): Set<string> {
    const input = config.inserters.find(inserter => inserter.source.type === "belt")!;
    const id = `inserter:${input.id}`;
    const backed = inputLanesAreDeadEnds(config);
    const lanes = askCorePart(config, []).build.inserters.find(inserter => inserter.id === id)!.belt_pickup!.lengths.length;
    const patterns = new Set<string>();
    for (let phase = 0; phase < (backed ? 1 : 8); phase++) {
        const seed: PartStep[] = backed ? [] : Array.from({length: lanes}, (_, lane) => ({seed_phase: {inserter: id, lane, phase}}));
        const hands = pickupHands(config, id, pickupTicks(0, 100), seed);
        expect(hands.at(-1)!.quantity, "the hand fills").toBe(hand_size);
        patterns.add(grabPattern(hands));
    }
    return patterns;
}

/** Read the same native stock flag the pickup uses to prevent two grabs in one tick. */
export function selectedPickupLanes(config: Config, id: string, start: number, count: number, item: string) {
    const steps: PartStep[] = [];
    for (const tick of pickupTicks(start, count)) {
        steps.push({pickup: {inserter: id, tick}});
        for (const lane of [0, 1]) steps.push({pickup_stock: {inserter: id, lane, tick, taken_at: true}});
    }
    const {answers} = askCorePart(config, steps);
    const counts: number[] = [], selected: number[] = [];
    for (let i = 0; i < answers.length; i += 3) {
        const hand = answers[i] as PartHand;
        expect(hand.item).toEqual(fixtureItem(item));
        counts.push(hand.quantity);
        const lane = (answers.slice(i + 1, i + 3) as PartStock[]).findIndex(stock => stock.taken_at);
        if (lane >= 0) selected.push(lane + 1);
        if (hand.quantity === 16) break;
    }
    return {counts, selected};
}

/** Replay arrivals and drops observed in a probe. Later hand counts and lane positions come from the native pickup. */
export function recordedPickupFrames(config: Config, samples: {tick: number; held: number}[], item: string,
    seed: PartStep[], mode: "while-collecting" | "all-ticks", hand_size: number) {
    const input = config.inserters.find(ins => ins.source.type === "belt")!;
    const inserter = `inserter:${input.id}`;
    const steps: PartStep[] = [...seed];
    const reads: {sample: number; hand: number; lanes: number[]}[] = [];
    let collecting = false, starts = 0;
    for (let index = 1; index < samples.length; index++) {
        const previous = samples[index - 1], current = samples[index];
        if (current.tick !== previous.tick + 1) throw new Error("Pickup comparison needs consecutive samples");
        if (current.held < previous.held || (mode === "while-collecting" && current.held === 0)) {
            let remaining = 0;
            if (mode === "all-ticks" && previous.held - current.held < hand_size) {
                // Subtract the observed delivery from the independently predicted hand for a partial drop.
                const prefix = askCorePart(config, [...steps, {hand: {inserter}}]);
                const before = prefix.answers.at(-1) as PartHand;
                remaining = Math.max(0, before.quantity - (previous.held - current.held));
            }
            steps.push({hold: {inserter, item: fixtureItem(item), quantity: remaining}});
            collecting = false;
        }
        if (current.held > previous.held && previous.held === 0) {
            collecting = true;
            starts++;
        }
        // a hand that was full before this tick has left the belt: a pickup asked of it would keep a stack in view for the next hand
        if (mode === "all-ticks" && previous.held === hand_size) collecting = false;
        if (!collecting && mode === "while-collecting") continue;
        const tick = current.tick;
        const hand = steps.length;
        steps.push(collecting ? {pickup: {inserter, tick}} : {hand: {inserter}});
        const lanes = [0, 1].map(lane => steps.push({pickup_stock: {inserter, lane, tick}}) - 1);
        reads.push({sample: index, hand, lanes});
    }
    const {answers} = askCorePart(config, steps);
    return {starts, frames: reads.map(read => ({index: read.sample, hand: answers[read.hand] as PartHand,
        lanes: read.lanes.map(i => answers[i] as PartStock)}))};
}
