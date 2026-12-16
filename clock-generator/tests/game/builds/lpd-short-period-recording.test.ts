import path from "node:path";
import {expect, test} from "vitest";
import {loadConfigFromFile} from "../../../src/config/loader";
import {readCommittedJson} from "../../committed-data.cjs";
import {type ClockSample, type InputId, type Position, gamePickupSample, heldBackPickup, judgeShortClock, watchedInputs} from "./lpd-short-period-judgement";
import {recordedRepeats, shortClockFixture, shortClockInputs, shortClockReference, shortClockRule} from "./lpd-short-period-reference";

// Factorio 2.1.24, run-8YWKne on e7d7267b. Keep all 33 windows, including the sample at the last boundary.
const capture: {samples: ClockSample[]; pickup: Record<InputId, Position>} =
    readCommittedJson(path.join(shortClockFixture, "game-recording.json.zst"));
// An independent recount of the saved game pins the measured held-back update indices. Refresh them with the recording.
const recordedHeldBack: Record<InputId, number[]> = readCommittedJson(path.join(shortClockFixture, "game-held-back-updates.json.zst"));

async function replay() {
    const config = await loadConfigFromFile(path.join(shortClockFixture, "two-stage-short-clock.config.json"));
    const feeds = shortClockInputs(config);
    const reference = shortClockReference(config, feeds);
    const rule = shortClockRule(feeds, capture.pickup, reference);
    return {reference, rule};
}

test("the recorded game matches output and held-back counts across all settled repeats", async () => {
    const {reference, rule} = await replay();
    const {recordTicks, repeatTicks} = reference;
    expect(capture.samples).toHaveLength(recordTicks + 1);
    const verdict = judgeShortClock(capture.samples, rule);
    expect(verdict.windows.map(window => window.drops)).toEqual(reference.outputPerWindow);
    expect(verdict.repeats).toHaveLength(recordedRepeats);
    for (const [repeat, result] of verdict.repeats.entries()) {
        for (const id of watchedInputs) {
            const count = recordedHeldBack[id].filter(index => Math.floor(index / repeatTicks) === repeat).length;
            expect(result.heldBack[id], `inserter ${id} in repeat ${repeat + 1}`).toBe(count);
        }
        expect(result.matches).toBe(true);
    }
    expect(verdict.passes).toBe(true);
});

test("the three input inserters match the simulator hands, pickups and native drops on every update", async () => {
    const {reference, rule} = await replay();
    const {period, recordTicks, windowsPerRepeat} = reference;
    // Align by ingredient stocks in the first complete clock window. Hand and drop timing
    // play no part in selecting the phase within the repeat.
    const offsets = Array.from({length: windowsPerRepeat}, (_, window) => window * period)
        .filter(offset => capture.samples.slice(0, period).every((sample, k) => watchedInputs.every(id =>
            sample.inputs[id].ingredient === reference.inputAt(id, reference.start + offset + k).ingredient)));
    expect(offsets).toHaveLength(1);
    const [offset] = offsets;
    const tickOfUpdate = (k: number) => reference.start + (offset + k) % (reference.end - reference.start);

    expect(new Set(capture.samples.slice(0, -1).map((_, k) => tickOfUpdate(k))).size).toBe(recordTicks);
    for (const id of watchedInputs) {
        const drops = new Map(reference.dropsOf(id)
            .filter(drop => drop.tick >= reference.eventTick(reference.start) && drop.tick < reference.eventTick(reference.end))
            .map(drop => [drop.tick, drop]));
        const differences = {hands: 0, pickups: 0, drops: 0, heldBack: 0};
        const heldBackUpdates: number[] = [];
        let pickups = 0, deposits = 0;
        for (let k = 0; k < recordTicks; k++) {
            const j = tickOfUpdate(k);
            const game = gamePickupSample(capture.samples[k].inputs[id], capture.pickup[id]);
            const nextGame = capture.samples[k + 1].inputs[id].hand;
            const sim = reference.inputAt(id, j);
            const nextSim = reference.inputAt(id, j + 1).hand;
            const pickup = Math.max(0, nextGame - game.hand);
            const deposit = Math.max(0, game.hand - nextGame);
            const nativeDrop = drops.get(reference.eventTick(j));
            if (game.hand !== sim.hand || nextGame !== nextSim) differences.hands++;
            if (pickup !== Math.max(0, nextSim - sim.hand)) differences.pickups++;
            if (deposit !== (nativeDrop?.items ?? 0) || (nativeDrop && nativeDrop.item.name !== rule.inputs[id].item)) differences.drops++;
            const heldBack = heldBackPickup(game, nextGame, rule.inputs[id]);
            if (heldBack !== heldBackPickup(sim, nextSim, rule.inputs[id])) differences.heldBack++;
            if (heldBack) heldBackUpdates.push(k);
            pickups += Number(pickup > 0);
            deposits += Number(deposit > 0);
        }
        expect(differences, `inserter ${id}`).toEqual({hands: 0, pickups: 0, drops: 0, heldBack: 0});
        expect(heldBackUpdates, `inserter ${id}`).toEqual(recordedHeldBack[id]);
        expect({pickups, deposits}, `inserter ${id}`).toEqual({pickups: drops.size, deposits: drops.size});
    }
});
