import path from "node:path";
import {expect, test} from "vitest";
import {readCommittedJson} from "../../committed-data.cjs";
import {type ClockSample, type InputId, type Position, gamePickupSample, heldBackPickup, judgeShortClock, watched_inputs} from "./lpd-short-period-judgement";
import {recorded_repeats, shortClockConfig, short_clock_fixture, shortClockInputs, shortClockReference, shortClockRule} from "./lpd-short-period-reference";

// Factorio 2.1.24, run-8YWKne on e7d7267b. Keep all 33 windows, including the sample at the last boundary.
const capture: {samples: ClockSample[]; pickup: Record<InputId, Position>} =
    readCommittedJson(path.join(short_clock_fixture, "game-recording.json.zst"));
// An independent recount of the saved game pins the measured held-back update indices. Refresh them with the recording.
const recorded_held_back: Record<InputId, number[]> = readCommittedJson(path.join(short_clock_fixture, "game-held-back-updates.json.zst"));

async function replay() {
    const config = await shortClockConfig();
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
    expect(verdict.repeats).toHaveLength(recorded_repeats);
    for (const [repeat, result] of verdict.repeats.entries()) {
        for (const id of watched_inputs) {
            const count = recorded_held_back[id].filter(index => Math.floor(index / repeatTicks) === repeat).length;
            expect(result.held_back[id], `inserter ${id} in repeat ${repeat + 1}`).toBe(count);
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
        .filter(offset => capture.samples.slice(0, period).every((sample, k) => watched_inputs.every(id =>
            sample.inputs[id].ingredient === reference.inputAt(id, reference.start + offset + k).ingredient)));
    expect(offsets).toHaveLength(1);
    const [offset] = offsets;
    const tickOfUpdate = (k: number) => reference.start + (offset + k) % (reference.end - reference.start);

    expect(new Set(capture.samples.slice(0, -1).map((_, k) => tickOfUpdate(k))).size).toBe(recordTicks);
    for (const id of watched_inputs) {
        const drops = new Map(reference.dropsOf(id)
            .filter(drop => drop.tick >= reference.eventTick(reference.start) && drop.tick < reference.eventTick(reference.end))
            .map(drop => [drop.tick, drop]));
        const differences = {hands: 0, pickups: 0, drops: 0, heldBack: 0};
        const held_back_updates: number[] = [];
        let pickups = 0, deposits = 0;
        for (let k = 0; k < recordTicks; k++) {
            const j = tickOfUpdate(k);
            const game = gamePickupSample(capture.samples[k].inputs[id], capture.pickup[id]);
            const next_game = capture.samples[k + 1].inputs[id].hand;
            const sim = reference.inputAt(id, j);
            const next_sim = reference.inputAt(id, j + 1).hand;
            const pickup = Math.max(0, next_game - game.hand);
            const deposit = Math.max(0, game.hand - next_game);
            const native_drop = drops.get(reference.eventTick(j));
            if (game.hand !== sim.hand || next_game !== next_sim) differences.hands++;
            if (pickup !== Math.max(0, next_sim - sim.hand)) differences.pickups++;
            if (deposit !== (native_drop?.items ?? 0) || (native_drop && native_drop.item.name !== rule.inputs[id].item)) differences.drops++;
            const held_back = heldBackPickup(game, next_game, rule.inputs[id]);
            if (held_back !== heldBackPickup(sim, next_sim, rule.inputs[id])) differences.heldBack++;
            if (held_back) held_back_updates.push(k);
            pickups += Number(pickup > 0);
            deposits += Number(deposit > 0);
        }
        expect(differences, `inserter ${id}`).toEqual({hands: 0, pickups: 0, drops: 0, heldBack: 0});
        expect(held_back_updates, `inserter ${id}`).toEqual(recorded_held_back[id]);
        expect({pickups, deposits}, `inserter ${id}`).toEqual({pickups: drops.size, deposits: drops.size});
    }
});
