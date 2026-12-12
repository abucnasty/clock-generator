import { createHash } from "node:crypto";
import path from "node:path";
import { beforeAll, expect, it, vi } from "vitest";
import { decompressed } from "../../tests/committed-data.cjs";
import { encodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import { CIRCUIT_LATENCY_TICKS } from "../common/rule-constants";
import { loadConfigFromFile, parseConfig } from "../config/loader";
import { ConfigPaths } from "../config/config-paths";
import { OpenRange } from "../data-types";
import type { Config } from "../config/schema";
import { withoutOutsideSupply } from "../config/outside-supply";
import * as losses from "./disturbance-trial";
import { generateClockAlternatives, runTaktWitnessTask } from "./generate-blueprint";
import { entityRouteProblems, quiet } from "./generate-blueprint-test-helpers";
import { intermediateStarvation } from "./plan/takt-output-witness";
import { coverWitnessMasks, phaseOf, witnessWindows, type WitnessBus } from "./plan/witness-feed-gates";
import { cyclicUnion } from "./plan/takt-window-room";
import * as trial from "./trial";
import { runClockOnBuild, type ClockTrialOptions } from "./trial";
import { withTickLedger, withTickPurpose, type TickLedgerCount } from "./tick-ledger";
import { validWitnessWires, witnessCircuitParity } from "./witness-blueprint";

const sha = (content: Uint8Array | string) => createHash("sha256").update(content).digest("hex");
type PackedMask = { arm: string; bits: string; sha256: string };
const oracle = JSON.parse(decompressed(path.join(__dirname, "fixtures", "witness-feed-gates.json.zst"))) as {
    period: number; buses: WitnessBus[]; masks: PackedMask[]; narrowProducerMasks: PackedMask[]; wideTerminalMasks: PackedMask[];
};
const period = oracle.period;
const terminal = new Map([["inserter:7", 3968], ["inserter:11", 3776], ["inserter:21", 3776], ["inserter:24", 3968]]);
const pairs = [
    { sink: "machine:3", item: "superconductor", producers: new Set(["machine:6"]) },
    { sink: "machine:5", item: "superconductor", producers: new Set(["machine:2"]) },
    ...["machine:3", "machine:5"].map(sink => ({ sink, item: "holmium-plate", producers: new Set(["machine:4"]) })),
];
let config: Config;

beforeAll(async () => {
    config = await parseConfig(decompressed(path.join(__dirname, "fixtures", "takt-output-only.json.zst")));
});

function programFor(masks: readonly PackedMask[]) {
    const bits = new Map(masks.map(({ arm, bits }) => {
        const packed = Buffer.from(bits, "base64");
        return [arm, Uint8Array.from({ length: period }, (_, tick) => (packed[tick >>> 3] >>> (tick & 7)) & 1)];
    }));
    const program = coverWitnessMasks(period, oracle.buses, bits, []);
    if (program === null) throw new Error("Expected a bus cover for the saved masks.");
    return program;
}

it("switches all feed and output arms with the independently witnessed masks", () => {
    const check = vi.spyOn(losses, "withEveryTrialCounted");
    try {
        let ticks: TickLedgerCount | undefined;
        const generated = withTickLedger(count => { ticks = count; }, () => generateClockAlternatives(config, {
            logger: { ...quiet, debug: console.log }, modulo_blueprint: false,
        }));
        expect(ticks?.rows.filter(row => row.purpose === "no_purpose")).toEqual([]);
        const selected = generated.alternatives[generated.selected_index];
        expect(selected).toMatchObject({
            id: "takt_batches_observed_witness", verdict: "stable",
            assessment: { holds: true, disturbance_trial: { survives: true, on_copies: { survives: true } } },
        });
        const { result } = selected;
        const open = Object.values(result.always_on_reasons ?? {}).filter(reason => reason.kind === "output-witness");
        expect(open).toHaveLength(0);
        expect(result.clock_windows).toHaveProperty(oracle.masks[0].arm);
        expect(Object.keys(result.clock_windows)).toHaveLength(20);
        expect(result.schedule?.counted_ticks).toBe(oracle.period);
        expect(result.schedule?.inserter_combinators.flatMap(gate => gate.inserter_ids)).toEqual(
            oracle.masks.map(mask => Number(mask.arm.split(":")[1])));
        expect(result).not.toHaveProperty("modulo_blueprint");
        expect(result).not.toHaveProperty("subtick");
        expect(result.output_witness).toMatchObject({
            settled_bins: 40, start_shifts: Array.from({ length: 12 }, (_, i) => i * Math.floor(oracle.period / 12)),
            feed_gates: { wake_ups_per_minute: 25842 * 3600 / (2 * period), reference_wake_ups_per_minute: 50374 * 3600 / (2 * period) },
        });
        expect(result.output_witness?.terminal.map(row => [row.inserter, row.items]).sort()).toEqual([
            ["inserter:11", 3776], ["inserter:21", 3776], ["inserter:24", 3968], ["inserter:7", 3968],
        ]);
        expect(selected.assessment.wake_ups_per_minute).toBe(25842 * 3600 / (2 * period));
        expect(selected.description).toContain("verified supply inserters together");
        expect(entityRouteProblems(withoutOutsideSupply(config), result, selected.id)).toEqual([]);

        const { blueprint } = result;
        expect(blueprint.entities).toHaveLength(29);
        const conditions = blueprint.entities.reduce((n, entity) =>
            n + (entity.control_behavior?.decider_conditions?.conditions?.length ?? 0), 0);
        expect(conditions).toBe(168);
        expect(conditions).toBeLessThanOrEqual(220);
        expect(validWitnessWires(blueprint)).toBe(true);
        const arithmetic = blueprint.entities.flatMap(entity => entity.control_behavior?.arithmetic_conditions ?? []);
        expect(arithmetic.flatMap((mult, i) => i % 2 ? [] : [{ q: mult.second_constant, p: arithmetic[i + 1].second_constant }])).toEqual(oracle.buses);
        const maxWire = Math.max(...blueprint.wires.map(([from, , to]) => {
            const a = blueprint.entities[from - 1].position;
            const b = blueprint.entities[to - 1].position;
            return Math.hypot(a.x - b.x, a.y - b.y);
        }));
        expect(maxWire).toBeLessThanOrEqual(9);
        expect(witnessCircuitParity(blueprint, programFor(oracle.masks), result.schedule!)).toBe(true);
        const hashes = oracle.masks.map(({ arm, bits, sha256 }) => {
            const observed = new Uint8Array(oracle.period);
            for (const { start, end } of result.clock_windows[arm]) {
                for (let tick = start; tick <= end; tick++) observed[(tick + CIRCUIT_LATENCY_TICKS) % oracle.period] = 1;
            }
            const expected = Buffer.from(bits, "base64");
            expect(observed.reduce((diff, bit, tick) => diff + Number(bit !== ((expected[tick >>> 3] >>> (tick & 7)) & 1)), 0), arm).toBe(0);
            expect(sha(observed), arm).toBe(sha256);
            return [arm, sha256];
        });
        const outcomes = check.mock.results.flatMap(record => record.type === "return" && record.value.bin_ticks === oracle.period
            && record.value.expected_per_bin === 15488 ? [record.value] : []);
        const undisturbed = outcomes.filter(outcome => outcome.loss.kind === "none");
        const cuts = outcomes.filter(outcome => outcome.loss.kind !== "none");
        expect(undisturbed).toHaveLength(3);
        expect(cuts).toHaveLength(15);
        for (const outcome of [...undisturbed, ...cuts]) {
            expect(outcome.recovers).toBe(true);
            expect(outcome.trials).toHaveLength(outcome.loss.kind === "none" ? 1 : 16);
            expect(outcome.trials.every(trial => trial.recovers)).toBe(true);
        }
        expect(cuts.filter(outcome => outcome.trials[0]?.copies !== undefined)
            .reduce((sum, outcome) => sum + outcome.trials.length, 0)).toBe(160);
        expect(cuts.filter(outcome => outcome.trials[0]?.copies === undefined)
            .reduce((sum, outcome) => sum + outcome.trials.length, 0)).toBe(80);
        const exactRecoveries = cuts.flatMap(outcome => {
            expect(outcome.window_cycles_per_bin).toBe(1);
            expect(outcome.trials.map(trial => trial.plan_index).sort((a, b) => a - b))
                .toEqual(Array.from({ length: outcome.planned_trials }, (_, i) => i));
            return outcome.trials.map(trial => {
                expect(trial.copies_not_judged ?? []).toEqual([]);
                const copies = trial.copies ?? [trial];
                for (const copy of copies) {
                    const counted = copy.ends_in_on_the_clock ?? (copies.length === 1 ? trial.ends_in_on_the_clock : undefined);
                    if (copies.length > 1) expect(counted).toBeDefined();
                    const bins = counted ?? copy.ends_in;
                    const proof = trial.proven ? bins : bins.slice(-8);
                    expect(proof.length).toBeGreaterThanOrEqual(trial.proven ? 1 : 8);
                    expect(proof.every(items => items === outcome.expected_per_bin)).toBe(true);
                }
                return trial;
            });
        });
        expect(exactRecoveries).toHaveLength(240);
        console.log(JSON.stringify({ id: selected.id, conditions, maxWire, hashes, wakes: selected.assessment.wake_ups_per_minute,
            recoveries: { single: 80, shared: 160, skipped: 0 }, circuitDiffs: { cold: 0, settled: 0, lock: 0, restart: 0 },
            windowSha: sha(JSON.stringify(result.clock_windows)), blueprintSha: sha(encodeBlueprintFileBrowser({ blueprint })) }));
    } finally {
        check.mockRestore();
    }
});

function withNarrowProducers(windows: ReadonlyMap<string, OpenRange[]>): Map<string, OpenRange[]> {
    return new Map([...windows, ...witnessWindows(programFor(oracle.narrowProducerMasks))]);
}

it("rejects narrow producer windows in settled and drained runs and accepts the protected windows", () => {
    const build = withoutOutsideSupply(config);
    const protectedWindows = witnessWindows(programFor(oracle.masks));
    const sample = (windows: Map<string, OpenRange[]>, options: ClockTrialOptions) =>
        withTickPurpose("long_run", () => runClockOnBuild(build, windows, period, quiet, {
            machine_stock: true, stock_detail: "full", factorio_states: false, without_transitions: true, record_histories: false, ...options,
        }));
    function gridStart(run: ReturnType<typeof runClockOnBuild>) {
        const table = run.timetable!.find(row => row.inserter_id === "inserter:7")!;
        expect(table.error).toBeNull();
        return period - table.positionAt(table.last_tick + 1 - run.machine_stock!.ticks);
    }
    const ceiling = new Map<string, number>();
    const start_stock = (() => {
        const reference = sample(new Map([...protectedWindows].filter(([id]) => terminal.has(id))),
            { record_timetable: true, simulate_window_cycles: 4 });
        const refStock = reference.machine_stock!;
        const refStart = gridStart(reference);
        expect(intermediateStarvation(refStock, refStart, refStart + 2 * period, pairs, ceiling)).toBeNull();
        const producers = new Set(pairs.flatMap(pair => [...pair.producers]));
        const boundary = 2 * period - 1;
        return Object.fromEntries(refStock.machines.map(row => {
            const empty = producers.has(row.machine_id);
            const items = Object.fromEntries(Object.entries({ ...row.outputs, ...row.inputs }).map(([item, values]) =>
                [item, empty ? 0 : values[boundary]]));
            return [row.machine_id, { items, crafting_progress: empty ? 0 : Math.max(0, row.crafting_progress[boundary]),
                bonus_progress: empty ? 0 : Math.max(0, row.bonus_progress[boundary]) }];
        }));
    })();

    const proof = (run: ReturnType<typeof runClockOnBuild>, begin: number, count: number, checkStarvation = true) => {
        const stock = run.machine_stock!;
        const end = begin + count * period;
        expect(stock.ticks).toBeGreaterThanOrEqual(end);
        const badBins = Array.from({ length: count }, (_, bin) => [...terminal].some(([arm, items]) => {
            const { held } = stock.inserters.find(row => row.inserter_id === arm)!;
            const from = begin + bin * period;
            let landed = 0;
            for (let tick = from; tick < from + period; tick++) landed += Math.max(0, held[tick - 1] - held[tick]);
            return landed !== items;
        })).filter(Boolean).length;
        const starved = checkStarvation ? pairs.flatMap(pair => {
            const miss = intermediateStarvation(stock, begin, end, [pair], ceiling);
            return miss === null ? [] : [miss];
        }) : [];
        return { bins: count, badBins, starved };
    };
    const previousWindows = new Map([...withNarrowProducers(protectedWindows), ...witnessWindows(programFor(oracle.wideTerminalMasks))]);
    for (const [name, windows] of [["narrow", previousWindows], ["protected", protectedWindows]] as const) {
        const settledOutput = (() => {
            const physical = sample(windows, { stock_detail: "loop-windows", record_timetable: true, simulate_window_cycles: 42 });
            return proof(physical, gridStart(physical), 40, false).badBins;
        })();
        const settled = (() => {
            const margin = sample(windows, { record_timetable: true, simulate_window_cycles: 14 });
            return proof(margin, gridStart(margin), 12);
        })();
        const fromDrained = (() => {
            const drained = sample(windows, { warmup_window_cycles: 0, start_stock, simulate_window_cycles: 15 });
            expect(drained.clock_tick_at_start).toBe(0);
            expect(drained.timetable).toBeUndefined();
            return proof(drained, 2 * period, 12);
        })();
        if (name === "narrow") {
            expect(settledOutput).toBe(0);
            expect(settled.badBins).toBe(0);
            expect(settled.starved.map(({ sink, item, maxRun }) => [sink, item, maxRun])).toEqual([
                ["machine:3", "superconductor", 30], ["machine:5", "superconductor", 30],
            ]);
            expect(fromDrained.badBins).toBeGreaterThanOrEqual(1);
            expect(Math.max(...fromDrained.starved.map(row => row.maxRun))).toBe(50);
        } else {
            expect(settledOutput).toBe(0);
            expect(settled).toEqual({ bins: 12, badBins: 0, starved: [] });
            expect(fromDrained).toEqual({ bins: 12, badBins: 0, starved: [] });
        }
        console.log(JSON.stringify({ masks: name, settledOutput, settled, fromDrained }));
    }
});

it("widens or opens a peer group when a settled run exposes starvation from a producer feed", () => {
    const run = trial.runClockOnBuild;
    const candidates: Map<string, OpenRange[]>[] = [];
    const replay = vi.spyOn(trial, "runClockOnBuild").mockImplementation((build, windows, cycle, logger, options, clocks) => {
        // Keep the candidate windows without retaining the full recordings in the spy.
        replay.mockClear();
        if (options?.simulate_window_cycles === 14 && options.stock_detail === "full") {
            candidates.push(windows);
            if (candidates.length === 1) return run(build, withNarrowProducers(windows), cycle, logger, options, clocks);
        }
        return run(build, windows, cycle, logger, options, clocks);
    });
    try {
        const result = runTaktWitnessTask(config, { logger: quiet })?.alternatives[0]?.result;
        expect(candidates.length).toBeGreaterThan(1);
        function duty(windows: Map<string, OpenRange[]>, arm: string) {
            return windows.get(arm)?.reduce((sum, range) => sum + range.end_inclusive - range.start_inclusive + 1, 0) ?? period;
        }
        const wider = oracle.narrowProducerMasks.map(({ arm }) => arm)
            .filter(arm => duty(candidates[1], arm) > duty(candidates[0], arm));
        expect(wider).toHaveLength(2);
        expect(result?.output_witness?.feed_gates).toBeDefined();
        console.log(JSON.stringify({ physicalCandidates: candidates.length, widenedOrOpened: wider }));
    } finally {
        replay.mockRestore();
    }
});

it("preserves separate arm offsets in the seeded Lithium replay", async () => {
    const fixture = JSON.parse(decompressed(path.join(__dirname, "fixtures", "lithium-plate-80-silo-660fda31-audit.json.zst"))) as {
        window_cycle_ticks: number;
        clock_windows: Record<string, { start: number; end: number }[]>;
        start: ClockTrialOptions;
        game: { samples: number; held: Record<string, number[]>; "machine:7 lithium-plate": number[] };
    };
    const saved = await loadConfigFromFile(ConfigPaths.LITHIUM_PLATE_80_SILO_CHEST);
    const config: Config = { ...saved, overrides: { ...saved.overrides, derive_clock_windows: false } };
    const period = fixture.window_cycle_ticks;
    const arm = "inserter:15", neighbor = "inserter:16", upstream = "inserter:13";
    const replay = (shifted: (id: string) => boolean) => {
        const windows = new Map(Object.entries(fixture.clock_windows).map(([id, ranges]) => {
            const delta = shifted(id) ? -1 : 0;
            const moved = cyclicUnion(ranges.map(({ start, end }) => ({ start: start + delta, end: end + delta })), period);
            return [id, moved.map(range => OpenRange.from(range.start, range.end))];
        }));
        const run = withTickPurpose("planning", () => runClockOnBuild(config, windows, period, quiet, {
            ...fixture.start, simulate_window_cycles: 2, machine_stock: true, factorio_states: false,
        }));
        return { windows, stock: run.machine_stock! };
    };
    const baseline = replay(() => false);
    const local = replay(id => id === arm);
    const global = replay(() => true);
    const trials = [baseline, local, global];
    const stocks = trials.map(run => run.stock);
    for (const id of [arm, neighbor, upstream]) {
        const held = stocks[0].inserters.find(row => row.inserter_id === id)!.held;
        expect(held.slice(0, fixture.game.samples)).toEqual(fixture.game.held[id]);
        const reference = baseline.windows.get(id)!;
        for (const [i, trial] of trials.entries()) {
            const advance = i === 2 || (i === 1 && id === arm) ? 1 : 0;
            const windows = trial.windows.get(id)!;
            expect(Array.from({ length: period }, (_, tick) => windows.some(range => range.contains(tick))))
                .toEqual(Array.from({ length: period }, (_, tick) =>
                    reference.some(range => range.contains(phaseOf(tick + advance, period)))));
        }
    }
    const plates = stocks.map(stock => stock.machines.find(row => row.machine_id === "machine:7")!.outputs["lithium-plate"]);
    expect(plates[0].slice(0, fixture.game.samples)).toEqual(fixture.game["machine:7 lithium-plate"]);
    const sample = 2145;
    const figures = stocks.map((stock, i) => ({
        hands: [arm, neighbor, upstream].map(id => {
            const held = stock.inserters.find(row => row.inserter_id === id)!.held;
            const nextGain = held.findIndex((amount, tick) => tick >= sample && amount > held[tick - 1]);
            const nextDrop = held.findIndex((amount, tick) => tick >= sample && amount < held[tick - 1]);
            return { id, held: held[sample], nextGain, nextDrop };
        }),
        plates: plates[i].slice(sample - 1, sample + 3),
    }));
    console.log("Seeded Lithium replay", JSON.stringify({ sample, baseline: figures[0], local: figures[1], global: figures[2] }));
});
