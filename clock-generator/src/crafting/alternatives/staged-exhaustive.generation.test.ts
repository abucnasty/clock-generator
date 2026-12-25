import { createRequire } from "node:module";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../../config";
import { openNativeSession } from "../../node";
import { generateClockAlternatives } from "./alternatives";
import { quiet } from "../generate-blueprint-test-helpers";
import type { MakerLogEvent } from "../run-log/maker-log";
import { runBackendCounts } from "../plan/run-backend";
import { generateStaged, type StagedResult } from "./staged";
import { isolatedPair, isolatedTrio } from "../../../tests/configs/isolated-output-swing-pair";
import { withFindEvents } from "../../../tests/crafting/find-events";
import { once } from "../../../tests/crafting/once";
import { tracePlanner } from "../../../tests/crafting/planner-trace";
import { deeperRun, expectStagedParts, layerTicksOf, POLICY, stagedWith } from "../../../tests/crafting/staged-runs";
import { generatedWithMakerLog, type JobLoopLedger } from "../../../tests/game/builds/blast-log";

const provenanceText = (it: { kind: string; slot: string; maker: string; layer: number; pass: string }) => `${it.kind}/${it.slot}/${it.maker}/${it.layer}/${it.pass}`;

const compiled = (name: string) => createRequire(__filename)(path.resolve(__dirname, "../../../dist/crafting/search", name + ".js"));
const router: typeof import("../search/routing") = compiled("routing");
const sessions: typeof import("../search/task-session") = compiled("task-session");

/**
 * The exhaustive generation in a native session of its own, watched on the way: its maker log, what the planner did, the routes and task
 * sessions it opened, and the counts of the session, read before it closes
 */
function watchedExhaustive(config: Config) {
    const events: MakerLogEvent[] = [];
    const route = vi.spyOn(router, "routeSearch");
    const session = vi.spyOn(sessions, "openTaskSession");
    const close = openNativeSession();
    try {
        const { result, observed } = withFindEvents(() => tracePlanner(() => generateStaged(config,
            { stages: "full", coverage: "exhaustive", policy: POLICY, logger: quiet, makerLog: event => { events.push(event); } })));
        return { result, events, planned: observed, answered: runBackendCounts()!.answered, sessions: session.mock.calls.length,
            routes: route.mock.calls.map(([input], i) => ({ input, run: route.mock.results[i].value as ReturnType<typeof router.routeSearch> })) };
    } finally {
        close();
        route.mockRestore();
        session.mockRestore();
    }
}

