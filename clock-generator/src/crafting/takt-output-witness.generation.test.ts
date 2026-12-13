import { createHash } from "node:crypto";
import path from "node:path";
import { beforeAll, expect, it, vi } from "vitest";
import { decompressed } from "../../tests/committed-data.cjs";
import { parseConfig } from "../config/loader";
import type { Config } from "../config/schema";
import { windowDeciderCount } from "./alternatives";
import { clockIdentity } from "./clock-identity";
import * as losses from "./disturbance-trial";
import { withNetwork } from "./inserter-counters";
import * as trial from "./trial";
import { withTickLedger, type TickLedgerCount } from "./tick-ledger";
import { MAKER_REASON_CODES, withMakerLog, type MakerLogEvent } from "./maker-log";
import * as witness from "./plan/takt-output-witness";
import { generateClockAlternatives, runTaktWitnessTask } from "./generate-blueprint";
import { entityRouteProblems, quiet } from "./generate-blueprint-test-helpers";
import { withoutOutsideSupply } from "../config/outside-supply";
import { checkTaktRecordedAllowance, checkTaktWitnessLedger } from "./plan/takt-output-hands";
import { withRunMemo } from "./plan/run-memo";
import { fractionalSwingsOf, unclockedRun } from "./plan/unclocked-run";
import { markMachineOutputShares, markPlannedWithFractionalSwings } from "./sequence/cycle/output-cycle";

