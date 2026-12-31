import { resolve } from "node:path";
import { Worker } from "node:worker_threads";
import { expect, it, onTestFinished } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import type { Config } from "../../config";
import { openNativeSession } from "../../node";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { type ClockAlternative } from "../alternatives/alternatives-types";
import { quiet } from "../generate-blueprint-test-helpers";
import type { MakerLogEvent, MakerLogSink } from "../run-log/maker-log";
import { currentRunBackend, runBackendCounts } from "../plan/run-backend";
import { withRunMemo } from "../plan/run-memo";
import { clockProofReplayOf, type PricedProofSummary, type ProofLedgerRow } from "../assessment";
import type { TickLedgerRow } from "../run-log/tick-ledger";
import { leaveOutBackwardScheduling } from "../../../tests/crafting/backward-scheduling-test-helpers";

// these tests are of the strategies that run before it
leaveOutBackwardScheduling();

const budget = 64 * 1024 * 1024;

/** Two foundries feed an assembler: the selected clock's first recovery repeats after 7 window cycles */
const foundries = () => loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER);

const stoneBrick = () => loadConfigFromFile(config_paths.STONE_BRICK_120_DRILL_DIRECT_INSERT);

function deeperSearch(config: Config): void {
    config.overrides = { ...config.overrides, search_for_fewer_wake_ups: true };
}

const cacheCounts = () => runBackendCounts()?.proof_cache;

function withNativeBudget<T>(bytes: number, run: () => T): T {
    const close = openNativeSession({ proof_cache_bytes: bytes });
    try {
        return run();
    } finally {
        close();
    }
}

function run<T>(bytes: number, simulate: (log: MakerLogSink) => T) {
    return withNativeBudget(bytes, () => {
        const events: MakerLogEvent[] = [];
        const result = simulate(event => {
            if (event.event === "proof_cache" || event.event === "ticks") events.push(event);
        });
        return { result, counts: cacheCounts(), events };
    });
}

const cacheEvents = (events: readonly MakerLogEvent[]) => events.filter(event => event.event === "proof_cache");

function proofPrepareTicks(events: readonly MakerLogEvent[]): number {
    const rows = events.find(event => event.event === "ticks")?.rows as readonly TickLedgerRow[] | undefined;
    return (rows ?? []).filter(row => row.purpose === "priced_proof" && row.stage === "prepare")
        .reduce((total, row) => total + row.ticks, 0);
}

/** Does the work, and adds up the warm-up ticks that its proof-pricing runs took from kept warm-ups */
function countReusedWarmUp<T>(work: () => T) {
    const backend = currentRunBackend()!;
    const core = backend.core;
    let reused_warm_up = 0;
    backend.core = {
        run: request => {
            const answer = core.run(request);
            const options = JSON.parse(JSON.parse(request).options ?? "{}");
            if (options.disturbance_trial?.recover_to_certificate !== undefined || options.prove_repeat_cycles !== undefined) {
                reused_warm_up += JSON.parse(answer).loop_ledger?.warm_up?.warmup_reused ?? 0;
            }
            return answer;
        },
    };
    try {
        return { listing: work(), reused_warm_up };
    } finally {
        backend.core = core;
    }
}

interface ReferenceProof {
    proof: { priced_proof: PricedProofSummary; proof_ledger: readonly ProofLedgerRow[] } | undefined;
    events: MakerLogEvent[];
    reused_warm_up: number;
    counts: ReturnType<typeof cacheCounts>;
}

function decided(proof: PricedProofSummary | undefined) {
    if (proof === undefined) throw new Error("Expected a priced proof");
    const { credited_ticks = 0, rerun_ticks, ...decision } = proof;
    return { decision, replay: rerun_ticks + credited_ticks, credited_ticks };
}

