import { expect, test } from "vitest";
import { config_paths } from "../../../config/config-paths";
import { loadConfigFromFile } from "../../../config/loader";
import { planClockAlternatives } from "../../alternatives-plan";
import { quiet } from "../../generate-blueprint-test-helpers";
import type { Config } from "../../../config";
import { SHORT_PERIOD_CLOCK_ID } from "./eligibility";
import { observeVerification, shortVerification, verificationRequest } from "./record";
import { ordinaryOutputControls } from "./worker-controls";
import { workerProtocolFor } from "./worker-protocol";

const resolve = workerProtocolFor("a".repeat(64), "ordinary-v1");
const options = { logger: quiet, record_proof_replay: true } as const;
const load = () => loadConfigFromFile(config_paths.ELECTRONIC_CIRCUIT_2_BELT_CHEST);

test("a real uncaptured primary retains its ordered controls outside diagnostics", async () => {
    const config = await load();
    const clock = planClockAlternatives(config, options).primary!.alternatives[0];
    const controls = ordinaryOutputControls(clock, config);
    expect(controls.routes.length).toBeGreaterThan(0);
    expect(controls.timed).toMatchObject({ windows: clock.result.clock_windows, fuel: clock.result.fuel_hand_room_ticks });
    expect(JSON.parse(JSON.stringify(controls))).toStrictEqual(controls);
    expect(clock).not.toHaveProperty("routes");
    expect(() => ordinaryOutputControls({ ...clock, result: { ...clock.result } }, config)).toThrow();
    expect(() => ordinaryOutputControls(structuredClone(clock), config)).toThrow();
});

test("the real worker primary resolves both requests within one observation", async () => {
    const config = await load();
    const target = { ...config, overrides: { ...config.overrides, search_for_fewer_wake_ups: true } };
    observeVerification(() => {}, () => verificationRequest(config, options, () => {
        const { primary, context } = planClockAlternatives(config, options);
        const clock = primary!.alternatives[0];
        const input = { config, context, task: "primary", stage: "default", short: false,
            signatures: [], finding: false, unrestricted: false, model: "ordinary-v1", deeper: false } as const;
        const next = { ...input, stage: "improve", config: target, deeper: true } as const;
        const saved = resolve(input)!;
        const deeper = resolve(next)!;
        expect(deeper.settings).toStrictEqual(saved.settings);
        const row = saved.listing(clock)!;
        expect(row.judged_listing).toBe(true);
        expect(row.routes).toEqual(ordinaryOutputControls(clock, config).routes);
        expect(row.offsets).toEqual(expect.arrayContaining([expect.objectContaining({ judged_offsets: expect.arrayContaining([0]) })]));
        expect(deeper.listing(clock)).toStrictEqual(row);
        expect(JSON.parse(JSON.stringify(row))).toStrictEqual(row);
        expect(saved.listing({ ...clock, assessment: { ...clock.assessment } })).toBeUndefined();
        expect(resolve({ ...next, config: { ...target, setpoint: { ...target.setpoint, copies: 77 } } })).toBeUndefined();
        expect(resolve({ ...next, model: "stale" })).toBeUndefined();
        expect(resolve({ ...next, context: { ...context, swings: context.swings + 1 } })).toBeUndefined();
        expect(resolve({ ...next, cut: { incumbent: {} as never, stableSignatures: [] } })).toBeUndefined();
        expect(workerProtocolFor("disabled", input.model)(input)).toBeUndefined();
        observeVerification(() => {}, () => expect(saved.listing(clock)).toBeUndefined());
    }));
});

test("empty slots still compare dispatch, proof and wait before any listing", async () => {
    const config = await load();
    const context = { swings: 1, window_cycle_ticks: 60, primary_stable: false };
    const input = { config, context, task: "derived", stage: "find", short: false,
        signatures: ["one"], finding: true, unrestricted: false, model: "ordinary-v1", deeper: false } as const;
    const next = { ...input, stage: "improve", finding: false, deeper: true,
        config: { ...config, overrides: { ...config.overrides, search_for_fewer_wake_ups: true } } } as const;
    expect(resolve(input)).toBeUndefined();
    observeVerification(() => {}, () => verificationRequest(config, { ...options, search_stage: "find" }, () => {
        expect(resolve(next)).toBeUndefined();
        const saved = resolve(input)!;
        expect(saved.wait).toBeNull();
        expect(resolve({ ...next, signatures: [] })).toBeUndefined();
        expect(resolve({ ...next, listed_ids: ["new"] })).toBeUndefined();
        expect(resolve(next)?.settings).toEqual(saved.settings);
    }));
});

test("a short slot is build-wide and cannot borrow an ordinary scope", async () => {
    const config = await load();
    const input = { config, task: SHORT_PERIOD_CLOCK_ID, stage: "default", signatures: [],
        short: true, finding: false, unrestricted: false, model: "ordinary-v1", deeper: false } as const;
    observeVerification(() => {}, () => verificationRequest(config, options, () => {
        expect(resolve(input)).toBeUndefined();
        shortVerification(() => {
            expect(resolve(input)?.wait).toBeNull();
            expect(resolve({ ...input, task: "primary" })).toBeUndefined();
        });
    }));
});

test("a prepared wait binds its full limit and listing on Improve", async () => {
    const sample = await load();
    const config = { ...sample, overrides: {}, output_lines: [] } as unknown as Config;
    const listing = { swings: 4, planned_swings: 5, window_cycle_ticks: 100 };
    const pass = { listing, wait: 2, limit: { through_count: 2, wait: 4, swing_ticks: 20,
        placement: { belt: 1, tiles: 1, sender: "a", receiver: "b", copy: 1, upstream_copy: 2 } } };
    const context = { ...listing, primary_stable: true, output_swing_pass: pass };
    const input = { config, task: "primary", stage: "default", signatures: [], context, pass, listing,
        short: false, finding: false, unrestricted: false, model: "ordinary-v1", deeper: false } as const;
    observeVerification(() => {}, () => verificationRequest(config, options, () => {
        const next = { ...input, config: { ...config, overrides: { ...config.overrides, search_for_fewer_wake_ups: true } },
            deeper: true, stage: "improve" } as const;
        expect(resolve(input)?.wait).toBe(2);
        expect(resolve(next)?.wait).toBe(2);
        const shifted = { ...pass, limit: { ...pass.limit, wait: 5 } };
        expect(resolve({ ...next, pass: shifted, context: { ...context, output_swing_pass: shifted } })).toBeUndefined();
        expect(resolve({ ...next, listing: { ...listing, swings: 5 } })).toBeUndefined();
    }));
});
