import { afterEach, expect, it, vi } from "vitest";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { quiet } from "./generate-blueprint-test-helpers";
import { generateStaged, resumeStaged, STAGED_POLICY_VERSION } from "./staged";
import type { MakerLogEvent } from "./maker-log";

afterEach(() => { vi.unstubAllEnvs(); });
const options = { policy: { version: STAGED_POLICY_VERSION }, logger: quiet } as const;

it("ends Find at the first qualifying arrival and defers unrun counts", async () => {
    vi.stubEnv("CLOCK_FIND_PREVIEW", "0");
    const config = await loadConfigFromFile(config_paths.STONE_BRICK_HALF_DRILL_BELT);
    const events: MakerLogEvent[] = [];
    const found = generateStaged(config, { ...options, stages: "find", makerLog: event => { events.push(event); } });
    expect(found.recommendation).not.toBeNull();
    expect(found.find_note?.slot).toEqual({ id: "primary", index: 0 });
    expect(found.manifest.some(row => row.slot.startsWith("swings-") && row.status === "deferred")).toBe(true);
    expect(found.manifest.filter(row => row.slot === "short_period" && row.status === "attempted")).toHaveLength(1);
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