// two copies whose full hands can meet at one phase: the core gives an output swing limit, and layer 1 runs passes at 0, 6 and 12 ticks
describe("the exhaustive coverage on a build with output wait passes", () => {
    let config: Config;
    let deeper: StagedResult;
    let exhaustive: StagedResult;
    let watched: ReturnType<typeof watchedExhaustive>;

    beforeEach(once(async () => {
        config = await isolatedPair();
        deeper = stagedWith(config, "deeper-as-today");
        watched = watchedExhaustive(config);
        exhaustive = watched.result;
    }), 600_000);

    it("runs layer 1 as the deeper run, unchanged: its result and its ticks", () => {
        expect(exhaustive.legacy).toStrictEqual(deeper.legacy);
        expect(layerTicksOf(exhaustive, 1)).toBe(deeper.ledger.total);
        expect(exhaustive.coverage).toBe("exhaustive");
    });

    it("runs the pass with no wait once, first, then each wait layer 1 reached in ascending order", () => {
        expect(exhaustive.exhaustive!.waits.layer1).toEqual([0, 6, 12]);
        expect(exhaustive.exhaustive!.waits.passes).toEqual(["unrestricted", "wait:0", "wait:6", "wait:12"]);
        expect(exhaustive.exhaustive!.waits.unrun).toEqual([]);
    });

    it("starts every layer 2 pass from nothing an earlier one kept", () => {
        // the pass at 0 ticks of layer 2 runs after three others, and simulates every tick that of layer 1, the first of its run, did
        const find = exhaustive.find_ledger.by_pass.find(row => row.pass === "wait:0")?.ticks ?? 0;
        expect(layerTicksOf(exhaustive, 2, "wait:0")).toBe(layerTicksOf(exhaustive, 1, "wait:0") - find);
        expect(layerTicksOf(exhaustive, 2, "unrestricted")).toBeGreaterThan(0);
    });

    it("does no tightening in layer 2", () => {
        const rows = exhaustive.manifest.filter(row => row.layer === 2 && row.slot === "tighten-selected");
        expect(rows.length).toBe(4);
        for (const row of rows) expect(row.status).toBe("excluded");
        expect(exhaustive.pool.flatMap(entry => entry.provenance).filter(it => it.kind === "tightened" && it.layer === 2)).toEqual([]);
    });

    it("judges the wait of the clocks of the pass with no wait", () => {
        const made = exhaustive.pool.filter(entry => entry.assessed && entry.provenance.some(it => it.layer === 2 && it.pass === "unrestricted"));
        expect(made.length).toBeGreaterThan(0);
        for (const entry of made) expect(entry.judged_output_wait).not.toBeNull();
    });

    it("sums both views of the ticks, by layer and pass and by maker, to the maker log's total", () => {
        const sum = (rows: { ticks: number }[]) => rows.reduce((total, row) => total + row.ticks, 0);
        expect(exhaustive.ledger.reconciled).toBe(true);
        expect(sum(exhaustive.ledger.by_pass)).toBe(exhaustive.ledger.total);
        expect(sum(exhaustive.ledger.by_maker)).toBe(exhaustive.ledger.total);
        expect(exhaustive.ledger.by_pass.every(row => row.layer !== null)).toBe(true);
    });

    it("keeps both clocks where layer 2 makes a different clock in a slot layer 1 ran", () => {
        const keysOf = (layer: 1 | 2) => {
            const slots = new Map<string, Set<string>>();
            for (const entry of exhaustive.pool) {
                for (const it of entry.provenance) if (it.layer === layer && it.kind === "made") (slots.get(it.slot) ?? slots.set(it.slot, new Set()).get(it.slot)!).add(entry.key);
            }
            return slots;
        };
        const one = keysOf(1);
        const added = [...keysOf(2)].flatMap(([slot, keys]) => one.has(slot) ? [...keys].filter(key => !one.get(slot)!.has(key)).map(key => [slot, key] as const) : []);
        expect(added.length).toBeGreaterThan(0);
        const pool = new Set(exhaustive.pool.map(entry => entry.key));
        for (const [slot] of added) for (const key of one.get(slot)!) expect(pool.has(key)).toBe(true);
    });

    it("holds every entry of the deeper run's pool, by value and windows, with its provenance", () => {
        const union = new Map(exhaustive.pool.map(entry => [entry.key, entry]));
        for (const entry of deeper.pool) {
            const kept = union.get(entry.key);
            expect(kept, `${entry.id} in the union`).toBeDefined();
            expect(kept!.windows).toBe(entry.windows);
            const provenance = new Set(kept!.provenance.map(provenanceText));
            for (const it of entry.provenance) expect(provenance.has(provenanceText(it)), provenanceText(it)).toBe(true);
        }
    });

    it("compares the picks at the wait of layer 1's selection, and the union's ranks at least as well", () => {
        const comparison = exhaustive.exhaustive!.comparison;
        // layer 1 ended on its pass at 12 ticks, as the selected clock's insight says
        expect(comparison.stated_wait).toBe(12);
        expect(comparison.layer1_pick).toMatchObject({ layer: 1, pass: "wait:12" });
        expect(comparison.passes).toBe(true);
        expect(["better", "tie"]).toContain(comparison.verdict);
        expect(comparison.other_waits.map(it => it.wait)).toEqual([0, 6]);
        expect(comparison.per_pass.map(it => `${it.layer}:${it.pass}`)).toEqual(["1:wait:0", "1:wait:6", "1:wait:12", "2:unrestricted", "2:wait:0", "2:wait:6", "2:wait:12"]);
    });

    it("gives the same result and ledger again inside the blast's job ledger, which counts every tick of every pass", () => {
        let work: JobLoopLedger | undefined;
        const in_job = generatedWithMakerLog({}, "/nonexistent", { key: "pair", group: "test", name: "pair" },
            () => stagedWith(config, "exhaustive"), it => { work = it; });
        expect(in_job).toStrictEqual(exhaustive);
        expect(work!.stepped).toBe(exhaustive.ledger.total);
    }, 600_000);

    it("equals, deeper as today, today's fresh deeper run by value and by ticks: the output-wait reporting (output_swing_skipped, each clock's judged wait)", () => {
        const today = deeperRun(config);
        // the accepted pass reports the counts it skipped: on this build none, so the field is there and empty
        expect(today.result.output_swing_skipped).toEqual([]);
        expect(today.result.alternatives.some(clock => clock.judged_output_wait !== undefined)).toBe(true);
        expect(deeper.legacy).toStrictEqual({ ...today.result, find_note: deeper.find_note });
        expect(deeper.ledger.total - deeper.stage_ticks.find).toBe(today.ticks);
        expectStagedParts(deeper);
        // more than one pass at an output wait ran (0, 6 and 12 ticks on this build), each in a tick bucket of its own
        const waits = deeper.ledger.by_pass.filter(row => row.pass?.startsWith("wait:")).map(row => row.pass);
        expect(waits.length).toBeGreaterThan(1);
    }, 600_000);

    it("keeps output wait events in pass order and tightens full within its legacy pass", () => {
        const examined = watched.events.filter(e => e.event === "find_examined");
        expect(new Set(examined.map(e => e.pass)).size).toBeGreaterThan(1);
        expect(examined.some(e => e.qualifies)).toBe(false);
        expect(watched.events.some(e => e.event === "find_confirmed")).toBe(false);
        const legacy = withFindEvents(() => generateClockAlternatives(config, { logger: quiet, search_stage: "full" }));
        const selected = exhaustive.legacy.alternatives[exhaustive.legacy.selected_index];
        expect(selected.insights).toEqual(legacy.alternatives[legacy.selected_index].insights);
        expect(selected.judged_output_wait).toBe(legacy.alternatives[legacy.selected_index].judged_output_wait);
        // of layer 1: layer 2 lists the tightening of each of its passes as excluded
        expect(exhaustive.manifest.some(row => row.layer === 1 && row.slot === "tighten-selected" && row.pass.startsWith("wait:"))).toBe(true);
    }, 600_000);

    it("uses fresh Find and Full plans, continues waits and opens each exhaustive pass independently", () => {
        const states = watched.planned.states().filter(s => !s.request.nested);
        expect(states.length).toBeGreaterThan(0);
        watched.planned.accepted();
        watched.planned.exhaustive();
        const full = states.filter(s => !s.request.exhaustive && s.request.stage === "full")
            .sort((a, b) => a.request.pass - b.request.pass);
        expect(states[0].request.stage).toBe("find");
        expect(full.map(s => s.request.output?.wait)).toEqual([0, 6, 12]);
        expect(full.map(s => s.status)).toEqual(["advanced", "advanced", "complete"]);
        expect(new Set(full.map(s => s.request.run)).size).toBe(1);
        expect(full[0].request.run).not.toBe(states[0].request.run);
        expect(full[0].request.original).toEqual(config);
        expect(full[0].request.effective).toMatchObject({ overrides: { search_for_fewer_wake_ups: true } });
        expect(full[2].result?.order).toEqual(exhaustive.legacy.order);
        expect(full[2].result?.recommendation).toBe(exhaustive.recommendation);
        expect(exhaustive.legacy.find_note).toEqual(exhaustive.find_note);
        expect(exhaustive.ledger.reconciled).toBe(true);
        const layer = states.filter(s => s.request.exhaustive);
        expect(layer.map(s => s.request.output?.wait ?? null)).toEqual([null, 0, 6, 12]);
        for (const s of layer) {
            expect(s.status).toBe("complete");
            expect(s.receipts.every(r => r.kind === "failure" || r.ticket.slot >= 0)).toBe(true);
        }
    });

    it("settles one ordinary receipt across Find, fresh jobs and exhaustive passes", () => {
        expect(exhaustive.ledger.reconciled).toBe(true);
        expect(watched.routes).toHaveLength(1);
        expect(watched.sessions).toBe(1);
        const [{ input, run }] = watched.routes;
        expect(input).toMatchObject({
            binding: { installation: expect.any(Symbol), data: expect.any(Number), effective: config },
            controls: { stages: "full", coverage: "exhaustive" },
        });
        expect(run.owner).toBeUndefined();
        expect(run.attempts).toHaveLength(1);
        expect(run.attempts[0].receipts).toHaveLength(1);
        expect(run.work.calls).toBeGreaterThan(0);
        expect(run.work.members).toBeGreaterThanOrEqual(run.work.calls);
        expect(run.work.unknown).toBe(true);
        expect(Object.values(watched.answered).some(n => n > 0)).toBe(true);
        expect(exhaustive).not.toHaveProperty("attempts");
    });
});

// three copies: the output lines are judged and give a wait, but the core gives a swing limit to two copies only
it("runs no pass at a wait on a build with no swing limit, and lists its wait with the reason", async () => {
    const trio = await isolatedTrio();
    // at a set output swing count, one clock family instead of every count's
    const result = stagedWith({ ...trio, overrides: { ...trio.overrides, terminal_swing_count: 4 } }, "exhaustive");
    expect(result.exhaustive!.waits.passes).toEqual(["unrestricted"]);
    expect(result.exhaustive!.waits.unrun).toEqual([{ wait: 0, reason: "no_swing_limit" }]);
    expect(result.manifest.filter(row => row.layer === 2 && row.pass !== "unrestricted")).toEqual([]);
    expect(result.pool.some(entry => entry.judged_output_wait === 0)).toBe(true);
    expect(result.exhaustive!.comparison.passes).toBe(true);
}, 600_000);
