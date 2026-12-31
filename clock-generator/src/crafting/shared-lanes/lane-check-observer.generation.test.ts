import { createRequire } from "module";
import path from "path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { type ClockAlternativesResult } from "../alternatives/alternatives-types";
import { loadConfigFromFile, parseConfig } from "../../config/loader";
import { readFileSync } from "fs";
import { config_paths } from "../../config/config-paths";
import type { Config } from "../../config/schema";
import type { MakerLogEvent } from "../run-log/maker-log";
import type { LaneCheckEvent } from "./lane-check-observer";
import type { JudgedConfigHash, JudgedConfigInput } from "./judged-config-hash";
import type { ClockOnCopies } from "./copies-verdict";
import { openNativeSession } from "../../node";
import { localFeedsOf } from "./checked-lanes-types";
import { watchNativeTicks } from "../../../tests/core/core-backend";

// the generation tests run the engine from dist/ (vitest.config.ts): the checks are watched on the modules the engine calls
const dist = path.join(__dirname, "..", "..", "..", "dist", "crafting");
const load = createRequire(__filename);
const copies = load(path.join(dist, "shared-lanes", "copies-verdict.js"));
const hashing = load(path.join(dist, "shared-lanes", "judged-config-hash.js"));
const lanes = load(path.join(dist, "shared-lanes", "shared-lane-verdict.js"));
const { windowKey } = load(path.join(dist, "installation", "index.js"));
const { RunMemo } = load(path.join(dist, "plan", "run-memo.js"));

const quiet = { log() {}, info() {}, warn() {}, error() {}, debug() {} };

/** A generation in a native session of its own (no proof another generation cached), with the ticks the native job ran */
function fresh<T>(work: () => T): { value: T; native_ticks: number } {
    const close = openNativeSession();
    const watch = watchNativeTicks();
    try {
        const value = work();
        return { value, native_ticks: watch.ticks() };
    } finally {
        watch.close();
        close();
    }
}

/** One check of the copies a site made: the clock it passed, and the hash `judgedConfigHashOf` gives of what it passed */
interface SiteCall { label: string; clock_id: string; windows: unknown; hash: JudgedConfigHash; published: JudgedConfigHash }
/** One hash a site made without a check (a clock not run with the copies): what it passed */
interface HashCall { input: JudgedConfigInput; hash: JudgedConfigHash }

/** A generation of `config` with an observer, every check of the copies and every hash made without one recorded, and the maker log's ticks */
function observed(config: Config, onLaneCheck?: (event: LaneCheckEvent) => void, logger = quiet) {
    const events: LaneCheckEvent[] = [];
    const sites: SiteCall[] = [];
    const hashes: HashCall[] = [];
    const log: MakerLogEvent[] = [];
    const verdict = copies.verdictWithCopies;
    const hash_of = hashing.judgedConfigHashOf;
    const checks = vi.spyOn(copies, "verdictWithCopies").mockImplementation((...args: unknown[]) => {
        const clock = args[0] as ClockOnCopies;
        const hash = hash_of({ config: clock.config, windows: clock.windows, window_cycle: clock.window_cycle_ticks, feeders: copies.buildFeeders() });
        const made = verdict(...args);
        sites.push({ label: args[3] as string, clock_id: windowKey(clock.windows, clock.window_cycle_ticks), windows: clock.windows, hash, published: made.judgedConfig() });
        return made;
    });
    const made_hashes = vi.spyOn(hashing, "judgedConfigHashOf").mockImplementation((input: unknown) => {
        const hash = hash_of(input);
        hashes.push({ input: input as JudgedConfigInput, hash });
        return hash;
    });
    const judged = vi.spyOn(lanes, "judgeSharedLanes");
    // the checks the run memo answers: the hash of each key it already kept when asked
    const memo_hits: string[] = [];
    const memo_check = RunMemo.prototype.sharedLaneCheck;
    const memo = vi.spyOn(RunMemo.prototype, "sharedLaneCheck").mockImplementation(function (this: { shared_lane_checks: Map<string, unknown> }, ...args: unknown[]) {
        if (this.shared_lane_checks.has(args[0] as string)) memo_hits.push(hashing.judgedConfigHashOfKey({ key: args[0] }).judged_config_sha256);
        return memo_check.apply(this, args);
    });
    let run: { value: ClockAlternativesResult; native_ticks: number };
    try {
        run = fresh(() => generateClockAlternatives(config, { logger, makerLog: event => { log.push(event); },
            onLaneCheck: onLaneCheck ?? (event => { events.push(event); }) }));
    } finally {
        checks.mockRestore();
        made_hashes.mockRestore();
        memo.mockRestore();
    }
    const judge_calls = judged.mock.calls.length;
    judged.mockRestore();
    return { generated: run.value, native_ticks: run.native_ticks, events, sites, hashes, judge_calls, memo_hits, ticks: log.filter(event => event.event === "ticks") };
}

