import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { loadConfigFromFile } from "../config/loader";
import { config_paths } from "../config/config-paths";
import type { Config } from "../config/schema";
import { generateClockAlternatives } from "./alternatives";
import { type GenerateClockOptions } from "./plan/unclocked-run-types";
import { quiet } from "./generate-blueprint-test-helpers";
import { openNativeSession } from "../core-node";
import { watchNativeTicks } from "../../tests/core/core-backend";
import { TICK_LOOPS, withTickLedger, type TickLedgerCount } from "./tick-ledger";

const total = (count: TickLedgerCount) => count.rows.reduce((sum, row) => sum + row.ticks, 0);

/**
 * One generation of a small build (accumulator 320 unless another is given), with a ledger open. The ticks of the generation are counted
 * apart, at the tick itself: the native job reports its executed loop ticks independently of the ledger.
 */
async function generatedCounted(options: Partial<GenerateClockOptions> = {}, overrides: Config["overrides"] = {},
    read_shadows = true, file: string = config_paths.ACCUMULATOR_320): Promise<{ count: TickLedgerCount; calls: number }> {
    const loaded = await loadConfigFromFile(file);
    const config = { ...loaded, overrides: { ...loaded.overrides, ...overrides } };
    const close = openNativeSession();
    const watch = watchNativeTicks();
    try {
        let count: TickLedgerCount | undefined;
        withTickLedger(counted => { count = counted; }, () => generateClockAlternatives(config, { logger: quiet, ...options }), { read_shadows });
        return { count: count!, calls: watch.ticks() };
    } finally {
        watch.close();
        close();
    }
}

/** The ticks simulated with no ledger asked for are the ticks simulated with one: the ledger asks for no run and changes none */
async function callsWithNoLedger(): Promise<number> {
    const config = await loadConfigFromFile(config_paths.ACCUMULATOR_320);
    const close = openNativeSession();
    const watch = watchNativeTicks();
    try {
        withTickLedger(undefined, () => generateClockAlternatives(config, { logger: quiet }));
        return watch.ticks();
    } finally {
        watch.close();
        close();
    }
}

describe("the tick ledger of a generation", () => {
    let generation: Awaited<ReturnType<typeof generatedCounted>>;
    let calls_with_no_ledger: number;

    beforeAll(async () => {
        generation = await generatedCounted();
        calls_with_no_ledger = await callsWithNoLedger();
    }, 600_000);

    it("counts every tick the generation simulates: the ledger's ticks equal the native job's executed ticks", () => {
        expect(generation.calls).toBeGreaterThan(0);
        expect(total(generation.count)).toBe(generation.calls);
    });

    it("leaves no tick without a purpose", () => {
        expect(generation.count.rows.filter(row => row.purpose === "no_purpose")).toEqual([]);
    });

    it("tells the loops apart: the prepare, the warm-up and the recorded run, and the loss trials of one copy", () => {
        const loops = new Set(generation.count.rows.map(row => row.loop));
        for (const loop of ["prepare_step", "warmup_step", "simulate_step", "loss_trials"] as const) expect(loops.has(loop), loop).toBe(true);
        expect(TICK_LOOPS.filter(loop => loops.has(loop)).length).toBeGreaterThanOrEqual(4);
        expect(generation.count.rows.filter(row => row.loop === "loss_trials").every(row => row.purpose === "trial_one_copy")).toBe(true);
    });

    it("simulates the same ticks with a work-only ledger and with no ledger", async () => {
        const work_only = await generatedCounted({}, {}, false);
        expect(total(work_only.count)).toBe(work_only.calls);
        expect(work_only.calls).toBe(calls_with_no_ledger);
    }, 600_000);

    it("gives every warm-up run a shadow or none: for each maker and purpose the shadows are the runs of the warm-up loop", () => {
        const runsOf = (rows: { maker: string | null; purpose: string; runs: number }[]) => {
            const runs = new Map<string, number>();
            for (const row of rows) runs.set(`${row.maker}/${row.purpose}`, (runs.get(`${row.maker}/${row.purpose}`) ?? 0) + row.runs);
            return [...runs].sort(([a], [b]) => a < b ? -1 : 1);
        };
        const warmups = runsOf(generation.count.rows.filter(row => row.loop === "warmup_step"));
        expect(warmups.length).toBeGreaterThan(0);
        expect(runsOf(generation.count.shadows)).toEqual(warmups);
        const found = generation.count.shadows.filter(row => row.outcome === "found");
        expect(found.length).toBeGreaterThan(0);
        for (const row of generation.count.shadows) {
            expect(row.ran, JSON.stringify(row)).toBeLessThanOrEqual(row.asked);
            if (row.outcome === "found") expect(row.cycle!, JSON.stringify(row)).toBeGreaterThanOrEqual(1);
            if (row.outcome === "found") expect(row.cycle!, JSON.stringify(row)).toBeLessThanOrEqual(row.ran);
            else expect(row.cycle).toBeNull();
        }
    });
});

