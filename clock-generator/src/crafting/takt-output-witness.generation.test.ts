import { itemRef, type ItemRef } from "../data/item-ref";
import { createHash } from "node:crypto";
import path from "node:path";
import { beforeAll, expect, it, vi } from "vitest";
import { decompressed } from "../../tests/committed-data.cjs";
import { oracle, programFor } from "../../tests/crafting/witness-feed-gates-oracle";
import { encodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import { CIRCUIT_LATENCY_TICKS } from "../common/rule-constants";
import { parseConfig } from "../config/loader";
import type { Config } from "../config/schema";
import { generateClockAlternatives } from "./alternatives";
import { windowDeciderCount } from "./alternatives-types";
import * as losses from "./disturbance-trial";
import { withNetwork } from "./inserter-counters";
import { withTickLedger, type TickLedgerCount } from "./tick-ledger";
import { MAKER_REASON_CODES, withMakerLog, type MakerLogEvent } from "./maker-log";
import * as witness from "./plan/takt-output-witness";
import { runTaktWitnessTask } from "./alternatives-tasks";
import { entityRouteProblems, quiet } from "./generate-blueprint-test-helpers";
import { withoutOutsideSupply } from "../config/outside-supply";
import { checkTaktRecordedAllowance, checkTaktWitnessLedger } from "./plan/takt-output-hands";
import { withRunMemo } from "./plan/run-memo";
import { fractionalSwingsOf } from "./plan/unclocked-run-types";
import { unclockedRun } from "./plan/unclocked-run-build";
import { markMachineOutputShares, markPlannedWithFractionalSwings } from "./sequence/cycle/output-cycle";
import { validWitnessWires, witnessCircuitParity } from "./witness-blueprint";
import * as trialCore from "./trial-core";

const item = itemRef("supercapacitor");
const output_ids = ["inserter:7", "inserter:11", "inserter:21", "inserter:24"];
const hands = [248, 236, 236, 248];
let config: Config;
let generated: ReturnType<typeof generateClockAlternatives>;
let ticks: TickLedgerCount | undefined;
let outcomes: ReturnType<typeof losses.withEveryTrialCounted>[];

beforeAll(async () => {
    const fixture = await parseConfig(decompressed(path.join(__dirname, "fixtures", "takt-output-only.json.zst")));
    config = { ...fixture, setpoint: { ...fixture.setpoint, items_per_second: 87.27272727272727 } };
    const check = vi.spyOn(losses, "withEveryTrialCounted");
    try {
        generated = withTickLedger(count => { ticks = count; },
            () => generateClockAlternatives(config, { logger: quiet }));
        outcomes = check.mock.results.flatMap(record => record.type === "return" && record.value.bin_ticks === 10648
            && record.value.expected_per_bin === 15488 ? [record.value] : []);
    } finally {
        check.mockRestore();
    }
});

it("qualifies the timed outputs over 12 bins, 12 starts and the full recovery matrix", () => {
    expect(ticks?.rows.filter(row => row.purpose === "no_purpose")).toEqual([]);
    const selected = generated.alternatives[generated.selected_index];
    expect(selected, JSON.stringify(generated.not_made)).toMatchObject({
        id: "takt_batches_observed_witness", maker: "takt-witness", verdict: "stable",
        assessment: { holds: true, disturbance_trial: { survives: true, on_copies: { survives: true } } },
    });
    expect(generated.alternatives.filter(clock => clock.maker !== "takt-witness")).toHaveLength(3);
    const { result } = selected;
    expect(result.simulation_duration.ticks).toBe(10648);
    expect(result.stability_check).toMatchObject({ actual_output_items: 15488, expected_output_items: 15488,
        as_built: { holds: true, start_phases_checked: 12 } });
    expect(Object.keys(result.clock_windows).sort()).toEqual(Array.from({ length: 20 }, (_, i) => `inserter:${i + 6}`).sort());
    expect(result.output_witness).toMatchObject({ settled_bins: 12,
        start_shifts: Array.from({ length: 12 }, (_, i) => i * 887),
        terminal: expect.arrayContaining(output_ids.map((inserter, index) => ({
            inserter, item, hands: hands[index], items: 16 * hands[index],
        }))) });
    const feeds = Object.entries(result.always_on_reasons ?? {}).filter(([, reason]) => reason.kind === "output-witness");
    expect(feeds).toEqual([]);
    expect(entityRouteProblems(withoutOutsideSupply(config), result, selected.id)).toEqual([]);

    const undisturbed = outcomes.filter(outcome => outcome.loss.kind === "none");
    const cuts = outcomes.filter(outcome => outcome.loss.kind !== "none");
    expect(undisturbed).toHaveLength(3);
    expect(cuts).toHaveLength(15);
    for (const outcome of [...undisturbed, ...cuts]) {
        expect(outcome.recovers).toBe(true);
        expect(outcome.trials).toHaveLength(outcome.loss.kind === "none" ? 1 : 16);
        expect(outcome.trials.every(trial => trial.recovers)).toBe(true);
    }
    const on_shared_lanes = cuts.filter(outcome => outcome.trials[0]?.copies !== undefined);
    expect(on_shared_lanes.reduce((sum, outcome) => sum + outcome.trials.length, 0)).toBe(160);
    expect(cuts.reduce((sum, outcome) => sum + outcome.trials.length, 0)).toBe(240);
    const window_sha = createHash("sha256").update(JSON.stringify(result.clock_windows)).digest("hex");
    console.log(`${selected.id}: 12 settled bins; 12 starts; 240 recovered losses; 3 undisturbed checks; windows SHA-256 ${window_sha}`);
});

// Moved from witness-feed-gates.generation.test.ts, which generated the same config with `modulo_blueprint: false` (the shared generation
// keeps the default, so that it no longer checks that the result has no modulo blueprint): the selected clock against the masks, buses and
// recoveries witnessed apart from the generator (fixtures/witness-feed-gates.json.zst)
it("switches all feed and output arms with the independently witnessed masks", () => {
    expect(oracle.period).toBe(10648);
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
    expect(result).not.toHaveProperty("subtick");
    const wakes = 28066 * 3600 / (2 * oracle.period);
    expect(result.output_witness).toMatchObject({
        settled_bins: 12, start_shifts: Array.from({ length: 12 }, (_, i) => i * Math.floor(oracle.period / 12)),
        feed_gates: { wake_ups_per_minute: wakes, reference_wake_ups_per_minute: 50374 * 3600 / (2 * oracle.period) },
    });
    expect(result.output_witness?.terminal.map(row => [row.inserter, row.items]).sort()).toEqual([
        ["inserter:11", 3776], ["inserter:21", 3776], ["inserter:24", 3968], ["inserter:7", 3968],
    ]);
    expect(selected.assessment.wake_ups_per_minute).toBe(wakes);
    expect(selected.description).toContain("verified supply inserters together");

    const { blueprint } = result;
    expect(blueprint.entities).toHaveLength(29);
    const conditions = blueprint.entities.reduce((n, entity) =>
        n + (entity.control_behavior?.decider_conditions?.conditions?.length ?? 0), 0);
    expect(conditions).toBe(168);
    expect(conditions).toBeLessThanOrEqual(220);
    expect(validWitnessWires(blueprint)).toBe(true);
    const arithmetic = blueprint.entities.flatMap(entity => entity.control_behavior?.arithmetic_conditions ?? []);
    expect(arithmetic.flatMap((mult, i) => i % 2 ? [] : [{ q: mult.second_constant, p: arithmetic[i + 1].second_constant }])).toEqual(oracle.buses);
    const max_wire = Math.max(...blueprint.wires.map(([from, , to]) => {
        const a = blueprint.entities[from - 1].position;
        const b = blueprint.entities[to - 1].position;
        return Math.hypot(a.x - b.x, a.y - b.y);
    }));
    expect(max_wire).toBeLessThanOrEqual(9);
    expect(witnessCircuitParity(blueprint, programFor(oracle.masks), result.schedule!)).toBe(true);
    const sha = (content: Uint8Array | string) => createHash("sha256").update(content).digest("hex");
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
    const cuts = outcomes.filter(outcome => outcome.loss.kind !== "none");
    expect(cuts.filter(outcome => outcome.trials[0]?.copies === undefined)
        .reduce((sum, outcome) => sum + outcome.trials.length, 0)).toBe(80);
    const exact_recoveries = cuts.flatMap(outcome => {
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
    expect(exact_recoveries).toHaveLength(240);
    console.log(JSON.stringify({ id: selected.id, combinators: blueprint.entities.length, conditions, maxWire: max_wire, hashes, wakes,
        recoveries: { single: 80, shared: 160, skipped: 0 }, circuitDiffs: { cold: 0, settled: 0, lock: 0, restart: 0 },
        windowSha: sha(JSON.stringify(result.clock_windows)), blueprintSha: sha(encodeBlueprintFileBrowser({ blueprint })) }));
});

it("compiles the same timed-output witness for the exact 960/11 setpoint", () => {
    const exact_config = { ...config, setpoint: { ...config.setpoint, items_per_second: { numerator: 960, denominator: 11 } } };
    const exact_witness = withRunMemo(() =>
        witness.outputWitnessClock(unclockedRun(withoutOutsideSupply(exact_config), { logger: quiet }), { logger: quiet }));
    const compiled = exact_witness.compiled;
    const numeric = generated.alternatives[generated.selected_index];

    if (!compiled) throw new Error("The exact witness did not compile");
    expect(compiled.simulation_duration.ticks).toBe(10648);
    expect(compiled.simulation_duration.ticks).toBe(numeric.result.simulation_duration.ticks);
    expect(compiled.stability_check).toMatchObject({ actual_output_items: 15488, expected_output_items: 15488 });
    const { as_built } = compiled.stability_check;
    // Listing fills in the exported decider network on the simulation's counters.
    expect({
        ...compiled.stability_check,
        ...(as_built?.counters && { as_built: {
            ...as_built, counters: withNetwork(as_built.counters, compiled.blueprint, windowDeciderCount(compiled.blueprint)),
        } }),
    }).toEqual(numeric.result.stability_check);
    expect(compiled.clock_windows).toEqual(numeric.result.clock_windows);
    expect(compiled.output_witness).toEqual(numeric.result.output_witness);
    expect(compiled.output_witness?.feed_gates?.wake_ups_per_minute).toBeCloseTo(4744.440270473328, 9);

    // The export prints the exact setpoint on the blueprint and the main clock's description.
    const blueprint = numeric.result.blueprint;
    const clock_description = `Clock for [item=${item.name}] 87.273/s.`;
    expect(blueprint.description).toContain("Setpoint: 87.273 ");
    expect(blueprint.entities.filter(entity => entity.player_description?.startsWith(clock_description))).toHaveLength(1);
    expect(compiled.blueprint).toEqual({
        ...blueprint,
        description: blueprint.description!.replace("Setpoint: 87.273 ", "Setpoint: 960/11 "),
        entities: blueprint.entities.map(entity => entity.player_description?.startsWith(clock_description) ? {
            ...entity, player_description: entity.player_description.replace(clock_description, `Clock for [item=${item.name}] 960/11/s.`),
        } : entity),
    });
});

it("keeps both swing options when no exact window cycle is passed", () => {
    const plan = { ...generated.alternatives[generated.selected_index].result.output_cycle_plan };
    markPlannedWithFractionalSwings(plan);
    markMachineOutputShares(plan, true);
    expect(fractionalSwingsOf(plan)).toEqual({ fractional_swings: true, equal_output_shares: true });
});

it("refuses an unverified item picked up on an open supply route at a shifted start", () => {
    const run = trialCore.runClockOnBuild;
    const replay = vi.spyOn(trialCore, "runClockOnBuild").mockImplementation((...args) => {
        const result = run(...args);
        if (args[4]?.main_clock_shift === 887 && args[4].simulate_window_cycles === 3) {
            const feed = result.machine_stock!.inserters.find(arm => arm.inserter_id === "inserter:6")!;
            const pickup = feed.held.findIndex(amount => amount > 0);
            expect(pickup).toBeGreaterThanOrEqual(0);
            feed.held_item[pickup] = { name: "iron-plate", quality: "normal" };
        }
        return result;
    });
    const events: MakerLogEvent[] = [];
    try {
        expect(withMakerLog(event => events.push(event), () => runTaktWitnessTask(config, { logger: quiet }))).toBeNull();
        expect(events).toContainEqual(expect.objectContaining({ event: "not_made", id: "takt-witness",
            reason: expect.objectContaining({ code: "takt_witness_unproved", inserter: "inserter:6", shift: 887 }) }));
        expect(MAKER_REASON_CODES.takt_witness_unproved).toContain("shift");
    } finally {
        replay.mockRestore();
    }
});

it("attributes a hand filled across two bins to its original opening and requires its continuation", () => {
    const cycle = [16, 8, 0, 0, 0, 0, 8, 8];
    const held = [...cycle, ...cycle, ...cycle];
    const held_item: (ItemRef | null)[] = held.map(amount => amount > 0 ? item : null);
    const hand = { inserter_id: output_ids[0], held, held_item, status: [], factorio_state: [] };
    const stock = { ticks: held.length, machines: [], inserters: [hand] };
    const span = { stage: "replay" as const, period: cycle.length, first_cycle: 1, cycles: 1,
        ledger: [{ inserter: hand.inserter_id, item, hands: 1, items: 16 }],
        openings: new Map([[hand.inserter_id, [6]]]), recording: { machine_stock: stock } };
    expect(() => checkTaktWitnessLedger(span)).not.toThrow();
    const wrong_item = [...held_item];
    wrong_item[16] = itemRef("iron-plate");
    expect(() => checkTaktWitnessLedger({ ...span, recording: { machine_stock: { ...stock,
        inserters: [{ ...hand, held_item: wrong_item }] } } })).toThrow("unexpected hand at tick 17");
    const partial = { ...hand, held: held.slice(0, 16), held_item: held_item.slice(0, 16) };
    expect(() => checkTaktWitnessLedger({ ...span, recording: { machine_stock: { ...stock, ticks: 16,
        inserters: [partial] } } })).toThrow("no complete recording");
});

function ledgerControl(declared: number[]) {
    const period = 1024;
    const roster = output_ids.map(inserter => ({ inserter, item }));
    const planner_ledger = Object.fromEntries(output_ids.map((id, index) =>
        [id, { hands: declared[index], items: 16 * declared[index] }]));
    return {
        stage: "replay" as const,
        period,
        first_cycle: 1,
        cycles: 1,
        roster,
        planner_ledger,
        target: [{ item, count: 15488 }],
        actual_output: 15488,
        recording: { machine_stock: {
            ticks: 3 * period,
            machines: [],
            inserters: roster.map(({ inserter }, arm) => {
                const held = Array.from({ length: 3 * period }, (_, index) =>
                    index % period < hands[arm] * 4 && index % 4 === 1 ? 16 : 0);
                return { inserter_id: inserter, held, held_item: held.map(amount => amount ? item : null),
                    status: [], factorio_state: [] };
            }),
        } },
    };
}

it.each([
    { name: "a reduced arm allowance", declared: [248, 235, 236, 248] },
    { name: "a one-hand swap between arms", declared: [249, 235, 236, 248] },
    { name: "a weighted hand swap", declared: [253, 231, 231, 253] },
])("refuses $name despite matching aggregate delivery", ({ declared }) => {
    const span = ledgerControl(declared);
    const ledger = span.roster.map(arm => ({ ...arm, ...span.planner_ledger[arm.inserter] }));
    const openings = new Map(output_ids.map((id, index) =>
        [id, Array.from({ length: hands[index] }, (_, slot) => 4 * slot + 1)]));
    expect(() => checkTaktRecordedAllowance(span)).not.toThrow();
    expect(() => checkTaktWitnessLedger({ ...span, ledger, openings })).toThrow();
});
