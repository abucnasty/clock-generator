import { describe, expect, it } from "vitest";
import { steelHub } from "../../tests/crafting/container-output.fixture";
import { runBuild } from "./plan/unclocked-run-build";
import { beginPrefetchedRuns, currentRunBackend, installRunBackend } from "./plan/run-backend";
import { feedTheLoops } from "./plan/core-result";
import { beginShadow, beginTickLoop, countRunMemoHit, emptyCutReasons, shadowOf, tickLedgerMark, tickLedgerOn, tickLedgerSince, withTickBucket, withTickLedger, withTickMaker, withTickPurpose, type TickLedgerCount, type TickLedgerPart, type TickPurpose } from "./tick-ledger";

const counted = (work: () => void): TickLedgerCount => {
    let count: TickLedgerCount | undefined;
    withTickLedger(made => { count = made; }, work);
    return count!;
};

const rowOf = (count: TickLedgerCount, purpose: TickPurpose, loop: string) => count.rows.find(row => row.purpose === purpose && row.loop === loop);

describe("what an open ledger counted after a mark", () => {
    it("reads the rows and the buckets counted after the mark, and leaves the open ledger's count whole", () => {
        let after: TickLedgerPart | undefined;
        const count = counted(() => {
            withTickPurpose("planning", () => feedTheLoops({ prepare: 5, warm_up: 60, span: 100 }));
            const mark = tickLedgerMark()!;
            withTickBucket("layer1:unrestricted", () => withTickPurpose("planning", () => feedTheLoops({ prepare: 1, warm_up: 60, span: 7 })));
            after = tickLedgerSince(mark);
        });
        expect(after!.rows).toEqual([
            { maker: null, purpose: "planning", stage: "prepare", loop: "prepare_step", runs: 1, ticks: 1 },
            { maker: null, purpose: "planning", stage: "warm_up", loop: "warmup_step", runs: 1, ticks: 60 },
            { maker: null, purpose: "planning", stage: "judged", loop: "simulate_step", runs: 1, ticks: 7 },
        ]);
        expect(after!.buckets).toEqual([{ bucket: "layer1:unrestricted", maker: null, runs: 3, ticks: 68 }]);
        expect(count.buckets).toEqual([
            { bucket: null, maker: null, runs: 3, ticks: 165 },
            { bucket: "layer1:unrestricted", maker: null, runs: 3, ticks: 68 },
        ]);
        expect(count.rows.map(row => [row.loop, row.runs, row.ticks])).toEqual([["prepare_step", 2, 6], ["warmup_step", 2, 120], ["simulate_step", 2, 107]]);
    });

    it("has no mark where no ledger is open", () => {
        expect(tickLedgerMark()).toBeUndefined();
    });
});

describe("the tick ledger of a build run by hand", () => {
    // a warm-up asked for 10 window cycles that stops at the second boundary, and a recorded run asked for 500 ticks that its
    // stop ends after 123: the ticks asked and the ticks run differ, and the ledger holds the ticks run
    const WINDOW_CYCLE = 60;
    const STOPPED_AFTER = 123;

    it("counts the executed loop lengths from the native run in their stages", () => {
        const prepared = 1;
        const count = counted(() => withTickPurpose("planning", () =>
            feedTheLoops({prepare: prepared, warm_up: WINDOW_CYCLE, span: STOPPED_AFTER})));
        expect(count.rows).toEqual([
            { maker: null, purpose: "planning", stage: "prepare", loop: "prepare_step", runs: 1, ticks: prepared },
            { maker: null, purpose: "planning", stage: "warm_up", loop: "warmup_step", runs: 1, ticks: WINDOW_CYCLE },
            { maker: null, purpose: "planning", stage: "judged", loop: "simulate_step", runs: 1, ticks: STOPPED_AFTER },
        ]);
    });

    it("counts executed and left-out work for an unused prefetched loss answer", () => {
        const original = currentRunBackend();
        const text = JSON.stringify({ ok: true, loops: { prepare: 12, loss: 200 },
            loop_ledger: { prepare: { stepped: 0, left_out: 0, credited: 12 }, loss: { stepped: 20, left_out: 180, proved: true },
                cut_reasons: { not_keyed: 0, no_repeat: 1, inexact_repeat: 0, refused_quiet: 0, jumped: 2 } } });
        installRunBackend({ core: { run: () => { throw new Error("expected a batch"); },
            batch: () => ({ answers: [text], memberMs: [0] }) } });
        try {
            const count = counted(() => withTickPurpose("trial_one_copy", () => {
                const request = beginPrefetchedRuns(() => [[steelHub(), {window_cycle_ticks: 60}]]);
                expect(request).toBeDefined();
                request!.end();
            }));
            expect(rowOf(count, "trial_one_copy", "loss_trials")).toMatchObject({ticks: 20, left_out: 180});
            expect(rowOf(count, "trial_one_copy", "prepare_step")?.ticks ?? 0).toBe(0);
            expect(count).toMatchObject({cut_reasons: {jumped: 2, no_repeat: 1}});
        } finally {
            installRunBackend(original);
        }
    });

    it("counts the ticks of a loop that ended with an error, when the ledger closes", () => {
        let elapsed = 0;
        let count: TickLedgerCount | undefined;
        expect(() => withTickLedger(made => { count = made; }, () => withTickPurpose("long_run", () => {
            beginTickLoop("warmup_step", () => elapsed);
            elapsed = 30;
            throw new Error("stopped");
        }))).toThrow("stopped");
        expect(count!.rows).toEqual([{ maker: null, purpose: "long_run", stage: "warm_up", loop: "warmup_step", runs: 1, ticks: 30 }]);
    });
});

