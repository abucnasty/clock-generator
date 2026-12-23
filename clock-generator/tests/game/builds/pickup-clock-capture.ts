import { rateDecimal } from "../../../src/config/setpoint-rate";
import fs from "fs";
import path from "path";
import {expect} from "vitest";
import {Config} from "../../../src/config";
import { generateClockAlternatives } from "../../../src/crafting/alternatives";
import {encodeBlueprintFile} from "../../../src/blueprints/serde";
import {BuiltClock} from "../../../src/harness/built-clock";
import { recordInFactorio } from "../../../src/harness/factorio-harness";
import { GeneratedClock } from "../../../src/harness/factorio-harness-checks";
import {recipesMaking} from "../../../src/harness/recording-output";
import {Recording} from "../../../src/verification/recording";
import {FixtureBeltSpeed, speedCapture} from "../helpers/belt-speed-fixtures";
import {withSearchFromEveryStart} from "../helpers/search-switch";
import {composeProbeSource} from "../helpers/probe-source";
import {assertPickupClockHardware} from "./pickup-clock-speed-hardware";
import {judgeBaseline, judgeBaselineOfFinals, RunRecord} from "../helpers/run-judgement";
import {matchCopies} from "../../../src/verification/entity-copies";
import {clockHash, clockToRun, expectedNativeSummary, NativeRunSummary} from "./clock-controls";

/** One lane of a belt tile an inserter picks up from, as a probe read it: its stacks by item and the unique ids of the stacks with their places */
export interface FeedLane {length: number; items: Record<string, number> | never[]; stacks: number; ids: string}
/** The belt tile one belt-fed inserter picks up from, read at steady state and again 20 ticks later (the probe's `feed`) */
export interface FeedRead {x: number; y: number; lanes: FeedLane[]; line_end: {closed: boolean; tiles: number; ends_in?: string}}
export interface ProbeReport {feed?: {at_steady: FeedRead[]; later: FeedRead[]}}

/**
 * The fact a probe's `feed` states about a scaffold: the belt lines the belt-fed inserters pick up from end closed (no loader or chest
 * drains them) and hold the ingredient where the inserters take it, so the supply is backed up in the game, whatever supply the clock was
 * made for. The lanes' stacks are the probe's raw record; they shift as the inserters take hands, so they are not compared.
 */
export function assertFeedBacksUp(report: ProbeReport): void {
    expect(report.feed, "the probe reads the lanes the belt-fed inserters pick up from").toBeDefined();
    const {at_steady, later} = report.feed!;
    expect(at_steady.length).toBeGreaterThan(0);
    expect(later.length).toBe(at_steady.length);
    for (const reads of [at_steady, later]) {
        for (const tile of reads) {
            expect(tile.line_end.closed, `the belt line of tile (${tile.x}, ${tile.y}) ends in ${tile.line_end.ends_in}`).toBe(true);
            expect(tile.lanes.some(lane => lane.stacks > 0), `tile (${tile.x}, ${tile.y}) holds items`).toBe(true);
        }
    }
}

/** The fact a probe's `feed` states about a drained scaffold: the belt lines the belt-fed inserters pick up from end in a loader, and hold the ingredient where the inserters take it, so the supply moves in the game */
export function assertFeedDrains(report: ProbeReport): void {
    expect(report.feed, "the probe reads the lanes the belt-fed inserters pick up from").toBeDefined();
    const {at_steady, later} = report.feed!;
    expect(at_steady.length).toBeGreaterThan(0);
    expect(later.length).toBe(at_steady.length);
    for (const reads of [at_steady, later]) {
        for (const tile of reads) {
            expect(tile.line_end, `the belt line of tile (${tile.x}, ${tile.y})`).toMatchObject({closed: false, ends_in: "turbo-loader"});
            expect(tile.lanes.some(lane => lane.stacks > 0), `tile (${tile.x}, ${tile.y}) holds items`).toBe(true);
        }
    }
}

