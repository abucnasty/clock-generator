import { afterEach, expect, it, vi } from "vitest";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { quiet } from "./generate-blueprint-test-helpers";
import { generateStaged, resumeStaged, STAGED_POLICY_VERSION } from "./staged";
import type { MakerLogEvent } from "./maker-log";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
const options = { policy: { version: STAGED_POLICY_VERSION }, logger: quiet } as const;

it("ends Find at the first qualifying arrival and defers unrun counts", async () => {
    vi.stubEnv("CLOCK_FIND_PREVIEW", "0");
    const config = await loadConfigFromFile(config_paths.STONE_BRICK_HALF_DRILL_BELT);
    const events: MakerLogEvent[] = [];
    const found = generateStaged(config, { ...options, stages: "find", makerLog: event => { events.push(event); } });
    expect(found.recommendation).not.toBeNull();
    expect(found.find_note?.slot).toEqual({ id: "primary", index: 0 });
    expect(found.manifest.some(row => row.slot.startsWith("swings-") && row.status === "deferred")).toBe(true);
    const examined = events.find(event => event.event === "find_examined" && event.qualifies);
    expect(examined).toMatchObject({ slot: found.find_note?.slot, pass: found.find_note?.pass, ticks: found.find_note?.ticks });
    expect(events.find(event => event.event === "find_confirmed")).toMatchObject({ slot: found.find_note?.slot, pass: found.find_note?.pass, ticks: found.find_note?.ticks });
}, 600000);

it("resumes with a fresh untightened Improve and reconciles repeated work", async () => {
    const config = await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK);
    const current = generateStaged(config, { ...options, stages: "find+improve" });
    expect(resumeStaged(config, "improve", { logger: quiet })).toEqual(current);
    expect(current.stage_results.map(row => row.stage)).toEqual(["find", "improve"]);
    expect(current.manifest.some(row => row.slot === "tighten-selected" && row.status === "attempted")).toBe(false);
    const { find, repeated_find, new_improve, tightening } = current.stage_ticks;
    expect(repeated_find).toBe(find);
    expect(tightening).toBe(0);
    expect(find + repeated_find + new_improve + tightening).toBe(current.ledger.total);
}, 600000);

it("maps both default entries with the deeper switch to untightened Improve", async () => {
    const { generateClockAlternatives, generateQuietClockAlternatives } = await import("./alternatives");
    const config = await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK);
    const deeper = { ...config, overrides: { ...config.overrides, search_for_fewer_wake_ups: true } };
    const target = generateStaged(config, { ...options, stages: "find+improve" });
    const withoutProof = (result: typeof target.legacy) => {
        const assessment = result.alternatives[result.selected_index].assessment;
        delete assessment.proof_ledger;
        delete assessment.priced_proof;
        return result;
    };
    const expected = withoutProof(target.legacy);
    expect(withoutProof(generateClockAlternatives(deeper, { logger: quiet }))).toEqual(expected);
    expect(withoutProof(generateQuietClockAlternatives(deeper))).toEqual(expected);
}, 600000);

it("charges attempts with no export to repeated Find", async () => {
    // two gears a second with hands of 9 gears and 1 plate: no clock recovers from a loss, so the per-branch step has none to start from
    const config = structuredClone(await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK));
    config.setpoint = { ...config.setpoint, items_per_second: 2 };
    for (const inserter of config.inserters) inserter.stack_size = inserter.source.type === "machine" ? 9 : 1;
    const run = generateStaged(config, { ...options, stages: "full" });
    expect(run.find_manifest.some(row => row.slot === "per-branch" && row.made === false)).toBe(true);
    expect(run.stage_ticks.new_improve).toBe(0);
    expect(run.stage_ticks.repeated_find).toBe(run.stage_ticks.find);
}, 600000);

it("logs one Find and one combined ledger through either deeper entry", async () => {
    vi.stubEnv("CLOCK_FIND_PREVIEW", "0");
    const { generateClockAlternatives } = await import("./alternatives");
    const config = await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK);
    const deeper = { ...config, overrides: { ...config.overrides, search_for_fewer_wake_ups: true } };
    const a: MakerLogEvent[] = [], b: MakerLogEvent[] = [];
    const staged = generateStaged(config, { ...options, stages: "find+improve", makerLog: e => a.push(e) });
    expect(generateStaged(deeper, { ...options, stages: "find+improve" })).toEqual(staged);
    generateClockAlternatives(deeper, { logger: quiet, makerLog: e => b.push(e) });
    for (const name of ["ticks", "seconds", "find_confirmed"]) expect(b.filter(e => e.event === name)).toHaveLength(1);
    const arrivals = (events: MakerLogEvent[]) => events.filter(e => ["find_examined", "find_confirmed"].includes(e.event));
    expect(arrivals(b)).toEqual(arrivals(a));
    const rows = (events: MakerLogEvent[]) => (events.find(e => e.event === "ticks")!.rows as { purpose: string }[]).filter(row => row.purpose !== "priced_proof");
    expect(rows(b)).toEqual(rows(a));
}, 600000);