/** A generation with no observer: the result and the maker log's ticks */
function plain(config: Config) {
    const log: MakerLogEvent[] = [];
    const run = fresh(() => generateClockAlternatives(config, { logger: quiet, makerLog: event => { log.push(event); } }));
    return { generated: run.value, native_ticks: run.native_ticks, ticks: log.filter(event => event.event === "ticks") };
}

/** The result as a value: the same with and without an observer */
const valueOf = (generated: ClockAlternativesResult) => JSON.parse(JSON.stringify(generated));

// automation science 120 with foundries: 9 copies on one feed belt. The clocks of the main makers, one not run with the copies
// (its swings), and Coordinated Sources' own check of its candidates (an internal check) judge the same lanes
describe("the checks of the lanes the copies share, watched on automation science 120", () => {
    let config: Config;
    let without: ReturnType<typeof plain>;
    let watched: ReturnType<typeof observed>;
    beforeAll(async () => {
        const sample = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER);
        // the build reaches 0 wakeups without Coordinated Sources, which runs then only where the build asks for it
        config = { ...sample, overrides: { ...sample.overrides, search_for_fewer_wake_ups: true } };
        without = plain(config);
        watched = observed(config);
    });

    it("leave the result and the simulated ticks as they are without an observer", () => {
        expect(watched.events.length).toBeGreaterThan(0);
        expect(watched.ticks).toEqual(without.ticks);
        expect(without.native_ticks).toBeGreaterThan(1_000_000);
        expect(watched.native_ticks).toBe(without.native_ticks);
        expect(valueOf(watched.generated)).toEqual(valueOf(without.generated));
    });

    it("leave the feeds of each copy to the result, as the page reads them from the config", () => {
        expect(watched.generated.local_feeds).toHaveLength(2);
        expect(watched.generated.local_feeds).toEqual(localFeedsOf(config));
    });

    it("give one event a check at the main site, the hash of the inputs the site passed", () => {
        const main = watched.events.filter(event => event.scope === "main" && event.rows.some(row => row.status !== "not_run"));
        expect(main.length).toBeGreaterThan(0);
        const judged = watched.generated.alternatives.filter(it => it.checked_lanes?.rows.some(row => row.status !== "not_run"));
        expect(judged.length).toBeGreaterThan(0);
        // a clock that a step tried under the id of a listed one and did not keep has an event too, so the hash names the event
        for (const alternative of judged) {
            const rows = alternative.checked_lanes!.rows.map(row => row.judged_config_sha256);
            const event = main.find(it => it.clock_id === alternative.id && it.judged_config_sha256 === rows[0])!;
            expect(event, alternative.id).toBeDefined();
            const passed = watched.sites.filter(site => JSON.stringify(site.windows) === JSON.stringify(alternative.result.clock_windows));
            expect(passed.map(site => site.hash.judged_config_sha256), alternative.id).toContain(event.judged_config_sha256);
            for (const row of event.rows) expect(row.judged_config_sha256).toBe(event.judged_config_sha256);
            // the rows of the result are the event's
            expect(rows).toEqual(event.rows.map(row => row.judged_config_sha256));
        }
        // every check of the copies publishes the hash its inputs give, from the run memo's key or from the key helper alike
        for (const site of watched.sites) expect(site.published).toEqual(site.hash);
    });

    it("give the rows of a clock not run with the copies the hash of what its check would have been given", () => {
        const not_run = watched.events.filter(event => event.scope === "main" && event.rows.length > 0 && event.rows.every(row => row.status === "not_run"));
        expect(not_run.length).toBeGreaterThan(0);
        for (const event of not_run) {
            const alternative = watched.generated.alternatives.find(it => it.id === event.clock_id)!;
            const made = watched.hashes.filter(call => JSON.stringify(call.input.windows) === JSON.stringify(alternative.result.clock_windows)
                && call.hash.judged_config_sha256 === event.judged_config_sha256);
            expect(made.length, event.clock_id).toBeGreaterThan(0);
            // what the check would have been given: the config with the clock's own output swings, its windows and window cycle
            for (const call of made) {
                expect(call.input.config.overrides?.terminal_swing_count).toBe(alternative.result.used_terminal_swing_count);
                expect(call.input.window_cycle).toEqual(alternative.result.subtick?.clock.window_cycle_ticks ?? alternative.result.simulation_duration.ticks);
            }
            // no check of the copies ran on it
            expect(watched.sites.some(site => JSON.stringify(site.windows) === JSON.stringify(alternative.result.clock_windows))).toBe(false);
        }
    });

    it("give one event a check inside Coordinated Sources (internal), the hash of the inputs it passed", () => {
        const internal = watched.events.filter(event => event.scope === "internal");
        expect(internal.length).toBeGreaterThan(0);
        for (const event of internal) {
            expect(event.maker).toBe("Coordinated Sources");
            expect(watched.sites.filter(site => site.label === "Coordinated Sources" && site.clock_id === event.clock_id)
                .map(site => site.hash.judged_config_sha256)).toContain(event.judged_config_sha256);
        }
    });

    it("are not changed by an observer that throws, and the error is logged", () => {
        const errors: string[] = [];
        const thrown = observed(config, () => { throw new Error("the observer broke"); }, { ...quiet, error: (...messages: unknown[]) => { errors.push(String(messages[0])); } });
        expect(valueOf(thrown.generated)).toEqual(valueOf(without.generated));
        expect(thrown.ticks).toEqual(without.ticks);
        expect(thrown.native_ticks).toBe(without.native_ticks);
        expect(errors.some(message => message.includes("the observer broke"))).toBe(true);
    });
});

