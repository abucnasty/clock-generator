import { type PlanningOverrides } from "../config/planning-period";
import { expect, it } from "vitest";
import path from "node:path";
import { askingMembers } from "../../tests/core/core-backend";
import { ConfigPaths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import type { Config } from "../config";
import { quiet } from "./generate-blueprint-test-helpers";
import { clockFromWindows, withRepeatCertificate } from "./trial";
import { generateClockAlternatives, type ClockAlternative, type ClockAlternativeRun } from "./alternatives";
import type { MakerLogEvent } from "./maker-log";
import { isListedOrdinaryClock } from "./rank";
import { coreShortPeriodPlan } from "./plan/core-check";

const circuitChainPath = path.join(__dirname, "fixtures/short-period-circuit-chain.json");

it("certifies the one-stage clock with a bonus bar that drifts upward", async () => {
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
        overrides: { terminal_swing_count: 1, lcm: 1 } as PlanningOverrides,
    };
    const steps: string[] = [];
    const repeats: unknown[] = [];
    const result = askingMembers({}, (answer, request) => {
        if (JSON.parse(request.options).certify_repeat !== true) return;
        repeats.push(answer.fields.state_repeat);
    }, () => withRepeatCertificate(() => clockFromWindows(config, {
        "inserter:1": [{ start: 0, end: 100 }],
        "inserter:2": [{ start: 90, end: 94 }],
        "inserter:3": [{ start: 0, end: 100 }],
    }, 120, { ...quiet, log: line => steps.push(line) })));

    expect(result.simulation_duration.ticks).toBe(120);
    expect(result.stability_check.as_built, steps.slice(-12).join("\n")).toMatchObject({
        holds: true,
        actual_output_items: 4,
        long_run_proven: true,
        repeat_certification: { epsilon: 1e-10, drift_per_repeat: 2 ** -49, repeat_ticks: 3960 },
    });
    expect(repeats[0]).toMatchObject({
        certification: { first_bin: 0, closing_bin: 99, observed_repeats: 3 },
    });
    const certificate = result.stability_check.as_built?.repeat_certification;
    expect(certificate!.safe_ticks).toBeGreaterThanOrEqual(2_160_000);
    expect(certificate!.safe_ticks_two_sided).toBeLessThan(certificate!.safe_ticks!);
    expect(certificate!.safe_ticks_strict).toBeLessThan(certificate!.safe_ticks_two_sided!);
});

it("offers an early certified short clock on the two-stage circuit build", async () => {
    const sample = await loadConfigFromFile(circuitChainPath);
    // Start one count above the handoff clock so its one-swing plan is inside the two-count search.
    const config = { ...sample, overrides: { ...sample.overrides, terminal_swing_count: 2 } };
    const events: MakerLogEvent[] = [];
    const arrivals: { clock: ClockAlternative; at: number }[] = [];
    let shortStarted = Infinity;
    let done = Infinity;
    const generated = askingMembers({}, () => {}, () => generateClockAlternatives(config, {
        logger: quiet,
        maker_log: event => events.push(event),
        on_clock_arrival: (run: ClockAlternativeRun) => {
            const at = performance.now();
            arrivals.push(...run.alternatives.map(clock => ({ clock, at })));
        },
        on_progress: progress => {
            if (progress.step === "Done") done = performance.now();
        },
    }), request => {
        if (request.options !== undefined && JSON.parse(request.options).short_period === true) {
            shortStarted = Math.min(shortStarted, performance.now());
        }
        return false;
    });
    const short = generated.alternatives.find(clock => clock.id === "short_period");
    expect(short).toMatchObject({
        verdict: "stable",
        result: {
            used_lcm: 11, computed_lcm: 121, used_terminal_swing_count: 1, simulation_duration: { ticks: 528 }, schedule: { counted_ticks: 528 },
            stability_check: {
                expected_output_items: 176,
                as_built: { holds: true, actual_output_items: 176, repeat_certification: { first_bin: 1, closing_bin: 12, observed_repeats: 1,
                    repeat_ticks: 5808, drift_per_repeat: 0, safe_ticks: null, safe_ticks_two_sided: null, safe_ticks_strict: null } },
            },
        },
    });
    const plan = short!.result.serializable_transfer_plan;
    const fractionalFeeders = plan.entities.filter(entity => entity.item_transfers.some(({ numerator, denominator }) =>
        (numerator * short!.result.used_lcm) % denominator !== 0));
    expect(fractionalFeeders.length).toBeGreaterThan(0);
    expect(fractionalFeeders.every(entity => entity.entity_type === "inserter"
        && config.inserters.find(inserter => inserter.id === entity.entity_number)?.sink.type === "machine")).toBe(true);
    expect(generated.alternatives[generated.selected_index]).not.toBe(short);
    const shortArrivals = arrivals.filter(({ clock }) => clock.id === "short_period");
    const ordinaryArrival = arrivals.find(({ clock }) => isListedOrdinaryClock(clock));
    expect(shortArrivals).toHaveLength(1);
    expect(shortArrivals[0].clock).toBe(short);
    expect(ordinaryArrival).toBeDefined();
    expect(done).toBeLessThan(Infinity);
    expect(ordinaryArrival!.at).toBeLessThanOrEqual(shortStarted);
    expect(shortStarted).toBeLessThan(shortArrivals[0].at);
    expect(shortArrivals[0].at).toBeLessThan(done);
    expect(events.find(event => event.event === "clock" && event.id === short!.id))
        .toMatchObject({ selected: false, listed_index: generated.alternatives.indexOf(short!), used_terminal_swing_count: 1 });
    expect(events.some(event => event.event === "windows" && event.id === short!.id)).toBe(true);
    const clocks = events.find(event => event.event === "seconds")!.clocks as { id: string; holds: boolean; seconds: number | null }[];
    const firstShort = clocks.find(clock => clock.id === short!.id);
    const firstPrimary = clocks.find(clock => clock.id !== short!.id);
    expect(firstShort).toMatchObject({ holds: true, seconds: expect.any(Number) });
    expect(firstPrimary?.seconds).toEqual(expect.any(Number));
    expect(firstPrimary!.seconds).toBeLessThanOrEqual(firstShort!.seconds!);
});

it("lists no short clock from the circuit chain's default three-swing plan", async () => {
    const config = await loadConfigFromFile(circuitChainPath);
    expect(coreShortPeriodPlan(config)).toMatchObject({ swings: 3 });
    const arrived: string[] = [];
    const generated = generateClockAlternatives(config, { logger: quiet,
        on_clock_arrival: run => arrived.push(...run.alternatives.map(clock => clock.id)),
    });
    expect(generated.alternatives.length).toBeGreaterThan(0);
    expect(generated.alternatives.some(clock => clock.id === "short_period")).toBe(false);
    expect(arrived.length).toBeGreaterThan(0);
    expect(arrived).not.toContain("short_period");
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