it("prices the selected clock with the same proofs as without saved recoveries, and charges only newly simulated ticks", async () => {
    const config = await foundries();
    deeperSearch(config);
    let reference: Promise<ReferenceProof> | undefined;
    const on = run(budget, makerLog => {
        let original: ClockAlternative | undefined;
        const { listing, reused_warm_up } = countReusedWarmUp(() => generateClockAlternatives(config, { search_stage: "full", logger: quiet, makerLog,
            onClockArrival(run) {
                if (reference !== undefined) return;
                original = run.alternatives.find(clock => clock.id === "takt_batches_observed");
                const ledger = original?.assessment.proof_ledger;
                if (ledger === undefined) return;

                // Replay the original requests in a fresh cache-disabled session while
                // generation prices the selected clock from its saved recoveries.
                const worker = new Worker(resolve(__dirname, "..", "fixtures/uncached-proof.cjs"), {
                    workerData: { ledger, recipes: clockProofReplayOf(ledger) },
                });
                onTestFinished(async () => { await worker.terminate(); });
                reference = new Promise<ReferenceProof>((resolve, reject) => {
                    worker.once("message", resolve);
                    worker.once("error", reject);
                    worker.once("exit", code => reject(new Error(`Uncached proof worker exited without a result (code ${code})`)));
                });
            },
        }));
        const selected = listing.alternatives[listing.selected_index];
        expect(selected.id).toBe("takt_batches_observed");
        expect(original?.result).toBe(selected.result);
        return { proof: decided(selected.assessment.priced_proof), priced_ledger: selected.assessment.proof_ledger, reused_warm_up };
    });
    if (reference === undefined) throw new Error("Expected the selected clock's sampled ledger");
    const off = await reference;
    const off_proof = decided(off.proof?.priced_proof);

    expect(on.counts?.hits).toBeGreaterThanOrEqual(5);
    expect(on.counts?.trials).toBeGreaterThanOrEqual(80);
    expect(on.counts?.retained_bytes).toBe(0);
    expect(on.result.proof.credited_ticks).toBeGreaterThan(0);
    expect(on.result.priced_ledger).toEqual(off.proof?.proof_ledger);
    expect(on.result.proof.decision).toEqual(off_proof.decision);
    // The fresh reference job may need to prepare worlds that generation already prepared.
    // Each side counts the warm-ups it took from its session: generation has one for the first run already, and the
    // reference job has to simulate it. A reused fill is part of the prepare ticks, which are left out on both sides.
    expect(on.result.reused_warm_up).toBeGreaterThan(0);
    expect(on.result.proof.replay + on.result.reused_warm_up - proofPrepareTicks(on.events))
        .toEqual(off_proof.replay + off.reused_warm_up - proofPrepareTicks(off.events));
    expect(off.counts?.saves ?? 0).toBe(0);
    expect(cacheEvents(off.events)).toEqual([]);
    const on_events = cacheEvents(on.events);
    expect(on_events).toHaveLength(1);
    expect(on_events[0]).toMatchObject({ hits: on.counts?.hits, retained_bytes: 0 });
});

it("replays the same proof when the budget is too small to save a recovery", async () => {
    const config = await stoneBrick();
    deeperSearch(config);
    const simulate = (makerLog: MakerLogSink) => {
        const listing = generateClockAlternatives(config, { logger: quiet, makerLog });
        return { selection: listing.selected_index, order: listing.order,
            ledgers: listing.alternatives.map(clock => clock.assessment.proof_ledger),
            proof: decided(listing.alternatives[listing.selected_index].assessment.priced_proof) };
    };
    const on = run(budget, simulate);
    const tiny = run(1, simulate);

    expect(on.counts?.saves).toBeGreaterThan(0);
    expect(tiny.counts).toMatchObject({ hits: 0, saves: 0 });
    expect(tiny.result).toEqual(on.result);
});

it("clears an interrupted generation before reusing the same native job", async () => {
    const config = await stoneBrick();
    deeperSearch(config);
    const interrupted = new Error("stop after a recovery was saved");
    withNativeBudget(budget, () => {
        expect(() => generateClockAlternatives(config, { logger: quiet, makerLog() {},
            onClockArrival() {
                if ((cacheCounts()?.retained_bytes ?? 0) > 0) throw interrupted;
            },
        })).toThrow(interrupted);
        const previous = cacheCounts()!;
        expect(previous.saves).toBeGreaterThan(0);
        expect(previous.retained_bytes).toBe(0);
        withRunMemo(() => {
            expect(cacheCounts()).toMatchObject({ epoch: previous.epoch + 1, saves: 0, hits: 0, retained_bytes: 0 });
            const second = generateClockAlternatives(config, { logger: quiet, makerLog() {} });
            expect(second.alternatives[second.selected_index].assessment.priced_proof?.pilot).toBe("no_repeat");
            const counts = cacheCounts()!;
            expect(counts.hits).toBeLessThanOrEqual(counts.saves);
        });
        expect(cacheCounts()!.retained_bytes).toBe(0);
    });
});

it("saves no recoveries in a default generation, with either budget", async () => {
    const config = await stoneBrick();
    for (const bytes of [0, budget]) {
        const result = run(bytes, makerLog => generateClockAlternatives(config, { logger: quiet, makerLog }));
        expect(result.counts?.saves ?? 0).toBe(0);
        expect(cacheEvents(result.events)).toEqual([]);
    }
});