// iron gear wheels, one copy: no lane is shared, so every listing's checked lanes are none
describe("the checks of a build of one copy, watched", () => {
    it("give each listing an event that it has no row, with the hash of what the check was given", async () => {
        const config = await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK);
        const watched = observed(config);
        const main = watched.events.filter(event => event.scope === "main");
        expect(main.length).toBeGreaterThan(0);
        for (const event of main) {
            expect([event.outcome, event.null_reason, event.rows]).toEqual(["null", "single_copy_no_shared_lanes", []]);
            expect(event.judged_config_sha256).toMatch(/^[0-9a-f]{64}$/);
            const alternative = watched.generated.alternatives.find(it => it.id === event.clock_id);
            if (alternative === undefined) continue;
            expect(alternative.checked_lanes).toBeUndefined();
            const passed = [...watched.sites.filter(site => JSON.stringify(site.windows) === JSON.stringify(alternative.result.clock_windows)).map(site => site.hash),
                ...watched.hashes.filter(call => JSON.stringify(call.input.windows) === JSON.stringify(alternative.result.clock_windows)).map(call => call.hash)];
            expect(passed.map(hash => hash.judged_config_sha256)).toContain(event.judged_config_sha256);
        }
    });
});

// the iron plate car build at the 80.78/s its Sidecar export suggests (iron-plate-80-car-chest-clock.generation.test.ts), its output belt
// written as output lines and 5 output swings forced: the clock is 356.524 ticks, listed rounded to 356 and not tried on its own window cycle, so its
// output lines are not judged and it has no checked lanes (alternatives.ts, `judged_listing`)
describe("a rounded clock whose output lines are not judged, watched", () => {
    it("gives an event that it has no row, for that reason, with the hash of what its check would have been given", async () => {
        const sample = JSON.parse(readFileSync(config_paths.IRON_PLATE_80_CAR_CHEST, "utf8"));
        const lines = JSON.parse(readFileSync(path.join(__dirname, "..", "..", "entities", "belt", "join", "fixtures", "converted-output-lines", "iron-plate-80-car-chest.json"), "utf8"));
        const { output_belt: _output_belt, ...without } = sample;
        const config = await parseConfig(JSON.stringify({ ...without, setpoint: { ...sample.setpoint, items_per_second: 80.78 }, output_lines: lines,
            overrides: { ...sample.overrides, terminal_swing_count: 5 } }));
        const watched = observed(config);
        const five = watched.generated.alternatives.find(alternative => alternative.maker === "planned-belt-slack")!;
        expect(five.rounded).toMatchObject({ window_cycle_ticks: 356, tried_on_its_window_cycle: false });
        expect(five.checked_lanes).toBeUndefined();
        const events = watched.events.filter(event => event.null_reason === "unjudged_rounded_output_lines" && event.clock_id === five.id);
        expect(events.map(event => [event.scope, event.clock_id, event.maker, event.outcome, event.rows])).toEqual([["main", five.id, "planned-belt-slack", "null", []]]);
        // what its check would have been given: the clock's windows, the config with its own output swings, on the exact window cycle
        const made = watched.hashes.filter(call => JSON.stringify(call.input.windows) === JSON.stringify(five.result.clock_windows));
        expect(made.length).toBeGreaterThan(0);
        expect(made.map(call => call.hash.judged_config_sha256)).toContain(events[0].judged_config_sha256);
        for (const call of made) expect(call.input.config.overrides?.terminal_swing_count).toBe(five.result.used_terminal_swing_count);
    });
});
