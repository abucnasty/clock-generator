import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { automationRow } from "../../test-data/automation-row";
import { sha256 } from "../../common/sha256";
import { windowCycleTicks, type WindowCycle } from "../../common/subtick-window-cycle";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { withoutOutsideSupply } from "../../config/outside-supply";
import type { Config } from "../../config/schema";
import { OpenRange } from "../../data-types";
import type { SerializableClockWindows } from "../clock/clock";
import { checkedLanesOf } from "./checked-lanes";
import { type CopiesChecks, verdictWithCopies } from "./copies-verdict";
import { quiet } from "../generate-blueprint-test-helpers";
import { judgedConfigHashOf } from "./judged-config-hash";
import { withRunMemo } from "../plan/run-memo";
import { canonicalKey } from "../plan/canonical-key";
import { type LaneFeeders, laneFeedersOfConfig, sharedLaneRunsOf } from "./shared-lane-layout";
import { SHARED_LANES_JUDGED_BY_RATE } from "./shared-lane-judge-switch";
import { copiesCheckKeys, sharedLaneJudgedKeyOf } from "./shared-lane-trial";
import type { SharedLaneJudgement } from "./shared-lane-verdict-types";
import { isNotChecked } from "../assessment";
import { deciderBuildOrderOf } from "../trial/trial-core";
import { withTrialWiring } from "../plan/unclocked-run-types";

/**
 * The keys of the two checks with the copies exactly as `checkKeysOf` (shared-lane-trial.ts) made them before the key of the
 * check of the shared lanes moved into a helper of its own (`sharedLaneJudgedKeyOf`): copied here word for word, so that the
 * keys stay byte-equal and the run memo keeps what it kept (R2)
 */
function keysBeforeTheHelper(config: Config, clock_windows: SerializableClockWindows, window_cycle: WindowCycle,
    expected_output_items: number, feeders?: LaneFeeders): { shared_lanes: string | null; trials: string | null } {
    const window_cycle_ticks = windowCycleTicks(window_cycle);
    const runs = sharedLaneRunsOf(config, undefined, feeders);
    const fed = feeders === undefined || feeders.size === 0 ? {} : { feeders: [...feeders].sort(([a], [b]) => a.localeCompare(b)) };
    const lanes = runs.lanes.filter(lane => lane.shared).map(lane => `${lane.belt_id}/${lane.lane}`);
    if (runs.lanes.length === 0) return { shared_lanes: null, trials: null };
    const windows = new Map(Object.entries(clock_windows).map(([id, ranges]) => [id, ranges.map(range => OpenRange.from(range.start, range.end))] as const));
    const decider_orders = runs.readings.map(({ under }) => deciderBuildOrderOf({ ...under, overrides: { ...under.overrides, derive_clock_windows: false } }, windows, window_cycle_ticks));
    const modelled = runs.lanes.map(lane => `${lane.belt_id}/${lane.lane}`);
    return {
        shared_lanes: canonicalKey([{ check: "shared_lanes", lanes: modelled, ...(SHARED_LANES_JUDGED_BY_RATE && { by_rate: true }), ...fed }, config, decider_orders, clock_windows, window_cycle]),
        trials: lanes.length === 0 ? null : canonicalKey([{ trial: "copies", lanes, ...fed }, config, decider_orders, clock_windows, window_cycle, expected_output_items]),
    };
}

// nine automation science machines of one copy on one belt (shared-lane-trial.test.ts): the lanes the input inserters take from are shared
const row = { ...automationRow({ machines: 9, pitch: 9 }), overrides: { terminal_swing_count: 1 } };
const inputs = Array.from({ length: 9 }, (_, index) => [`inserter:${2 * index + 1}`, [{ start: 1, end: 24 }]] as const);
const outputs = Array.from({ length: 9 }, (_, index) => [`inserter:${2 * index + 2}`, [{ start: 0, end: 3 }, { start: 36, end: 39 }]] as const);
const windows: SerializableClockWindows = Object.fromEntries([...inputs, ...outputs]);
/**
 * One assembler in three copies, each copy with belts of its own (`sharing: "per_copy"`): no lane the check runs, as on a build
 * whose copies share only their output belt
 */
function noLane(): Config {
    const config = automationRow({ machines: 1, pitch: 9, copies: 3 });
    return { ...config, belts: config.belts.map(belt => ({ ...belt, lanes: belt.lanes.map(lane => ({ ...lane, sharing: "per_copy" as const })) as typeof belt.lanes })),
        overrides: { terminal_swing_count: 1 } };
}