const item = "supercapacitor";
const outputIds = ["inserter:7", "inserter:11", "inserter:21", "inserter:24"];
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
        terminal: expect.arrayContaining(outputIds.map((inserter, index) => ({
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
    const onSharedLanes = cuts.filter(outcome => outcome.trials[0]?.copies !== undefined);
    expect(onSharedLanes.reduce((sum, outcome) => sum + outcome.trials.length, 0)).toBe(160);
    expect(cuts.reduce((sum, outcome) => sum + outcome.trials.length, 0)).toBe(240);
    const windowSha = createHash("sha256").update(JSON.stringify(result.clock_windows)).digest("hex");
    console.log(`${selected.id}: 12 settled bins; 12 starts; 240 recovered losses; 3 undisturbed checks; windows SHA-256 ${windowSha}`);
});

it("compiles the same timed-output witness for the exact 960/11 setpoint", () => {
    const exactConfig = { ...config, setpoint: { ...config.setpoint, items_per_second: { numerator: 960, denominator: 11 } } };
    const exactWitness = withRunMemo(() =>
        witness.outputWitnessClock(unclockedRun(withoutOutsideSupply(exactConfig), { logger: quiet }), { logger: quiet }));
    const compiled = exactWitness.compiled;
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
    const clockDescription = `Clock for [item=${item}] 87.273/s.`;
    expect(blueprint.description).toContain("Setpoint: 87.273 ");
    expect(blueprint.entities.filter(entity => entity.player_description?.startsWith(clockDescription))).toHaveLength(1);
    expect(compiled.blueprint).toEqual({
        ...blueprint,
        description: blueprint.description!.replace("Setpoint: 87.273 ", "Setpoint: 960/11 "),
        entities: blueprint.entities.map(entity => entity.player_description?.startsWith(clockDescription) ? {
            ...entity, player_description: entity.player_description.replace(clockDescription, `Clock for [item=${item}] 960/11/s.`),
        } : entity),
    });
});

it("keeps both swing options when no exact window cycle is passed", () => {
    const plan = { ...generated.alternatives[generated.selected_index].result.output_cycle_plan };
    markPlannedWithFractionalSwings(plan);
    markMachineOutputShares(plan, true);
    expect(fractionalSwingsOf(plan)).toEqual({ fractional_swings: true, equal_output_shares: true });
});

it.each([
    { mode: "whole-bin judging", optOut: false, wakeUps: 1062.396694214876,
        hash: "207c1edc7f62850bf1ee424af2c4ce19f82136391c4ea01f85c98a16d4beb018" },
    { mode: "legacy judging", optOut: true, wakeUps: 1066.5418388429753,
        hash: "35cd6dac23a896bc368bd9e1ffc8c4e0580c57ffe4c118b7950bd58c04365036" },
])("keeps the holding 80/s clock and the forced one-swing refusal without attempting a witness with $mode", ({ optOut, wakeUps, hash }) => {
    const normal = { ...config, setpoint: { ...config.setpoint, items_per_second: 80 } };
    const maker = vi.spyOn(witness, "outputWitnessClock");
    if (optOut) vi.stubEnv("CLOCK_ORBIT_JUDGING", "0");
    try {
        const generated = generateClockAlternatives(normal, { logger: quiet });
        const selected = generated.alternatives[generated.selected_index];
        expect(selected.verdict).toBe("stable");
        expect(selected.assessment.wake_ups_per_minute).toBeCloseTo(wakeUps, 9);
        expect(createHash("sha256").update(JSON.stringify(clockIdentity(selected.result.subtick ?? selected.result))).digest("hex"))
            .toBe(hash);
        const forced = generateClockAlternatives({ ...normal, overrides: { ...normal.overrides, terminal_swing_count: 1 } }, { logger: quiet });
        expect(forced.alternatives.map(clock => [clock.id, clock.verdict])).toEqual([["euclidean_swings", "unstable"]]);
        expect(forced.not_made).toContainEqual(expect.objectContaining({
            id: "planned-belt-slack", reason: expect.stringContaining("dropped 7808 against 7744"),
        }));
        expect(maker).not.toHaveBeenCalled();
    } finally {
        maker.mockRestore();
        vi.unstubAllEnvs();
    }
});

it("keeps an explicit Always on supply route when requested as a separate task", () => {
    const withOverride: Config = { ...config, inserters: config.inserters.map(arm => arm.id === 6
        ? { ...arm, overrides: { ...arm.overrides, enable_control: { mode: "ALWAYS" } } } : arm) };
    const run = runTaktWitnessTask(withOverride, { logger: quiet });
    expect(run?.alternatives[0]).toMatchObject({ id: "takt_batches_observed_witness", maker: "takt-witness",
        assessment: { holds: true }, result: { always_on_reasons: { "inserter:6": { kind: "override" } } } });
});

it("refuses an unverified item picked up on an open supply route at a shifted start", () => {
    const run = trial.runClockOnBuild;
    const replay = vi.spyOn(trial, "runClockOnBuild").mockImplementation((...args) => {
        const result = run(...args);
        if (args[4]?.main_clock_shift === 887 && args[4].simulate_window_cycles === 3) {
            const feed = result.machine_stock!.inserters.find(arm => arm.inserter_id === "inserter:6")!;
            const pickup = feed.held.findIndex(amount => amount > 0);
            expect(pickup).toBeGreaterThanOrEqual(0);
            feed.held_item[pickup] = "iron-plate";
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
    const held_item: string[] = held.map(amount => amount > 0 ? item : "");
    const hand = { inserter_id: outputIds[0], held, held_item, status: [], factorio_state: [] };
    const stock = { ticks: held.length, machines: [], inserters: [hand] };
    const span = { stage: "replay" as const, period: cycle.length, firstCycle: 1, cycles: 1,
        ledger: [{ inserter: hand.inserter_id, item, hands: 1, items: 16 }],
        openings: new Map([[hand.inserter_id, [6]]]), recording: { machine_stock: stock } };
    expect(() => checkTaktWitnessLedger(span)).not.toThrow();
    const wrongItem = [...held_item];
    wrongItem[16] = "iron-plate";
    expect(() => checkTaktWitnessLedger({ ...span, recording: { machine_stock: { ...stock,
        inserters: [{ ...hand, held_item: wrongItem }] } } })).toThrow("unexpected hand at tick 17");
    const partial = { ...hand, held: held.slice(0, 16), held_item: held_item.slice(0, 16) };
    expect(() => checkTaktWitnessLedger({ ...span, recording: { machine_stock: { ...stock, ticks: 16,
        inserters: [partial] } } })).toThrow("no complete recording");
});

function ledgerControl(declared: number[]) {
    const period = 1024;
    const roster = outputIds.map(inserter => ({ inserter, item }));
    const plannerLedger = Object.fromEntries(outputIds.map((id, index) =>
        [id, { hands: declared[index], items: 16 * declared[index] }]));
    return {
        stage: "replay" as const,
        period,
        firstCycle: 1,
        cycles: 1,
        roster,
        plannerLedger,
        target: { [item]: 15488 },
        actualOutput: 15488,
        recording: { machine_stock: {
            ticks: 3 * period,
            machines: [],
            inserters: roster.map(({ inserter }, arm) => {
                const held = Array.from({ length: 3 * period }, (_, index) =>
                    index % period < hands[arm] * 4 && index % 4 === 1 ? 16 : 0);
                return { inserter_id: inserter, held, held_item: held.map(amount => amount ? item : ""),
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
    const ledger = span.roster.map(arm => ({ ...arm, ...span.plannerLedger[arm.inserter] }));
    const openings = new Map(outputIds.map((id, index) =>
        [id, Array.from({ length: hands[index] }, (_, slot) => 4 * slot + 1)]));
    expect(() => checkTaktRecordedAllowance(span)).not.toThrow();
    expect(() => checkTaktWitnessLedger({ ...span, ledger, openings })).toThrow();
});
