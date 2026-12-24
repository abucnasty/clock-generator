import { ItemMap, itemRef as fixtureItem, sameItem } from '../data/item-ref';
import path from "node:path";
import { beforeAll, expect, it } from "vitest";
import { decompressed } from "../../tests/committed-data.cjs";
import { oracle, programFor, terminal, withNarrowMixed, withNarrowProducers } from "../../tests/crafting/witness-feed-gates-oracle";
import { loadConfigFromFile, parseConfig } from "../config/loader";
import { config_paths } from "../config/config-paths";
import { OpenRange } from "../data-types";
import type { Config } from "../config/schema";
import { withoutOutsideSupply } from "../config/outside-supply";
import { quiet } from "./generate-blueprint-test-helpers";
import { intermediateStarvation } from "./plan/takt-output-witness";
import { phaseOf, witnessWindows } from "./plan/witness-feed-gates";
import { cyclicUnion } from "./plan/takt-window-room";
import { runClockOnBuild, type ClockTrialOptions } from "./trial-core";
import { withTickPurpose } from "./tick-ledger";

// The selected witness clock of this build is checked against the saved masks on its job of the record (SUPERCAPACITOR_960_11_WITNESS in
// tests/game/builds/job-checks/variants.ts); the widening of peer groups after a shortage in plan/takt-output-witness.test.ts
const period = oracle.period;
/** Settled bins each run is judged on */
const BINS = 4;
/** Window cycles the reference has run when its stock is taken: a run this long is warm once its output holds, before its machines are full (as after the ten window cycles of a whole warm-up and two more) */
const FILLED = 8;
const terminal_machines = ["machine:1", "machine:3", "machine:5", "machine:7"];
const producers_by_sink = new Map([["machine:3", "machine:6"], ["machine:5", "machine:2"]]);
const pairs = terminal_machines.flatMap(sink => {
    const superconductor_producer = producers_by_sink.get(sink);
    return [
        { sink, item: fixtureItem("superconductor"), producers: new Set(superconductor_producer === undefined ? [] : [superconductor_producer]) },
        { sink, item: fixtureItem("holmium-plate"), producers: new Set(producers_by_sink.has(sink) ? ["machine:4"] : []) },
        { sink, item: fixtureItem("electronic-circuit"), producers: new Set<string>() },
        { sink, item: fixtureItem("battery"), producers: new Set<string>() },
    ];
});
let config: Config;

beforeAll(async () => {
    config = await parseConfig(decompressed(path.join(__dirname, "fixtures", "takt-output-only.json.zst")));
});