it("keeps output wait events in pass order and tightens full within its legacy pass", async () => {
    vi.stubEnv("CLOCK_FIND_PREVIEW", "0");
    const { isolatedPair } = await import("../../tests/configs/isolated-output-swing-pair");
    const { generateClockAlternatives } = await import("./alternatives");
    const config = await isolatedPair();
    const events: MakerLogEvent[] = [];
    const full = generateStaged(config, { ...options, stages: "full", makerLog: e => events.push(e) });
    const examined = events.filter(e => e.event === "find_examined");
    expect(new Set(examined.map(e => e.pass)).size).toBeGreaterThan(1);
    expect(examined.some(e => e.qualifies)).toBe(false);
    expect(events.some(e => e.event === "find_confirmed")).toBe(false);
    const legacy = generateClockAlternatives(config, { logger: quiet, search_stage: "full" });
    expect(full.legacy.alternatives[full.legacy.selected_index].insights).toEqual(legacy.alternatives[legacy.selected_index].insights);
    expect(full.legacy.alternatives[full.legacy.selected_index].judged_output_wait).toBe(legacy.alternatives[legacy.selected_index].judged_output_wait);
    expect(full.manifest.some(row => row.slot === "tighten-selected" && row.pass.startsWith("wait:"))).toBe(true);
}, 600000);

it("confirms only on the unrestricted retry after the wait pass rejects a qualifying build", async () => {
    vi.stubEnv("CLOCK_FIND_PREVIEW", "0");
    const { isolatedPair } = await import("../../tests/configs/isolated-output-swing-pair");
    const limits = await import("./plan/output-swing-limit");
    const config = await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK);
    const limit = limits.outputSwingLimitOf(await isolatedPair());
    expect(limit).toBeDefined();
    vi.spyOn(limits, "outputSwingLimitOf").mockReturnValue(limit);
    const events: MakerLogEvent[] = [];
    const found = generateStaged(config, { ...options, stages: "find", makerLog: e => events.push(e) });
    const examined = events.filter(e => e.event === "find_examined");
    expect(examined[0].pass).toBe(0);
    expect(found.find_note?.pass).toBeNull();
    const first = examined.find(e => e.qualifies);
    expect(first).toBeDefined();
    expect(events.find(e => e.event === "find_confirmed")).toMatchObject({ pass: first!.pass, ticks: first!.ticks, slot: first!.slot });
    expect(first!.pass).toBeNull();
    expect(events.filter(e => e.event === "find_confirmed")).toHaveLength(1);
}, 600000);

it("stops at eight swings before the earlier display slot for sixteen", async () => {
    const plan = await import("./alternatives-plan");
    const { findQualification } = await import("./search");
    const config = await loadConfigFromFile(config_paths.STONE_BRICK_HALF_DRILL_BELT);
    const original = plan.planClockAlternativesWithModel;
    let preference: Parameters<typeof original>[0];
    let clock: import("./alternatives-types").ClockAlternative;
    vi.spyOn(plan, "planClockAlternativesWithModel").mockImplementation((...args) => {
        preference = args[0];
        expect(Object.isFrozen(preference)).toBe(true);
        expect(preference.version).toBe("ordinary-v1");
        const made = original(...args);
        clock = made.primary!.alternatives[0];
        const order = made.context.initial_task_ids!;
        expect(order.indexOf("swings-8")).toBeGreaterThanOrEqual(0);
        expect(order.indexOf("swings-8")).toBeLessThan(order.indexOf("swings-16"));
        return { ...made, primary: null };
    });
    vi.spyOn(plan, "runAlternative").mockImplementation((...args) => {
        expect(args[8]).toBe(preference);
        const { id } = args[0];
        if (!["swings-8", "swings-16"].includes(id)) return { run: null };
        const labelled = { ...clock, id, checked_lanes: { rows: [{ state: { kind: "holds" }, copy_spacing_assumed: { step_tiles: 9 } }] } } as unknown as typeof clock;
        labelled.qualification = findQualification(labelled, { modelled: [], shared: [], copies_trials_enabled: true });
        return { run: { signature: id, alternatives: [labelled] } };
    });
    try {
        const result = generateStaged(config, { ...options, stages: "find" });
        expect(result.find_note).toMatchObject({ slot: { id: "swings-8", index: 96 }, clock: "swings-8", labels: ["copy spacing assumed"] });
        expect(result.manifest).toContainEqual(expect.objectContaining({ slot: "swings-16", status: "deferred" }));
    } finally {
        vi.restoreAllMocks();
    }
}, 600000);
