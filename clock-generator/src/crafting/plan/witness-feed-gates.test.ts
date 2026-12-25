import { describe, expect, it } from "vitest";
import { ItemMap, itemRef } from "../../data/item-ref";
import type { StockRecording } from "../wake-ups/machine-stock";
import { intermediateStarvation } from "./takt-output-witness";
import {
    coverWitnessMasks, directWitnessMask, encodeWitnessGate, expandWitnessFlags, mixedWitnessMask, mixedWitnessWidth,
    nextWitnessWidth, phaseOf, producerWitnessBus, terminalWitnessBus, validWitnessBus, widenDirectWitnessMask,
    witnessBit, witnessWindows,
} from "./witness-feed-gates";

const bits = (period: number, open: number[]) => Uint8Array.from({ length: period }, (_, i) => Number(open.includes(i)));

describe("witness residue buses", () => {
    it("bounds the multiply at the full one-based clock value", () => {
        const q = 32_767;
        const p = 65_539;
        expect(BigInt(q) * BigInt(p - 1)).toBeLessThan(2n ** 31n);
        expect(BigInt(q) * BigInt(p)).toBeGreaterThanOrEqual(2n ** 31n);
        expect(validWitnessBus({ q: q - 1, p }, p)).toBe(true);
        expect(validWitnessBus({ q, p }, p)).toBe(false);
        expect(validWitnessBus({ q: 1, p: 2 }, 2)).toBe(false);
    });

    it("derives template periods and rejects a colliding single-slot cadence", () => {
        const mask = bits(36, [5, 10, 17, 22, 29, 34]);
        expect(terminalWitnessBus(mask, 6, 1)).toBeNull();
        expect(terminalWitnessBus(mask, 6, 2)).toEqual({ q: 1, p: 12 });
        expect(terminalWitnessBus(mask, 6)).toEqual({ q: 1, p: 12 });
        expect(terminalWitnessBus(bits(36, [5, 17, 29]), 3)).toEqual({ q: 1, p: 12 });
    });

    it("reconciles whole hands across ingredients and bins", () => {
        expect(producerWitnessBus(96, [18, 18, 18, 18])).toEqual({ q: 3, p: 16 });
        expect(producerWitnessBus(144, [12, 12])).toEqual({ q: 1, p: 12 });
        expect(producerWitnessBus(96, [18, 17])).toBeNull();
        expect(producerWitnessBus(96, [17.5, 17.5])).toBeNull();
    });

    it("refuses cold false-on and restart flush mismatches", () => {
        const bus = { q: 1, p: 12 };
        expect(encodeWitnessGate(bits(12, [3, 4]), "arm", bus, 0)).toBeNull();
        expect(encodeWitnessGate(bits(12, [2, 4]), "arm", bus, 0)).toBeNull();
        expect(encodeWitnessGate(bits(12, [2]), "arm", bus, 0)?.open_at_phase_two).toBe(true);
    });

    it("finds a stable minimum cover and keeps each arm's own offset and open routes", () => {
        const period = 36;
        const a = bits(period, [5, 10, 17, 22, 29, 34]);
        const b = bits(period, [6, 11, 18, 23, 30, 35]);
        const buses = [{ q: 1, p: 36 }, { q: 1, p: 12 }, { q: 1, p: 12 }];
        const first = coverWitnessMasks(period, buses, new Map([["a", a], ["b", b]]), ["open"]);
        const other = coverWitnessMasks(period, [...buses].reverse(), new Map([["renamed", b], ["a", a]]), ["open"]);
        expect(first?.buses).toEqual([{ q: 1, p: 12 }]);
        expect(other?.buses).toEqual(first?.buses);
        expect(first?.open_feeds).toEqual(["open"]);
        if (first === null || other === null) throw new Error("Expected an exact bus cover.");
        expect(first.gates[1].bands).toEqual(other.gates[0].bands);
        for (const [i, mask] of [a, b].entries()) {
            const gate = first.gates[i];
            expect(Uint8Array.from({ length: period }, (_, tick) => Number(witnessBit(first, gate, tick)))).toEqual(mask);
            const windows = witnessWindows(first).get(gate.arm)!;
            expect(Uint8Array.from({ length: period }, (_, tick) =>
                Number(windows.some(range => range.contains(tick))))).toEqual(mask.map((_, tick) => mask[(tick + 2) % period]));
        }
    });
});

describe("compiled feed bands", () => {
    it("keeps the tick before a wrap and fills omitted gaps in strict superset order", () => {
        const bus = { q: 1, p: 40 };
        const protected_ticks = new Set([0, 1, 10, 11, 20, 21, 30, 31, 39]);
        const first = directWitnessMask(protected_ticks, bus);
        const effective = expandWitnessFlags(first.flags, bus, 40);
        expect(first.removed[0]).toEqual({ first: 39, length: 8 });
        for (const phase of protected_ticks) expect(effective[phase]).toBe(1);
        const filled = widenDirectWitnessMask(first, bus, 16)!;
        expect(filled.flags.every((bit, i) => bit >= first.flags[i])).toBe(true);
        expect(filled.flags.some((bit, i) => bit > first.flags[i])).toBe(true);
        expect(expandWitnessFlags(filled.flags, bus, 40)[16]).toBe(1);
    });

    it("covers a mixed route over a wrap and borrows a peer width on its own openings", () => {
        const period = 30;
        const openings = [0, 12, 20];
        const protected_ticks = new Set([29, 0, 3, 11, 14, 19, 20]);
        const width = mixedWitnessWidth(openings, protected_ticks, period);
        expect(width).toBe(3);
        const seed = mixedWitnessMask(openings, width, period);
        const peer = nextWitnessWidth(width, [5, 7], 11, 10);
        expect(peer).toBe(5);
        expect(nextWitnessWidth(peer, [], 11, 7)).toBe(7);
        const wider = mixedWitnessMask(openings, peer, period);
        expect([...protected_ticks].every(tick => seed[phaseOf(tick, period)])).toBe(true);
        expect(wider[25]).toBe(1);
        expect(seed[25]).toBe(0);
    });
});

it.each([
    { feed: "producer", producers: new Set(["producer"]) },
    { feed: "belt", producers: new Set<string>() },
])("uses the reference shortage ceiling for a $feed input", ({ producers }) => {
    const pair = { sink: "consumer", item: itemRef("ingredient"), producers };
    const stock: StockRecording = { ticks: 12, inserters: [], machines: [{
        machine_id: pair.sink, recipe: "product", inputs: [{ item: itemRef("ingredient"), series: [0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0] }],
        outputs: [], status: [], products_finished: [], crafts_started: [], crafting_progress: [], bonus_progress: [],
    }] };
    const ceiling = new Map([["consumer", new ItemMap([[itemRef("ingredient"), 2]])]]);
    expect(intermediateStarvation(stock, 1, 9, [pair], ceiling)).toBeNull();
    expect(intermediateStarvation(stock, 1, 11, [pair], ceiling)).toEqual({
        ...pair, referenceMax: 2, firstStarvedTick: 9, maxRun: 4,
    });
});