export interface PickupClockScenario {
    name: string;
    speed: FixtureBeltSpeed;
    backed: boolean;
    config: () => Config | Promise<Config>;
    scaffold: () => string;
    /** The family's controls file (clock-controls.ts), whose entry for the scenario the capture is compared with */
    controls: string;
    /** The id of the alternative to record, in place of the selected one */
    alternative?: string;
    /**
     * The clock the scaffold came with, named to the harness (HarnessOptions.built_clock). Without `keep_built_clock` the
     * generated clock replaces it; with it nothing is generated and the build's own clock is the one recorded.
     */
    built_clock?: BuiltClock;
    keep_built_clock?: boolean;
    /** The identity of the clock the build came with, as its control names it (a build's own clock is no selection to hash) */
    builtClockSha256?: () => string;
    /** The copies of the config the build holds, for a generated clock wired to each (HarnessOptions.copies) */
    copies?: number;
    /** The share of the config's target the build makes, where it holds fewer copies than the config says (1/7 for one copy of seven) */
    share?: number;
    /**
     * A baseline longer than the protocol's minute, with the reason the build needs it (an output that only evens out over a
     * longer stretch); never over RUN_PROTOCOL.maxBaseline
     */
    baseline?: {ticks: number; reason: string};
    /** A probe of its own, in place of pickup-clock-speed-probe.lua: it runs steady.lua with its own disturbances and writes clock-speed.json */
    probe_file?: string;
    /** A Lua file composed in before the probe's own (test-only additions that read the game and change nothing; see composeProbeSource) */
    probe_prelude?: string;
    /**
     * The run starts from the harness's staged start (every inserter of the build placed with the clock in one tick, the machines and
     * containers as the start leaves them), not from a warm-up. The run is the settle, as in the other families, and the recording of
     * the audit follows it: the recorder cannot start at the placement on furnaces that have no recipe yet. The probe is told
     * (`options.staged`, `options.finals`): its final machines are found once they have a recipe (steady.after_finals).
     */
    staged?: boolean;
    /** The staged start is the backpressure start (`staged_start.backpressure`): the part of the build no clock controls fills first, and the lock opens at the clock's first tick */
    backpressure?: boolean;
    /** The clock is the one the generator makes with CLOCK_SEARCH_FROM_EVERY_START on (tests/game/helpers/search-switch.ts); the record, made with it off, does not select it */
    from_every_start?: boolean;
    probe: {family: string; machine_name?: string; ingredients?: readonly [string, string]; output_to_belt?: boolean;
        trace_ticks?: number; stackSize?: number; assemblers?: number; tail?: number;
        /** The car probe's per-tick series (iron-plate-80-car-chest-series-prelude.lua), with the clock's window cycle in ticks */
        series?: {period: number}};
    /** The native setup audit, in place of assertPickupClockHardware (which expects a belt-fed input) */
    assertHardware?: (recording: Recording, config: Config, blueprint: string) => void;
    validateRecording?: (recording: Recording, config: Config) => void;
    /** What the probe wrote besides the run (`clock-speed.json`), for a fact about the build that the run's own summary does not hold */
    validateReport?: (report: ProbeReport) => void;
}

interface Prepared {
    config: Config;
    /** Absent where the build's own clock is recorded */
    clock?: GeneratedClock;
    period: number;
    expected: number;
    generationSeconds: number;
    generationVerdict: string;
    /** The sha256 of the clock's identity (clock-controls.ts); absent from a retained generated-clock.json made before it was kept */
    clockSha256?: string;
    selection?: {id: string; holds: boolean; rate: number; supply: "moving" | "backed_up" | null};
}
const generated = new Map<string, Prepared>();
const quiet = {log() {}, info() {}, warn() {}, error() {}, debug() {}};

/**
 * The game tests' protocol, timed in game ticks (helpers/lua/steady.lua; abucnasty): steady state is the first tick the
 * machines that make the target item have finished target x 60 s over the trailing minute; the baseline is the minute after it
 * (a family may ask for more with a reason, never over 10 minutes); each disturbance lasts until it reduces output and is
 * recovered within 10 minutes of its release. A whole run is never over 15 minutes of game time: one that would be is not recorded.
 */
export const RUN_PROTOCOL = {window: 3600, baseline: 3600, maxBaseline: 36_000, cap: 54_000} as const;
/** Ticks recorded after the run, for the audit of the native build: one minute from the run's end, cut by no clock */
const AUDIT_TICKS = 3600;