it("checks every terminal ingredient in settled, drained and empty starts", () => {
    const build = withoutOutsideSupply(config);
    const protected_windows = witnessWindows(programFor(oracle.masks));
    const sample = (windows: Map<string, OpenRange[]>, options: ClockTrialOptions) =>
        withTickPurpose("long_run", () => runClockOnBuild(build, windows, period, quiet, {
            machine_stock: true, stock_detail: "full", factorio_states: false, without_transitions: true, record_histories: false, ...options,
        }));
    function gridStart(run: ReturnType<typeof runClockOnBuild>) {
        const table = run.timetable!.find(row => row.inserter_id === "inserter:7")!;
        expect(table.error).toBeNull();
        return period - table.positionAt(table.last_tick + 1 - run.machine_stock!.ticks);
    }
    const { ceiling, drainedStock, emptyStock } = (() => {
        const reference = sample(new Map([...protected_windows].filter(([id]) => terminal.has(id))),
            { record_timetable: true, align_fill: true, simulate_window_cycles: BINS + FILLED });
        const ref_stock = reference.machine_stock!;
        const ref_start = gridStart(reference);
        const ref_end = ref_start + BINS * period;
        expect(ref_stock.ticks).toBeGreaterThanOrEqual(ref_end);
        const ceiling = new Map<string, ItemMap<number>>();
        const maxima = pairs.map(pair => {
            const { sink, item } = pair;
            expect(ref_stock.machines.find(row => row.machine_id === sink)?.inputs.find(entry => sameItem(entry.item, item))).toBeDefined();
            const max_run = intermediateStarvation(ref_stock, ref_start, ref_end, [pair], new Map())?.maxRun ?? 0;
            const for_sink = ceiling.get(sink) ?? new ItemMap<number>();
            for_sink.set(item, max_run);
            ceiling.set(sink, for_sink);
            return max_run;
        });
        expect(maxima).toEqual([
            0, 0, 34, 0,
            0, 0, 14, 0,
            0, 0, 14, 0,
            0, 0, 34, 0,
        ]);
        const producers = new Set(pairs.flatMap(pair => [...pair.producers]));
        const boundary = FILLED * period - 1;
        const startStock = (isEmpty: (id: string) => boolean) => Object.fromEntries(ref_stock.machines.map(row => {
            const empty = isEmpty(row.machine_id);
            const merged = new ItemMap([...row.outputs, ...row.inputs].map(({ item, series }) => [item, series]));
            const items = [...merged.entries()].map(([item, series]) => ({ item, quantity: empty ? 0 : series[boundary] }));
            return [row.machine_id, { items, crafting_progress: empty ? 0 : Math.max(0, row.crafting_progress[boundary]),
                bonus_progress: empty ? 0 : Math.max(0, row.bonus_progress[boundary]) }];
        }));
        return { ceiling, drainedStock: startStock(id => producers.has(id)), emptyStock: startStock(() => true) };
    })();

    const proof = (run: ReturnType<typeof runClockOnBuild>, begin: number, count: number, check_starvation = true) => {
        const stock = run.machine_stock!;
        const end = begin + count * period;
        expect(stock.ticks).toBeGreaterThanOrEqual(end);
        const bad_bins = Array.from({ length: count }, (_, bin) => [...terminal].some(([arm, items]) => {
            const { held } = stock.inserters.find(row => row.inserter_id === arm)!;
            const from = begin + bin * period;
            let landed = 0;
            for (let tick = from; tick < from + period; tick++) landed += Math.max(0, held[tick - 1] - held[tick]);
            return landed !== items;
        })).filter(Boolean).length;
        const starved = check_starvation ? pairs.flatMap(pair => {
            const miss = intermediateStarvation(stock, begin, end, [pair], ceiling);
            return miss === null ? [] : [miss];
        }) : [];
        return { bins: count, badBins: bad_bins, starved };
    };
    const settled = (windows: Map<string, OpenRange[]>) => {
        const margin = sample(windows, { record_timetable: true, align_fill: true, simulate_window_cycles: BINS + 2 });
        return proof(margin, gridStart(margin), BINS);
    };
    const fromStock = (windows: Map<string, OpenRange[]>, start_stock: typeof drainedStock) => {
        const run = sample(windows, { warmup_window_cycles: 0, start_stock, simulate_window_cycles: BINS + 3 });
        expect(run.clock_tick_at_start).toBe(0);
        expect(run.timetable).toBeUndefined();
        return proof(run, 2 * period, BINS);
    };

    const previous_windows = withNarrowProducers(protected_windows);
    const narrow_mixed_windows = withNarrowMixed(protected_windows);
    const producer_settled = settled(previous_windows);
    const producer_drained = fromStock(previous_windows, drainedStock);
    expect(producer_settled.badBins).toBe(0);
    const shortages = (result: ReturnType<typeof proof>, ingredient: string) => result.starved
        .filter(({ item }) => sameItem(item, fixtureItem(ingredient))).map(({ sink, maxRun, referenceMax }) => [sink, maxRun, referenceMax]);
    expect(shortages(producer_settled, "superconductor")).toEqual([["machine:3", 30, 0], ["machine:5", 30, 0]]);
    expect(shortages(producer_drained, "superconductor")).toEqual(expect.arrayContaining([
        ["machine:3", 50, 0], ["machine:5", 50, 0],
    ]));
    expect(producer_drained.badBins).toBeGreaterThanOrEqual(1);

    const mixed_drained = fromStock(narrow_mixed_windows, drainedStock);
    const mixed_empty = fromStock(narrow_mixed_windows, emptyStock);
    const mixed_shortages = [["machine:3", 32, 14], ["machine:5", 32, 14]];
    expect(shortages(mixed_drained, "electronic-circuit")).toEqual(mixed_shortages);
    expect(shortages(mixed_empty, "electronic-circuit")).toEqual(mixed_shortages);

    const settled_output = (() => {
        const physical = sample(protected_windows, { stock_detail: "loop-windows", record_timetable: true, align_fill: true, simulate_window_cycles: 2 * BINS + 2 });
        return proof(physical, gridStart(physical), 2 * BINS, false);
    })();
    expect(settled_output).toEqual({ bins: 2 * BINS, badBins: 0, starved: [] });
    const protected_settled = settled(protected_windows);
    const protected_drained = fromStock(protected_windows, drainedStock);
    const protected_empty = fromStock(protected_windows, emptyStock);
    for (const replay of [protected_settled, protected_drained, protected_empty]) {
        expect(replay).toEqual({ bins: BINS, badBins: 0, starved: [] });
    }
    console.log(JSON.stringify({ ceiling: Object.fromEntries(ceiling), producerSettled: producer_settled, producerDrained: producer_drained, mixedDrained: mixed_drained, mixedEmpty: mixed_empty,
        settledOutput: settled_output, protectedSettled: protected_settled, protectedDrained: protected_drained, protectedEmpty: protected_empty }));
});

it("preserves separate arm offsets in the seeded Lithium replay", async () => {
    const fixture = JSON.parse(decompressed(path.join(__dirname, "fixtures", "lithium-plate-80-silo-660fda31-audit.json.zst"))) as {
        window_cycle_ticks: number;
        clock_windows: Record<string, { start: number; end: number }[]>;
        start: ClockTrialOptions;
        game: { samples: number; held: Record<string, number[]>; "machine:7 lithium-plate": number[] };
    };
    const saved = await loadConfigFromFile(config_paths.LITHIUM_PLATE_80_SILO_CHEST);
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
    const plates = stocks.map(stock => stock.machines.find(row => row.machine_id === "machine:7")!.outputs.find(({ item }) => sameItem(item, fixtureItem('lithium-plate')))!.series);
    expect(plates[0].slice(0, fixture.game.samples)).toEqual(fixture.game["machine:7 lithium-plate"]);
    const sample = 2145;
    const figures = stocks.map((stock, i) => ({
        hands: [arm, neighbor, upstream].map(id => {
            const held = stock.inserters.find(row => row.inserter_id === id)!.held;
            const next_gain = held.findIndex((amount, tick) => tick >= sample && amount > held[tick - 1]);
            const next_drop = held.findIndex((amount, tick) => tick >= sample && amount < held[tick - 1]);
            return { id, held: held[sample], nextGain: next_gain, nextDrop: next_drop };
        }),
        plates: plates[i].slice(sample - 1, sample + 3),
    }));
    console.log("Seeded Lithium replay", JSON.stringify({ sample, baseline: figures[0], local: figures[1], global: figures[2] }));
});