it("counts all native ticks with orbit judging active, including loss trials", async () => {
    vi.stubEnv("CLOCK_ORBIT_JUDGING", "1");
    try {
        const { count, calls } = await generatedCounted();
        expect(count.rows.some(row => row.loop === "loss_trials" && row.ticks > 0)).toBe(true);
        expect(total(count)).toBe(calls);
    } finally {
        vi.unstubAllEnvs();
    }
}, 600_000);

// The describes below generate copper cable (a 2 s job of the record) in place of accumulator 320 (27 s): each needs only a run that its
// option or switch adds, which copper cable makes too.

// the maker log and its repeat check run a clock again, only where the log asks for them
describe("the tick ledger of a generation with the maker log and its repeat check", () => {
    let generation: Awaited<ReturnType<typeof generatedCounted>>;

    beforeAll(async () => {
        generation = await generatedCounted({ makerLog: () => { }, maker_log_repeat_check: true }, {}, true, config_paths.COPPER_CABLE_FAST);
    }, 600_000);

    it("counts every tick, and the repeat check's runs to their own purpose", () => {
        expect(total(generation.count)).toBe(generation.calls);
        expect(generation.count.rows.filter(row => row.purpose === "no_purpose")).toEqual([]);
        expect(generation.count.rows.some(row => row.purpose === "repeat_check" && row.ticks > 0)).toBe(true);
    });
});

// the proof of every start phase runs in the loop of its own, and only where CLOCK_PROOF_PHASES asks for it
describe("the tick ledger of a generation that proves every start phase", () => {
    let generation: Awaited<ReturnType<typeof generatedCounted>>;
    const proof = process.env.CLOCK_PROOF_PHASES;

    beforeAll(async () => {
        process.env.CLOCK_PROOF_PHASES = "1";
        generation = await generatedCounted({}, {}, true, config_paths.COPPER_CABLE_FAST);
    }, 900_000);

    afterAll(() => {
        if (proof === undefined) delete process.env.CLOCK_PROOF_PHASES;
        else process.env.CLOCK_PROOF_PHASES = proof;
    });

    it("counts every tick, and the proofs to the loop of the phases", () => {
        expect(total(generation.count)).toBe(generation.calls);
        expect(generation.count.rows.filter(row => row.purpose === "no_purpose")).toEqual([]);
        expect(generation.count.rows.some(row => row.loop === "phase_proof" && row.purpose === "start_phase" && row.ticks > 0)).toBe(true);
    });
});

// a clock tried from the other starts, only where the config asks for it
describe("the tick ledger of a generation that checks start dependence", () => {
    let generation: Awaited<ReturnType<typeof generatedCounted>>;

    beforeAll(async () => {
        generation = await generatedCounted({}, { check_start_dependence: true }, true, config_paths.COPPER_CABLE_FAST);
    }, 600_000);

    it("counts every tick, and the runs from the other starts to their own purposes", () => {
        expect(total(generation.count)).toBe(generation.calls);
        expect(generation.count.rows.filter(row => row.purpose === "no_purpose")).toEqual([]);
        expect(generation.count.rows.some(row => row.purpose === "start_dependence" && row.ticks > 0)).toBe(true);
    });
});