async function prepare(scenario: PickupClockScenario): Promise<Prepared> {
    const key = scenario.name;
    const cached = generated.get(key);
    if (cached) return cached;
    const config = await scenario.config();
    const started = performance.now();
    if (scenario.keep_built_clock) {
        const built = scenario.built_clock!;
        const kept = {config, period: built.window_cycle_ticks, expected: rateDecimal(config.setpoint.items_per_second) * built.window_cycle_ticks / 60,
            generationSeconds: 0, generationVerdict: "the build's own clock", clockSha256: scenario.builtClockSha256?.()};
        generated.set(key, kept);
        return kept;
    }
    const alternatives = withSearchFromEveryStart(scenario.from_every_start === true, () => generateClockAlternatives(config, {logger: quiet}));
    const selected = scenario.alternative === undefined ? alternatives.alternatives[alternatives.selected_index]
        : alternatives.alternatives.find(alternative => alternative.id === scenario.alternative);
    if (!selected) throw new Error(`No alternative ${scenario.alternative} for ${scenario.name}`);
    // A generation-only preflight checks the target. Native captures also retain below-target candidates:
    // their output is evidence of a shortfall, rather than a reason to skip the game measurement entirely.
    if (process.env.BELT_CLOCK_GENERATION_ONLY === "1" && process.env.BELT_CLOCK_CALIBRATE !== "1") {
        // the rate is a sum of floating-point rates: 26 steel plates a second came out as 26.000000000000004
        expect(selected.assessment.items_per_second).toBeCloseTo(rateDecimal(config.setpoint.items_per_second), 9);
    }
    const exported = selected.result.subtick ?? selected.result;
    const window_cycle_ticks = selected.result.subtick?.clock.window_cycle_ticks ?? selected.result.simulation_duration.ticks;
    const prepared = {config, period: window_cycle_ticks, expected: rateDecimal(config.setpoint.items_per_second) * window_cycle_ticks / 60,
        clock: {blueprint: encodeBlueprintFile({blueprint: exported.blueprint}), schedule: exported.schedule},
        generationSeconds: (performance.now() - started) / 1000, generationVerdict: selected.verdict, clockSha256: clockHash(exported),
        selection: {id: selected.id, holds: selected.assessment.holds, rate: selected.assessment.items_per_second,
            supply: selected.belt?.kind ?? null}};
    generated.set(key, prepared);
    return prepared;
}

/** What steady.lua writes into the probe's report: the record of the run, which helpers/run-judgement.js judges */
type RunReport = RunRecord;

/** The summary a run is compared with in its controls file: the record judged host-side (helpers/run-judgement.js) */
export function runSummary(run: RunReport, clock: {generationVerdict: string; target: number; period: number}, exact_target = clock.target): NativeRunSummary {
    const {baseline, stock} = judgeBaseline(run, exact_target);
    return {protocol: "trailing-minute", generationVerdict: clock.generationVerdict, target: clock.target, period: clock.period,
        window: run.window, expected: run.expected, steady: run.steady ?? null, baseline,
        // Lua writes an empty table as {}: a run that never reached steady state has no disturbances
        disturbances: (Array.isArray(run.disturbances) ? run.disturbances : []).map(({kind, start, drop, release, recovered}) => ({kind, start,
            ...(drop !== undefined && {drop}), ...(release !== undefined && {release}), ...(recovered !== undefined && {recovered})})),
        stock, result: run.result!, ended: run.ended!};
}

/**
 * The baseline of each copy of a build of several: the final machines the probe counted, put in the copies the build holds as the
 * harness finds them (machines that inserters join, matched to the config one by one; in the order of their lowest machine ids),
 * and each copy's baseline judged by itself against its share of the target. A copy the others starve on a lane they share falls
 * short here even where the build's total does not.
 */
function copyBaselines(run: RunReport, recording: Recording, config: Config, copy_target: number) {
    const unit_of = new Map(recording.machines.map(machine => [machine.id, machine.unit_number]));
    const finals = Array.isArray(run.finals) ? run.finals : [];
    return matchCopies(recording, config).copies.map((match, index) => {
        const units = new Set(Array.from(match.machines.keys()).map(id => unit_of.get(id)));
        const indices = finals.flatMap((final, k) => units.has(final.unit_number) ? [k] : []);
        return {copy: index + 1, finals: indices.map(k => finals[k].unit_number), baseline: judgeBaselineOfFinals(run, copy_target, indices)};
    });
}