describe("the SHA-256 of a text", () => {
    it("is Node's on the standard vectors, on text that is not ASCII, on lone surrogates, and across the block boundaries", () => {
        const texts = ["", "abc", "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq", "é ✓ 𝄞 中文",
            "\ud834", "a\udd1eb", "\ud834x", "\udd1e\ud834",
            "a".repeat(55), "a".repeat(56), "a".repeat(63), "a".repeat(64), "a".repeat(65), "x".repeat(1_000_003)];
        for (const text of texts) expect(sha256(text)).toBe(createHash("sha256").update(text, "utf8").digest("hex"));
        expect(sha256("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    });
});

/** The nine assemblers on the sample's output line (`output_line`), each copy with input lanes of its own: the check runs the output belt alone */
function outputBeltOnly(): Config {
    const config = automationRow({ machines: 9, pitch: 9, output_line: {} });
    return { ...config, belts: config.belts.map(belt => belt.id !== 1 ? belt
        : { ...belt, lanes: belt.lanes.map(lane => ({ ...lane, sharing: "per_copy" as const })) as typeof belt.lanes }), overrides: { terminal_swing_count: 1 } };
}

describe("the key of the check of the shared lanes, moved into a helper (R2)", () => {
    it("gives byte-equal keys of both checks to those made before the helper, on the shared-lane mocks", async () => {
        const sample = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
        const clocked = withoutOutsideSupply(sample);
        const feeders = laneFeedersOfConfig(sample);
        const a240 = { "inserter:1": [{ start: 1, end: 24 }], "inserter:2": [{ start: 0, end: 3 }] };
        const cases: [Config, SerializableClockWindows, WindowCycle, number, LaneFeeders?][] = [
            [row, windows, 72, 288],
            [row, windows, 144, 288],
            [{ ...row, overrides: { terminal_swing_count: 2 } }, windows, 72, 288],
            [row, windows, { numerator: 145, denominator: 2 }, 288],
            [automationRow({ machines: 9, pitch: 9, copies: 3, copy_offset: { x: 27, y: 0 } }), windows, 72, 288],
            [clocked, a240, 72, 64],
            [clocked, a240, 72, 64, feeders],
            [noLane(), windows, 72, 32],
        ];
        for (const [config, clock_windows, cycle, items, fed] of cases) {
            const before = keysBeforeTheHelper(config, clock_windows, cycle, items, fed);
            expect(copiesCheckKeys(config, clock_windows, cycle, items, fed)).toEqual(before);
            // the helper gives the same key of the check of the shared lanes wherever the build has a lane the check runs
            if (before.shared_lanes !== null) expect(sharedLaneJudgedKeyOf(config, clock_windows, cycle, fed)).toEqual({ key: before.shared_lanes });
        }
    });

    it("keeps the run memo's key of a check with no lane it runs null: such a check is not kept", () => {
        expect(sharedLaneRunsOf(noLane()).lanes).toEqual([]);
        expect(copiesCheckKeys(noLane(), windows, 72, 32)).toEqual({ shared_lanes: null, trials: null });
    });
});

describe("the hash of the judged config (R1a)", () => {
    it("never throws where building the key throws, and hashes nothing: the check is not comparable", () => {
        // a config whose belts cannot be read: the runs of the copies cannot be laid out, so neither the key nor the check is made
        const broken = { ...row, belts: null } as unknown as Config;
        expect(() => sharedLaneJudgedKeyOf(broken, windows, 72)).not.toThrow();
        expect(sharedLaneJudgedKeyOf(broken, windows, 72)).toEqual({ unavailable: "key_threw" });
        expect(judgedConfigHashOf({ config: broken, windows, window_cycle: 72 })).toEqual({ judged_config_unavailable: "key_threw" });
    });

    it("hashes nothing where the key cannot be written (a number that is not finite)", () => {
        const endless = { ...windows, "inserter:1": [{ start: 1, end: Number.POSITIVE_INFINITY }] };
        expect(canonicalKey(endless)).toBeNull();
        expect(sharedLaneJudgedKeyOf(row, endless, 72)).toEqual({ unavailable: "key_not_canonical" });
        expect(judgedConfigHashOf({ config: row, windows: endless, window_cycle: 72 })).toEqual({ judged_config_unavailable: "key_not_canonical" });
    });

    it("is the SHA-256 of the run memo's key where the key is made", () => {
        const key = copiesCheckKeys(row, windows, 72, 288).shared_lanes!;
        expect(judgedConfigHashOf({ config: row, windows, window_cycle: 72 })).toEqual({ judged_config_sha256: sha256(key) });
        expect(sha256(key)).not.toBe(sha256("null"));
    });

    it("changes with the output swings, the feeders, the windows and the window cycle, and is the same for the same check", async () => {
        const sample = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
        const clocked = { ...withoutOutsideSupply(sample), overrides: { terminal_swing_count: 1 } };
        const a240 = { "inserter:1": [{ start: 1, end: 24 }], "inserter:2": [{ start: 0, end: 3 }] };
        const hash = (input: Parameters<typeof judgedConfigHashOf>[0]) => judgedConfigHashOf(input).judged_config_sha256;
        const base = { config: clocked, windows: a240, window_cycle: 72 };
        const all = [
            hash(base),
            hash({ ...base, config: { ...clocked, overrides: { terminal_swing_count: 2 } } }),
            hash({ ...base, feeders: laneFeedersOfConfig(sample) }),
            hash({ ...base, windows: { ...a240, "inserter:1": [{ start: 2, end: 25 }] } }),
            hash({ ...base, window_cycle: 144 }),
        ];
        expect(all.every(it => typeof it === "string" && /^[0-9a-f]{64}$/.test(it))).toBe(true);
        expect(new Set(all).size).toBe(all.length);
        expect(hash({ config: { ...clocked }, windows: { ...a240 }, window_cycle: 72 })).toBe(all[0]);
    });
});

describe("the hash of a check with no lane it runs (R1c, R3)", () => {
    it("is made by the helper itself, as the run memo keeps no key there", () => {
        const made = judgedConfigHashOf({ config: noLane(), windows, window_cycle: 72 });
        expect(made.judged_config_sha256).toMatch(/^[0-9a-f]{64}$/);
    });

    it("differs between two output-belt-only checks that differ only in their wiring", () => {
        for (const config of [outputBeltOnly(), noLane()]) {
            expect(sharedLaneRunsOf(config).lanes).toEqual([]);
            const all = new Set(Object.keys(windows));
            const one = withTrialWiring(config, () => all);
            const other = withTrialWiring(config, () => new Set(["inserter:1"]));
            const a = judgedConfigHashOf({ config: one, windows, window_cycle: 72 }).judged_config_sha256;
            const b = judgedConfigHashOf({ config: other, windows, window_cycle: 72 }).judged_config_sha256;
            expect(a).toMatch(/^[0-9a-f]{64}$/);
            expect(b).toMatch(/^[0-9a-f]{64}$/);
            expect(a).not.toBe(b);
            // the wiring is read through the order of the window deciders: the same wiring again is the same hash
            expect(judgedConfigHashOf({ config: withTrialWiring(config, () => all), windows, window_cycle: 72 }).judged_config_sha256).toBe(a);
        }
    });

    it("is the same with and without an active run memo, on a build with and without a lane the check runs", () => {
        const holds: SharedLaneJudgement = { losses: [], fast_check_passes: true, simulated: true, longer_run: false, lanes: ["1/1"] };
        const checks: CopiesChecks = { sharedLanes: () => holds, trials: () => null };
        for (const config of [row, noLane()]) {
            const clock = { config, windows, window_cycle_ticks: 72, expected_output_items: 288 };
            const without = verdictWithCopies(clock, () => true, false, "Pitch Pickups", quiet, checks).judgedConfig();
            const within = withRunMemo(() => verdictWithCopies(clock, () => true, false, "Pitch Pickups", quiet, checks).judgedConfig());
            expect(without.judged_config_sha256).toMatch(/^[0-9a-f]{64}$/);
            expect(within).toEqual(without);
            expect(without).toEqual(judgedConfigHashOf({ config, windows, window_cycle: 72 }));
        }
    });
});

describe("a row whose key cannot be built (R1b)", () => {
    it("stops as not checked, as the check itself stops, with no hash and the reason the key is missing", () => {
        const broken = { ...row, belts: null } as unknown as Config;
        const checks: CopiesChecks = {
            sharedLanes: config => sharedLaneRunsOf(config) as never,
            trials: () => null,
        };
        const verdict = withRunMemo(() => verdictWithCopies({ config: broken, windows, window_cycle_ticks: 72, expected_output_items: 288 },
            () => true, true, "Pitch Pickups", quiet, checks));
        const stopped = verdict.lane_check.losses.find(isNotChecked);
        expect(stopped).toBeDefined();
        expect(verdict.judgedConfig()).toEqual({ judged_config_unavailable: "key_threw" });
        // the rows are made on the config the listing reads them with: here the row's own lanes, the check having stopped
        const lanes = checkedLanesOf({ config: row, holds: true, judged: { stopped: stopped! }, window_cycle_ticks: 72, copies_trial: null,
            judged_config: verdict.judgedConfig(), logger: quiet });
        // the lanes the check runs stop as not checked; a plain output lane is checked by the sum of the drops, as it is wherever the check stops
        const run = lanes!.rows.filter(lane_row => lane_row.state.kind !== "rate_fits");
        expect(run.length).toBeGreaterThan(0);
        for (const lane_row of run) expect(lane_row.state).toMatchObject({ kind: "not_checked", reason: { code: "check_stopped" } });
        for (const lane_row of lanes!.rows) {
            expect(lane_row).not.toHaveProperty("judged_config_sha256");
            expect(lane_row.judged_config_unavailable).toBe("key_threw");
        }
    });
});
