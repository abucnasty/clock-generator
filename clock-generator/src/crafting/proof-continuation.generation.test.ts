import { resolve } from "node:path";
import { expect, it } from "vitest";
import { decompressed } from "../../tests/committed-data.cjs";
import { parseConfig } from "../config/loader";
import { openNativeSession } from "../core-node";
import { generateClockAlternatives } from "./alternatives";
import { quiet } from "./generate-blueprint-test-helpers";
import { runBackendCounts } from "./plan/run-backend";
import { withRunMemo } from "./plan/run-memo";
import type { PricedProofSummary } from "./proof-ledger";

const witness = async () => {
    const config = await parseConfig(decompressed(resolve(__dirname, "fixtures/takt-output-only.json.zst")));
    config.setpoint = { ...config.setpoint, items_per_second: 960 / 11 };
    return config;
};

type CacheCounts = { epoch: number; saves: number; hits: number; trials: number; retained_bytes: number };
const cacheCounts = () => (runBackendCounts() as { proof_cache?: CacheCounts })?.proof_cache;

function withNativeBudget<T>(bytes: number, run: () => T): T {
    const open: (options: { proof_cache_bytes: number }) => () => void = openNativeSession;
    const close = open({ proof_cache_bytes: bytes });
    try {
        return run();
    } finally {
        close();
    }
}

const decided = (proof: (PricedProofSummary & { credited_ticks?: number }) | undefined) => {
    if (proof === undefined) throw new Error("The witness must ask for a priced proof");
    const { credited_ticks = 0, rerun_ticks, ...decision } = proof;
    return { decision, replay: rerun_ticks + credited_ticks, credited_ticks };
};

it("continues the selected witness with the same proofs and charges only newly simulated ticks", async () => {
    const config = await witness();
    config.overrides = { ...config.overrides, search_for_fewer_wake_ups: true };
    const run = () => {
        const listing = generateClockAlternatives(config, { logger: quiet, maker_log() {} });
        const selected = listing.alternatives[listing.selected_index];
        return { selection: [listing.selected_index, selected.id], order: listing.order,
            ledgers: listing.alternatives.map(clock => clock.assessment.proof_ledger),
            proof: decided(selected.assessment.priced_proof), counts: cacheCounts() };
    };

    const off = withNativeBudget(0, run);
    const tiny = withNativeBudget(1, run);
    const on = withNativeBudget(64 * 1024 * 1024, run);
    expect(tiny.counts?.hits ?? 0).toBe(0);
    expect(tiny.counts?.saves ?? 0).toBe(0);
    expect(on.counts?.hits).toBeGreaterThanOrEqual(11);
    expect(on.counts?.trials).toBeGreaterThanOrEqual(176);
    expect(on.counts?.retained_bytes).toBe(0);
    expect(on.proof.credited_ticks).toBeGreaterThan(0);
    for (const result of [tiny, on]) {
        expect(result.selection).toEqual(off.selection);
        expect(result.order).toEqual(off.order);
        expect(result.ledgers).toEqual(off.ledgers);
        expect(result.proof.decision).toEqual(off.proof.decision);
        expect(result.proof.replay).toEqual(off.proof.replay);
    }
    expect(off.counts?.saves ?? 0).toBe(0);
});

it("clears an interrupted generation before reusing the same native job", async () => {
    const config = await witness();
    config.overrides = { ...config.overrides, search_for_fewer_wake_ups: true };
    const interrupted = new Error("stop after a recovery was saved");
    withNativeBudget(64 * 1024 * 1024, () => {
        expect(() => generateClockAlternatives(config, { logger: quiet, maker_log() {},
            on_clock_arrival() {
                if ((cacheCounts()?.retained_bytes ?? 0) > 0) throw interrupted;
            },
        })).toThrow(interrupted);
        const previous = cacheCounts()!;
        expect(previous.saves).toBeGreaterThan(0);
        expect(previous.retained_bytes).toBe(0);
        withRunMemo(() => {
            expect(cacheCounts()!.epoch).toBe(previous.epoch + 1);
            expect(cacheCounts()!.saves).toBe(0);
            expect(cacheCounts()!.hits).toBe(0);
            expect(cacheCounts()!.retained_bytes).toBe(0);
            const second = generateClockAlternatives(config, { logger: quiet, maker_log() {} });
            expect(second.alternatives[second.selected_index].assessment.priced_proof?.pilot).toBe("proved");
            const counts = cacheCounts()!;
            expect(counts.hits).toBeLessThanOrEqual(counts.saves);
        });
        expect(cacheCounts()!.retained_bytes).toBe(0);
    });
});

it("saves no recoveries in a default generation, with either budget", async () => {
    const config = await witness();
    for (const budget of [0, 64 * 1024 * 1024]) {
        withNativeBudget(budget, () => {
            generateClockAlternatives(config, { logger: quiet, maker_log() {} });
            expect(cacheCounts()?.saves ?? 0).toBe(0);
        });
    }
});