/** One run of a clock under the protocol: steady state, the baseline, and each disturbance with its recovery */
export async function capturePickupClockScenario(scenario: PickupClockScenario) {
    const capture = speedCapture(scenario.name);
    try {
        const replay_directory = process.env.BELT_CLOCK_REPLAY_DIR ? path.resolve(process.env.BELT_CLOCK_REPLAY_DIR, scenario.name) : undefined;
        const generation_root = process.env.BELT_CLOCK_GENERATION_DIR;
        const generation_path = generation_root ? path.resolve(generation_root, `${scenario.name}.json`) : undefined;
        const retained_clock = replay_directory ? path.join(replay_directory, "generated-clock.json") : generation_path;
        const prepared: Prepared = retained_clock && fs.existsSync(retained_clock)
            ? JSON.parse(fs.readFileSync(retained_clock, "utf8")) : await prepare(scenario);
        if (generation_path && !fs.existsSync(generation_path)) {
            fs.mkdirSync(path.dirname(generation_path), {recursive: true});
            fs.writeFileSync(generation_path, JSON.stringify(prepared) + "\n");
        }
        fs.writeFileSync(path.join(capture.directory, "generated-clock.json"), JSON.stringify(prepared) + "\n");
        // the summary is compared with the recording of one clock: on another one it says nothing, so no game is started
        const recorded_clock = clockToRun(scenario.controls, scenario.name);
        if (recorded_clock && prepared.clockSha256 && process.env.BELT_CLOCK_CALIBRATE !== "1") {
            expect(prepared.clockSha256, `the clock ${scenario.name} runs is not the one its native summary in ${path.basename(scenario.controls)} was recorded on `
                + "(recorded.clock_sha256): record it again in the game, or say in recorded.carried why the recording still holds").toBe(recorded_clock);
        }
        if (prepared.selection) fs.writeFileSync(path.join(capture.directory, "generation-selection.json"), JSON.stringify(prepared.selection) + "\n");
        if (process.env.BELT_CLOCK_GENERATION_ONLY === "1") return;
        const {config, clock, period} = prepared;
        const input_config = config.inserters.find(inserter => inserter.source.type === "belt" && inserter.sink.type === "machine");
        // a probe of the scenario's own may watch a clock whose inputs come from chests
        if (input_config?.source.type !== "belt" && !scenario.probe_file) throw new Error("Expected one belt-fed clock input");
        const reach = input_config?.source.type === "belt" ? input_config.source.pickup_length ?? 1 : undefined;
        const blueprint = scenario.scaffold();
        fs.writeFileSync(path.join(capture.directory, "scaffold.txt"), blueprint.trim() + "\n");
        const share = scenario.share ?? 1;
        const target = rateDecimal(config.setpoint.items_per_second) * share;
        const expected_per_window = Math.round(target * RUN_PROTOCOL.window / 60 * 1e6) / 1e6;
        const baseline_ticks = scenario.baseline?.ticks ?? RUN_PROTOCOL.baseline;
        if (scenario.baseline && (!scenario.baseline.reason.trim() || baseline_ticks > RUN_PROTOCOL.maxBaseline || baseline_ticks <= RUN_PROTOCOL.baseline)) {
            throw new Error(`${scenario.name}: a longer baseline needs a reason and at most ${RUN_PROTOCOL.maxBaseline} ticks`);
        }
        const recipes = [...recipesMaking(config, config.setpoint.item)];
        // the copies of the config the build holds: those the clock is wired to, or the config's copies times the build's share of them
        const build_copies = scenario.copies ?? Math.round((config.setpoint.copies ?? 1) * share);
        const finals = config.machines.filter(machine => recipes.includes(machine.recipe.name)).length * build_copies;
        const recorded = replay_directory ? undefined
            : await recordInFactorio({factorio: process.env.FACTORIO_PATH!, save: process.env.FACTORIO_HARNESS_SAVE!, config, clock, blueprint, built_clock: scenario.built_clock, copies: scenario.copies,
                out: path.join(capture.directory, "recording.json"), work_dir: path.join(capture.directory, "game"),
                ticks: AUDIT_TICKS, settle_ticks: RUN_PROTOCOL.cap + 1,
                ...(scenario.staged ? {warmup_ticks: 0, staged_start: scenario.backpressure ? {backpressure: {}} : {}} : {record_at_once: true, warmup_ticks: 3600}),
                seed: [], unclocked: false,
                lua: composeProbeSource(scenario.probe_file ?? path.join(__dirname, "pickup-clock-speed-probe.lua"), {
                    ...scenario.probe, window: RUN_PROTOCOL.window, expected: expected_per_window, baseline: baseline_ticks, cap: RUN_PROTOCOL.cap,
                    recipes, item: config.setpoint.item.name, speed: scenario.speed.units / 32, reach,
                    ...(scenario.staged && {staged: true, finals}),
                }, scenario.probe_prelude), game_speed: 1000, watch: false, timeout_seconds: scenario.staged ? 1800 : 900, log() {},
            });
        const recording = recorded ? recorded.recording : JSON.parse(fs.readFileSync(path.join(replay_directory!, "recording.json"), "utf8"));
        // a backpressure start: what the game reported at the opening (the tick, whether the part no clock holds was steady, what the machines held)
        if (recorded && scenario.backpressure) {
            fs.writeFileSync(path.join(capture.directory, "opening.json"), JSON.stringify((recorded.start as {staged?: {backpressure?: unknown}} | undefined)?.staged?.backpressure ?? null, null, 1) + "\n");
        }
        (scenario.assertHardware ?? assertPickupClockHardware)(recording, config, blueprint);
        scenario.validateRecording?.(recording, config);
        const report = JSON.parse(fs.readFileSync(path.join(replay_directory ?? capture.directory, "game/script-output/clock-speed.json"), "utf8"));
        if (reach !== undefined) {
            const source = recording.inserters.find((inserter: {source: {type: string}; sink: {type: string}}) => inserter.source.type === "belt" && inserter.sink.type === "machine")!;
            expect(source.source.pickup_length).toBe(reach);
            expect(report.initial).toMatchObject({speed: scenario.speed.units / 32, reach});
        }
        scenario.validateReport?.(report);
        // a run that asked for the car probe's series keeps it (series.json), with the protocol's own rows at each whole window cycle
        if (report.series) {
            fs.writeFileSync(path.join(capture.directory, "series.json"),
                JSON.stringify({...report.series, protocol_cycles: report.protocol.series.cycles, marks: report.protocol.series.marks, events: report.events}) + "\n");
        }
        const run = report.protocol as RunReport;
        expect(run.error, "the probe failed in the game").toBeUndefined();
        expect(run.result, "the run did not end before the recording: over the cap").toBeDefined();
        // the machines the probe counted are the config's that make the target item, in every copy
        expect(Array.isArray(run.finals) ? run.finals : [], "the final machines the probe counts").toHaveLength(finals);
        const summary = runSummary(run, {generationVerdict: prepared.generationVerdict, target: Math.round(target * 1e6) / 1e6, period}, target);
        fs.writeFileSync(path.join(capture.directory, "summary.json"), JSON.stringify(summary) + "\n");
        // a build of several copies: each copy's baseline, judged by itself, kept before it is asserted
        const per_copy = build_copies > 1 ? copyBaselines(run, recording, config, target / build_copies) : [];
        if (build_copies > 1) fs.writeFileSync(path.join(capture.directory, "per-copy.json"), JSON.stringify(per_copy) + "\n");
        if (process.env.BELT_CLOCK_CALIBRATE !== "1") {
            expect(summary).toEqual(expectedNativeSummary(scenario.controls, scenario.name));
        }
        if (build_copies > 1) {
            expect(per_copy.map(copy => copy.finals.length), `each of the ${build_copies} copies has ${finals / build_copies} final machines of its own`)
                .toEqual(Array.from({length: build_copies}, () => finals / build_copies));
            expect(per_copy.filter(copy => !copy.baseline?.meets), `every one of the ${build_copies} copies makes its share (${target / build_copies} a second) over the baseline's whole clock cycles`)
                .toEqual([]);
        }
    } finally {capture.cleanup();}
}
