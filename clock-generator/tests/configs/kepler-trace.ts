import { decoded, lossOutcomeOf } from "../../src/crafting/plan/core-result-stock";
import { decodeCorpus } from "../../src/crafting/plan/run-corpus";
import { expect } from "vitest";
import type { Config } from "../../src/config";
import { OpenRange } from "../../src/data-types/open-range";
import type { ClockAlternative } from "../../src/crafting/alternatives-types";
import { currentRunBackend, requestOf } from "../../src/crafting/plan/run-backend";
import { buildAsBuiltConfig, withExportedWiring } from "../../src/crafting/trial-core";
import type { Roles } from "../../src/crafting/kepler/resolve";

/** Separate cold observation, excluded from the comparison's ledger. Tick 1 is the first active update. */
export function checkColdTrace(config: Config, { result }: ClockAlternative, arms: Roles) {
    const windows = new Map(Object.entries(result.clock_windows).map(([id, ranges]) =>
        [id, ranges.map(r => OpenRange.from(r.start, r.end))] as const));
    const built = buildAsBuiltConfig(withExportedWiring(config, result), windows, 480);
    const wire = requestOf(built, { cold_start: true, fill_start: true, output_belt: true, window_cycle_ticks: 480,
        warmup_window_cycles: 0, simulate_window_cycles: 4, record_histories: true, factorio_states: false,
        machine_stock: true, stock_detail: "full", timeline_recording: { window_cycle_ticks: 480, max_ticks: 1920, max_points: 250000 } },
    { timeline_recording: true, stock: true, drops: true, transfers: true, transfer_plan: true });
    const answer = JSON.parse(currentRunBackend()!.core.run(wire.text));
    expect(answer).toMatchObject({ ok: true, loops: { warm_up: 0 }, fields: { clock_tick_at_start: 0, ticks_simulated: 1920 },
        timeline_recording: { end_tick: 1920, ticks_before_recording: 0, truncated: false } });
    expect(answer.loops.fill).toBeGreaterThan(0);
    const product = 'inserter:' + arms.product;
    const events: [string, string, number, number][] = answer.timeline_recording.events;
    const stock = answer.stock.inserters.find((arm: { inserter_id: string }) => arm.inserter_id === product);
    const cycles = new Map<string, [unknown, number, number, number][]>(answer.transfers.entities).get(product)!;
    for (let base = 0; base < 1920; base += 480) {
        const drops = (id: number) => events.filter(([e, k, j]) => e === 'inserter:' + id && k === 'drop' && j > base && j <= base + 480)
            .map(([, , j, q]) => [j - base, q]);
        expect(drops(arms.cable)).toEqual(Array.from({ length: 8 }, (_, i) => [6 + 56 * i, 6]));
        expect(drops(arms.iron)).toEqual([[9, 16]]);
        expect(drops(arms.product)).toEqual([[466, 16]]);
        for (let i = 0; i < 7; i++) {
            const index = base + 69 + i * 56;
            expect(stock.held.slice(index, index + 56)).toEqual(Array(56).fill(2 * (i + 1)));
        }
        expect(stock.status[base + 469]).toBe("IDLE");
    }
    expect(cycles.map(([, , end]) => end)).toEqual([470, 950, 1430, 1910]);
    return answer.loop_ledger;
}

/** A request for a series of a run already made: it runs nothing, so the comparison counts no dispatch for it */
export const readsHeldSeries = (request: string): boolean => JSON.parse(request).kind === "held_series";

/** Independently check actual core controls, including split ranges at wrap, and count exposed loop work. */
export function checkDispatches(clock: ClockAlternative, calls: [string][], answers: string[]) {
    const shifts = new Set<number>();
    const { schedule, clock_windows } = clock.result;
    let stepped = 0, empty = 0, first_empty = 0, losses = 0;
    for (const [i, [text]] of calls.entries()) {
        if (readsHeldSeries(text)) continue;
        const answer = JSON.parse(answers[i]);
        expect(answer.ok).toBe(true);
        for (const name of ["prepare", "fill", "backpressure_prepare", "warm_up", "span", "extra_span", "loss"]) {
            const loop = answer.loop_ledger[name];
            if (loop) stepped += loop.stepped;
        }
        if (decoded(answer.fields.disturbance_trial)) {
            const outcome = lossOutcomeOf(answer);
            expect(outcome.recovers).toBe(true);
            expect(outcome.trials).toHaveLength(outcome.planned_trials);
            for (const trial of outcome.trials) {
                expect(trial.recovers && trial.proven).toBe(true);
                if (trial.output_per_bin[0] === 0) first_empty++;
                if (trial.output_per_bin.includes(0)) empty++;
                losses++;
            }
        }
        const config = decodeCorpus(JSON.parse(text).config) as Config;
        const controls = config.inserters.map(a => a.overrides?.enable_control);
        if (controls.every(c => !c)) continue;
        const possible = new Set(Array.from({ length: 12 }, (_, j) => j * 40));
        for (const arm of config.inserters) {
            const control = arm.overrides?.enable_control;
            if (control?.mode !== "CLOCKED") throw Error("Unexpected arm control");
            expect(control).toMatchObject({ window_cycle_ticks: 480, latency_ticks: 2,
                decider_build_order: schedule.inserter_combinators.findIndex(g => g.inserter_ids[0] === arm.id) });
            const ticks = (ranges: typeof control.ranges) => ranges.flatMap(r =>
                Array.from({ length: r.end - r.start + 1 }, (_, j) => j + r.start));
            const actual = new Set(ticks(control.ranges));
            const wanted = ticks(clock_windows["inserter:" + arm.id]);
            expect(actual.size).toBe(wanted.length);
            for (const shift of possible) if (!wanted.every(t => actual.has((t + shift + 2) % 480))) possible.delete(shift);
        }
        expect(possible.size).toBe(1);
        possible.forEach(s => shifts.add(s));
    }
    expect(shifts.size).toBe(12);
    expect(losses).toBe(49);
    return { stepped, first_empty, empty, shifts: [...shifts] };
}
