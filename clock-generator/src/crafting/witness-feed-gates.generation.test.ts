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
import { generateClockAlternatives } from "./generate-blueprint";
import { entityRouteProblems, quiet } from "./generate-blueprint-test-helpers";
import { phaseOf, type WitnessBus } from "./plan/witness-feed-gates";
import { cyclicUnion } from "./plan/takt-window-room";
import { runClockOnBuild, type ClockTrialOptions } from "./trial";
import { withTickLedger, withTickPurpose, type TickLedgerCount } from "./tick-ledger";
import { validWitnessWires } from "./witness-blueprint";

const sha = (content: Uint8Array | string) => createHash("sha256").update(content).digest("hex");
let config: Config;

beforeAll(async () => {
    config = await parseConfig(decompressed(path.join(__dirname, "fixtures", "takt-output-only.json.zst")));
});

it("switches all feed and output arms with the independently witnessed masks", () => {
    const oracle = JSON.parse(decompressed(path.join(__dirname, "fixtures", "witness-feed-gates.json.zst"))) as {
        period: number; buses: WitnessBus[]; masks: { arm: string; bits: string; sha256: string }[];
    };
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
            feed_gates: { wake_ups_per_minute: 23100 * 3600 / (2 * oracle.period), reference_wake_ups_per_minute: 50374 * 3600 / (2 * oracle.period) },
        });
        expect(result.output_witness?.terminal.map(row => [row.inserter, row.items]).sort()).toEqual([
            ["inserter:11", 3776], ["inserter:21", 3776], ["inserter:24", 3968], ["inserter:7", 3968],
        ]);
        expect(selected.assessment.wake_ups_per_minute).toBeCloseTo(3904.9586776859505, 8);
        expect(selected.description).toContain("verified supply inserters together");
        expect(entityRouteProblems(withoutOutsideSupply(config), result, selected.id)).toEqual([]);

        const { blueprint } = result;
        expect(blueprint.entities).toHaveLength(29);
        const conditions = blueprint.entities.reduce((n, entity) =>
            n + (entity.control_behavior?.decider_conditions?.conditions?.length ?? 0), 0);
        expect(conditions).toBe(180);
        expect(validWitnessWires(blueprint)).toBe(true);
        const arithmetic = blueprint.entities.flatMap(entity => entity.control_behavior?.arithmetic_conditions ?? []);
        expect(arithmetic.flatMap((mult, i) => i % 2 ? [] : [{ q: mult.second_constant, p: arithmetic[i + 1].second_constant }])).toEqual(oracle.buses);
        const maxWire = Math.max(...blueprint.wires.map(([from, , to]) => {
            const a = blueprint.entities[from - 1].position;
            const b = blueprint.entities[to - 1].position;
            return Math.hypot(a.x - b.x, a.y - b.y);
        }));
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
            windowSha: sha(JSON.stringify(result.clock_windows)), blueprintSha: sha(encodeBlueprintFileBrowser({ blueprint })) }));
    } finally {
        check.mockRestore();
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