describe("the purpose of a run", () => {
    const purposeOfALoop = (work: () => void): TickPurpose => {
        const count = counted(() => { work(); });
        return count.rows[0].purpose;
    };
    const loop = () => beginTickLoop("simulate_step", () => 1)?.close();

    it("is none where no scope gives one", () => {
        expect(purposeOfALoop(loop)).toBe("no_purpose");
    });

    it("is the innermost scope's", () => {
        expect(purposeOfALoop(() => withTickPurpose("planning", () => withTickPurpose("first_span", loop)))).toBe("first_span");
    });

    it("is the claiming scope's, whatever is inside it", () => {
        expect(purposeOfALoop(() => withTickPurpose("quick_trial", () => withTickPurpose("first_span", loop), { claim: true }))).toBe("quick_trial");
        expect(purposeOfALoop(() => withTickPurpose("planning", () => withTickPurpose("trial_copies", () => withTickPurpose("long_run", loop), { claim: true })))).toBe("trial_copies");
    });

    it("goes back to what it was after a scope, also one that threw", () => {
        const count = counted(() => {
            withTickPurpose("planning", () => {
                try { withTickPurpose("taker_order", () => { throw new Error("no"); }, { claim: true }); } catch { /* the scope is left */ }
                loop();
            });
            withTickPurpose("first_span", loop);
        });
        expect(count.rows.map(row => [row.purpose, row.runs])).toEqual([["planning", 1], ["first_span", 1]]);
    });

    it("counts a run the memo handed out again to the purpose that asked, with no tick", () => {
        const count = counted(() => withTickPurpose("long_run", countRunMemoHit));
        expect(count).toEqual({ cut_reasons: emptyCutReasons(), rows: [], memo_hits: [{ maker: null, purpose: "long_run", hits: 1 }], shadows: [] });
    });
});

describe("the maker of a run", () => {
    const loop = (ticks: number) => () => beginTickLoop("simulate_step", () => ticks)?.close();
    const makersOf = (count: TickLedgerCount) => count.rows.map(row => [row.maker, row.ticks]);

    it("is none outside every maker", () => {
        expect(makersOf(counted(() => withTickPurpose("planning", loop(5))))).toEqual([[null, 5]]);
    });

    it("is the innermost maker's, and the rows of one maker add up", () => {
        const count = counted(() => withTickPurpose("long_run", () => {
            withTickMaker("derived", loop(3));
            withTickMaker("derived", loop(4));
            withTickMaker("full-hand", () => withTickMaker("per-branch", loop(9)));
            loop(1)();
        }));
        expect(count.rows).toEqual([
            { maker: null, purpose: "long_run", stage: "judged", loop: "simulate_step", runs: 1, ticks: 1 },
            { maker: "derived", purpose: "long_run", stage: "judged", loop: "simulate_step", runs: 2, ticks: 7 },
            { maker: "per-branch", purpose: "long_run", stage: "judged", loop: "simulate_step", runs: 1, ticks: 9 },
        ]);
    });

    it("goes back to what it was after a maker, also one that threw", () => {
        const count = counted(() => {
            try { withTickMaker("derived", () => { throw new Error("no"); }); } catch { /* the maker is left */ }
            loop(2)();
        });
        expect(makersOf(count)).toEqual([[null, 2]]);
    });

    it("counts a memo hit to the maker that asked", () => {
        const count = counted(() => withTickPurpose("long_run", () => { withTickMaker("derived", countRunMemoHit); countRunMemoHit(); }));
        expect(count.memo_hits).toEqual([{ maker: null, purpose: "long_run", hits: 1 }, { maker: "derived", purpose: "long_run", hits: 1 }]);
    });

    it("is not set where no ledger is open", () => {
        expect(withTickMaker("derived", () => tickLedgerOn())).toBe(false);
    });
});

