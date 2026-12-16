import { expect, it } from "vitest";
import path from "node:path";
import { askingMembers } from "../../tests/core/core-backend";
import { ConfigPaths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import type { Config } from "../config";
import { quiet } from "./generate-blueprint-test-helpers";
import { clockFromWindows, withRepeatCertificate } from "./trial";
import { generateClockAlternatives } from "./alternatives";
import type { MakerLogEvent } from "./maker-log";
import { coreShortPeriodPlan } from "./plan/core-check";

const circuitChainPath = path.join(__dirname, "fixtures/short-period-circuit-chain.json");

it("refuses the rounded repeat of a stage whose bonus progress drifts", async () => {
    const sample = await loadConfigFromFile(ConfigPaths.IRON_GEAR_WHEEL_BULK);
    const config: Config = {
        ...sample,
        machines: sample.machines.map(machine => ({ ...machine, productivity: 175 })),
        belts: [],
        chests: [
            { id: 1, type: "infinity-chest", item_filter: [{ item_name: sample.inserters[0].filters![0], request_count: 100 }], remove_unfiltered_items: true },
            { id: 2, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
        ],
        inserters: [
            { ...sample.inserters[0], source: { type: "chest", id: 1 } },
            { ...sample.inserters[1], stack_size: 4, sink: { type: "chest", id: 2 } },
            { ...sample.inserters[0], id: 3, source: { type: "chest", id: 1 } },
        ],
        overrides: { terminal_swing_count: 1, lcm: 1 },
    };
    const steps: string[] = [];
    const repeats: unknown[] = [];
    const rejected: unknown[] = [];
    const result = askingMembers({}, (answer, request) => {
        if (JSON.parse(request.options).certify_repeat !== true) return;
        repeats.push(answer.fields.state_repeat);
        rejected.push(answer.fields.repeat_certificate_observation);
    }, () => withRepeatCertificate(() => clockFromWindows(config, {
        "inserter:1": [{ start: 0, end: 100 }],
        "inserter:2": [{ start: 90, end: 94 }],
        "inserter:3": [{ start: 0, end: 100 }],
    }, 120, { ...quiet, log: line => steps.push(line) })));

    expect(result.simulation_duration.ticks).toBe(120);
    expect(result.stability_check.as_built, steps.slice(-12).join("\n")).toMatchObject({
        holds: true,
        actual_output_items: 4,
        long_run_proven: false,
    });
    expect(repeats).toEqual([{ "~": "u" }]);
    expect(rejected).toContainEqual({
        first_bin: 0, closing_bin: 99, epsilon: 1e-9, observed_repeats: 3, margin: 0,
        drift_per_repeat: 2 ** -49, repeat_ticks: 3960, safe_repeats: 0,
    });
    expect(generateClockAlternatives({ ...config, overrides: { terminal_swing_count: 1 } }, { logger: quiet })
        .alternatives.some(clock => clock.id === "short_period")).toBe(false);
});

it("offers an early certified short clock on the two-stage circuit build", async () => {
    const config = await loadConfigFromFile(circuitChainPath);
    const events: MakerLogEvent[] = [];
    const generated = generateClockAlternatives(config, { logger: quiet, maker_log: event => events.push(event) });
    const short = generated.alternatives.find(clock => clock.id === "short_period");
    expect(short).toMatchObject({
        verdict: "stable",
        result: {
            used_lcm: 11, computed_lcm: 121, simulation_duration: { ticks: 528 }, schedule: { counted_ticks: 528 },
            stability_check: {
                expected_output_items: 176,
                as_built: { repeat_certification: { observed_repeats: 3, repeat_ticks: 5808, drift_per_repeat: 0, safe_repeats: null } },
            },
        },
    });
    expect(generated.alternatives[generated.selected_index]).not.toBe(short);
    const clocks = events.find(event => event.event === "seconds")!.clocks;
    const firstShort = clocks.find(clock => clock.id === short!.id);
    const firstPrimary = clocks.find(clock => clock.id !== short!.id);
    expect(firstShort).toMatchObject({ holds: true, seconds: expect.any(Number) });
    expect(firstPrimary?.seconds).toEqual(expect.any(Number));
    expect(firstShort!.seconds).toBeLessThan(firstPrimary!.seconds!);
});

it("keeps a fractional chest drop on the full-period path", async () => {
    const sample = await loadConfigFromFile(circuitChainPath);
    const config: Config = {
        ...sample,
        overrides: { terminal_swing_count: 3 },
        inserters: sample.inserters.map(arm => arm.id === 6 ? { ...arm, stack_size: 11 } : arm),
    };
    expect(coreShortPeriodPlan(config)).toEqual({ swings: 3, divisor: null });
    const result = generateClockAlternatives(config, { logger: quiet });
    expect(result.alternatives.length).toBeGreaterThan(0);
    expect(result.alternatives.some(clock => clock.id === "short_period")).toBe(false);
});