describe("a generation with no ledger asked for", () => {
    it("builds no row, gives no count and counts no run", () => {
        let asked = 0;
        const result = withTickLedger(() => { asked++; }, () => 1);
        expect(result).toBe(1);
        expect(asked).toBe(1);
        asked = 0;
        const none = withTickLedger(undefined, () => {
            expect(tickLedgerOn()).toBe(false);
            expect(beginTickLoop("warmup_step", () => 5)).toBeUndefined();
            withTickPurpose("planning", () => expect(beginTickLoop("warmup_step", () => 5)).toBeUndefined());
            countRunMemoHit();
            return "worked";
        });
        expect(none).toBe("worked");
        expect(asked).toBe(0);
    });

    it("runs the steps as before: the ticks run are the same with and without a ledger", () => {
        const run = (ledger: boolean) => {
            const work = () => {
                const run = runBuild(steelHub(), {window_cycle_ticks: 200, simulate_window_cycles: 1, factorio_states: false});
                return [run.clock_tick_at_start, run.ticks_simulated];
            };
            return ledger ? withTickLedger(() => { }, work) : work();
        };
        expect(run(true)).toEqual(run(false));
    });

    it("is not nested: a ledger inside another counts to the first", () => {
        let inner = 0;
        const count = counted(() => withTickLedger(() => { inner++; }, () => withTickPurpose("planning", () => beginTickLoop("prepare_step", () => 7)?.close())));
        expect(inner).toBe(0);
        expect(rowOf(count, "planning", "prepare_step")).toEqual({ maker: null, purpose: "planning", stage: "prepare", loop: "prepare_step", runs: 1, ticks: 7 });
    });
});

describe("the shadow: the first warm-up window cycle whose output equals the judged cycle's", () => {
    const WINDOW_CYCLE = 10;
    const WARM_UP_CYCLES = 8;

    /**
     * A warm-up of 8 window cycles and a recorded run of 1 on a build whose output is scripted: `per_cycle(c)` is the items the
     * one output gives in window cycle c (from 1; the judged cycle is the 9th). The reader gives the running total at the tick.
     */
    const shadowsOf = (perCycle: (cycle: number) => number, options: { stops_at_repeat?: boolean; recorded_ticks?: number; asked_cycles?: number } = {}) => {
        let elapsed = 0;
        const total = () => {
            let items = 0;
            for (let cycle = 1; cycle <= Math.floor(elapsed / WINDOW_CYCLE); cycle++) items += perCycle(cycle);
            return [items];
        };
        const asked = options.asked_cycles ?? WARM_UP_CYCLES;
        const count = counted(() => withTickPurpose("long_run", () => {
            const shadow = beginShadow(WINDOW_CYCLE, asked, 1, total)!;
            for (let cycle = 0; cycle < asked; cycle++) {
                elapsed += WINDOW_CYCLE;
                shadow.warm_up?.cycleEnded();
                if (options.stops_at_repeat) break;
            }
            const start = elapsed;
            const recorder = shadow.judged(() => elapsed - start)!;
            const ticks = options.recorded_ticks ?? WINDOW_CYCLE;
            for (let tick = 0; tick < ticks; tick++) {
                elapsed++;
                recorder.record();
            }
            shadow.finish();
        }));
        return count.shadows;
    };
    const row = (fields: object) => ({ maker: null, purpose: "long_run", outcome: "found", cycle: null, stays: false, ran: WARM_UP_CYCLES, asked: WARM_UP_CYCLES, runs: 1, ...fields });

    it("gives the cycle k where the output settles, counted from 1", () => {
        // 2 and 4 items in the first two window cycles, then 5 in each, the judged one too: it settles at 3
        expect(shadowsOf(cycle => cycle === 1 ? 2 : cycle === 2 ? 4 : 5)).toEqual([row({ cycle: 3, stays: true })]);
        expect(shadowsOf(cycle => cycle === 1 ? 5 : 6)).toEqual([row({ cycle: 2, stays: true })]);
        expect(shadowsOf(() => 5)).toEqual([row({ cycle: 1, stays: true })]);
    });

    it("gives none for a build that never settles in its warm-up", () => {
        // the output grows by one every window cycle: the judged cycle's is more than any the warm-up gave
        expect(shadowsOf(cycle => cycle)).toEqual([row({ outcome: "none" })]);
    });

    it("tells whether the later window cycles gave that output too", () => {
        // 5 and 4 in turn: the judged cycle (the 9th) gives 5, and the first cycle to give 5 is not followed by cycles that all do
        expect(shadowsOf(cycle => cycle % 2 === 1 ? 5 : 4)).toEqual([row({ cycle: 1, stays: false })]);
    });

    it("compares every output exactly, and reads the warm-up where it stopped at its repeat", () => {
        let elapsed = 0;
        const outputs = () => [Math.floor(elapsed / WINDOW_CYCLE) * 3, Math.floor(elapsed / WINDOW_CYCLE) < 2 ? 1 : 4];
        expect(shadowOf([[3, 1], [3, 4], [3, 4]], [3, 4])).toEqual({ cycle: 2, stays: true });
        expect(shadowOf([[3, 1], [3, 4]], [3, 5])).toEqual({ cycle: null, stays: false });
        expect(shadowOf([[3]], [3, 4])).toEqual({ cycle: null, stays: false });
        const count = counted(() => {
            const shadow = beginShadow(WINDOW_CYCLE, 8, 2, outputs)!;
            elapsed += WINDOW_CYCLE;
            shadow.warm_up!.cycleEnded();
            shadow.finish();
        });
        expect(count.shadows).toEqual([{ maker: null, purpose: "no_purpose", outcome: "not_judged", cycle: null, stays: false, ran: 1, asked: 8, runs: 1 }]);
    });

    it("reads nothing and changes nothing: a warm-up watched stops where it stopped, with the same ticks", () => {
        const run = (watched: boolean) => {
            const work = () => {
                const run = runBuild(steelHub(), {window_cycle_ticks: WINDOW_CYCLE, warmup_window_cycles: 8, factorio_states: false});
                return [run.clock_tick_at_start, run.stability_check, run.ticks_simulated];
            };
            return watched ? withTickLedger(() => { }, work) : work();
        };
        expect(run(true)).toEqual(run(false));
    });

    it("counts a warm-up asked for no window cycle, a run with no judged cycle, a window cycle of fractional ticks and a build with no output", () => {
        expect(shadowsOf(() => 5, { asked_cycles: 0 })).toEqual([row({ outcome: "no_warm_up", ran: 0, asked: 0 })]);
        // a recorded run shorter than one window cycle has no judged cycle
        expect(shadowsOf(() => 5, { recorded_ticks: WINDOW_CYCLE - 1 })).toEqual([row({ outcome: "not_judged" })]);
        const fixed = counted(() => withTickPurpose("planning", () => {
            beginShadow(10.5, 10, 1, () => [0])!.finish();
            beginShadow(10, 10, 0, () => [])!.finish();
        }));
        expect(fixed.shadows.map(it => [it.outcome, it.purpose, it.asked, it.ran])).toEqual([["not_whole", "planning", 10, 0], ["no_output", "planning", 10, 0]]);
    });

    it("counts by maker, purpose and cycle, not a line a run, and a run an error ended before its judged cycle as none", () => {
        const count = counted(() => {
            for (const maker of ["derived", "derived", "per-branch"]) {
                withTickMaker(maker, () => withTickPurpose("first_span", () => {
                    const shadow = beginShadow(WINDOW_CYCLE, 8, 1, () => [0])!;
                    shadow.warm_up!.cycleEnded();
                    if (maker === "per-branch") return;
                    shadow.finish();
                }));
            }
        });
        expect(count.shadows.map(it => [it.maker, it.purpose, it.outcome, it.ran, it.runs])).toEqual([
            ["derived", "first_span", "not_judged", 1, 2],
            ["per-branch", "first_span", "not_judged", 1, 1],
        ]);
    });

    it("builds nothing where no ledger is open", () => {
        expect(beginShadow(WINDOW_CYCLE, 8, 1, () => { throw new Error("read"); })).toBeUndefined();
    });
});
