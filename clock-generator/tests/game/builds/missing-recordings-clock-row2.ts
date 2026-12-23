import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect } from "vitest";
import type { SerializableClockWindows } from "../../../src/crafting/clock";
import { HarnessSession } from "../../../src/harness/factorio-harness";
import { type HarnessOptions } from "../../../src/harness/factorio-harness-checks";
import { composeProbeSource } from "../helpers/probe-source";
import { runHolds } from "../helpers/run-judgement";
import { runSummary } from "./pickup-clock-capture";

export const ROW2 = "stone-brick-half-drill-belt";
const TRIAL = 900;
const SATURATION_CAP = 1200;
const FILL_WINDOW = 1200;
const FILL_CAP = FILL_WINDOW * 2;
const TOTAL_CAP = 54_000;
const MINUTE = 3600;
const SAVE_RESERVE = 1000;

export function row2ProtocolTiming(period: number) {
    const same_phase_lookback = period * Math.max(1, Math.floor(MINUTE / period));
    const steady_bound = Math.max(8000, MINUTE + same_phase_lookback + period);
    const recover_bound = 6000;
    const drop_bound = 4000;
    // One period covers up to period - 1 ticks of tail alignment and the strict Lua cap.
    const cap = steady_bound + 2 * MINUTE + 2 * (drop_bound + recover_bound) + period;
    return {steadyBound: steady_bound, recoverBound: recover_bound, dropBound: drop_bound, cap};
}

export interface ArmTick {
    held: number;
    x: number;
    y: number;
    enabled: boolean;
    signal: number;
    pickup: number;
    drop: number;
}

export interface Row2Tick {
    t: number;
    phase: number;
    stone: ArmTick;
    brick: ArmTick;
    stock: number;
    terminal: number;
    placed: number;
    products: number;
    input: number;
    output: number;
    crafting: number;
    recipe: "stone-brick" | false;
    chest_full: boolean;
    drill_active: boolean;
    drill_refused: boolean;
    mining: number;
    bonus: number;
    powered: boolean;
    furnace_full: boolean;
}

/**
 * The record's known difference, accepted by abucnasty as for the iron plate car chest clocks: after the output block the output
 * stock settles at a lower, steady level. It is bound to the record's clock, so a moved record does not inherit it. Every other
 * rule of the run is still asserted, and the stock after the tail must still settle flat and above zero.
 */
export const ROW2_STOCK_STEP = {
    clock: "4d18b884c3fe56e608cba80aa61b2c2b6764e081b9992c95c0d86cb13a038453",
    stock_guard: "Accepted as a known difference: the output block leaves a permanent step of -5 bricks in the furnace's output stock. "
        + "The clock brings exactly 48 stone a cycle (no stone headroom). The step is the 3 bricks the stuck output arm did not take, less the 8 bricks of stone "
        + "(16 stone) the stone arm did not take while the furnace stood full, and the stock never reaches 0, so nothing rebuilds it. The simulator predicts the "
        + "same level tick for tick (diagnosis-1). After the step the stock's lowest is 1 against the baseline's 6: a second block "
        + "could starve the output. Net output, steady state and every recovery hold",
} as const;

interface Row2Identity {
    clock: string;
    generationVerdict: string;
    target: number;
    period: number;
    counted: number;
    windows: SerializableClockWindows;
    planned: {stone: number; brick: number};
}

interface Row2Report {
    game_version: string;
    opening: {tick: number; standing: boolean; stone_arm: number; output_arm: number; drill: number; furnace: number};
    trace: Row2Tick[];
    cut: {cleared: number; start_status: number; release_status: number};
    block: {initial: number; prefilled: number; cleared: number};
    protocol: Parameters<typeof runSummary>[0];
    ended: number;
    played_save: {name: string; tick: number; run_tick: number};
}

const windowEnabled = (phase: number, windows: readonly {start: number; end: number}[]) =>
    windows.some(window => phase >= window.start && phase <= window.end);

function phaseOf(value: number, period: number) {
    return ((value - 1) % period + period) % period;
}

export function judgeArmTrace(trace: readonly Row2Tick[], name: "stone" | "brick",
    windows: readonly {start: number; end: number}[], period: number) {
    const rows = trace.slice(3);
    const moves = (before: ArmTick, after: ArmTick) => before.x !== after.x || before.y !== after.y;
    // Combinator output and the effective inserter enable are observed separately. Look for a fixed delay on every
    // edge. The clock value is one-based, and the receiver can see the output from the prior clock update.
    const from_clock = [0, 1, 2].find(delay => rows.every((row, k) =>
        (row[name].signal > 0) === windowEnabled(phaseOf(trace[k + 3 - delay].phase, period), windows)));
    const from_wire = [0, 1].find(delay => rows.every((row, k) => row[name].enabled === (trace[k + 3 - delay][name].signal > 0)));
    const open = rows.filter(row => row[name].enabled).length;
    const disabled_pickups = rows.filter((row, k) => row[name].pickup > 0 && !row[name].enabled && !trace[k + 2][name].enabled);
    const disabled_starts = rows.filter((row, k) => {
        const hand = row[name], before = trace[k + 2][name], earlier = trace[k + 1][name];
        // The return after a drop that emptied the hand finishes a swing committed in the window (the pickup is checked above)
        const returns = before.drop > 0 && before.held === 0;
        return !hand.enabled && !before.enabled && !earlier.enabled && !moves(earlier, before) && moves(before, hand) && !returns;
    });
    return {fromClock: from_clock, fromWire: from_wire, open, closed: rows.length - open,
        disabledPickups: disabled_pickups.map(row => row.t), disabledStarts: disabled_starts.map(row => row.t),
        holds: from_clock !== undefined && from_wire !== undefined && open > 0 && open < rows.length
            && disabled_pickups.length === 0 && disabled_starts.length === 0};
}

export function judgeRow2(report: Row2Report, identity: Row2Identity) {
    const {trace, protocol} = report;
    const {period, target, windows, planned} = identity;
    const {steadyBound, recoverBound} = row2ProtocolTiming(period);
    const summary = runSummary(protocol, identity);
    const [cut, block] = summary.disturbances;
    const from = (tick: number | undefined) => tick === undefined ? undefined : trace[tick];
    const between = (start: number | undefined, end: number | undefined) => start === undefined || end === undefined
        ? [] : trace.slice(start + 1, end + 1);
    const cut_rows = between(cut?.start, cut?.release);
    const refill = between(cut?.release, cut?.recovered);
    const placed = refill.find(row => row.placed > 0);
    const arrived = refill.find(row => row.terminal > 0 || row.stone.pickup > 0);
    const picked = refill.find(row => row.stone.pickup > 0);
    const fed = refill.find(row => row.stone.drop > 0);
    const block_rows = between(block?.start, block?.drop);
    const full = block_rows.some((row, k) => k > 0 && row.furnace_full && row.chest_full
        && row.output === 100 && row.products === block_rows[k - 1].products);
    const restarted = between(block?.release, report.ended).some(row => row.placed > 0);
    const arm_checks = {
        stone: judgeArmTrace(trace, "stone", windows["inserter:1"] ?? [], period),
        brick: judgeArmTrace(trace, "brick", windows["inserter:2"] ?? [], period),
    };
    // Every machine and arm repeats; the drill and its lane are unclocked supply and stay out (answer 141).
    const stateOf = (row: Row2Tick) => JSON.stringify([row.input, row.output,
        row.stone.held, row.stone.x, row.stone.y, row.brick.held, row.brick.x, row.brick.y,
        row.crafting.toFixed(8)]);
    const steady_phase = from(summary.steady ?? undefined)?.phase ?? 1;
    const phase_rows = trace.filter(row => row.phase > 0 && phaseOf(row.phase, period) === phaseOf(steady_phase, period));
    const repeat = phase_rows.find((row, i) => i > 0 && row.t <= 13 * period
        && row.t <= (cut?.start ?? 0) && row.t - phase_rows[i - 1].t === period && stateOf(row) === stateOf(phase_rows[i - 1]));
    const cycles = phase_rows.flatMap((end, index) => {
        const start = phase_rows[index - 1];
        if (!start || end.t - start.t !== period) return [];
        const rows = between(start.t, end.t);
        const hands = (name: "stone" | "brick") => ({
            pickup: rows.reduce((sum, row) => sum + row[name].pickup, 0),
            drop: rows.reduce((sum, row) => sum + row[name].drop, 0),
            held_change: end[name].held - start[name].held,
        });
        const stone = hands("stone"), brick = hands("brick");
        const net = end.products - start.products - (end.output - start.output);
        const judged = (repeat !== undefined && end.t >= repeat.t && end.t <= (cut?.start ?? 0))
            || (start.t >= (protocol.tail?.from ?? Infinity));
        const matches = (arm: typeof stone, amount: number) => arm.drop === amount && arm.pickup === amount + arm.held_change;
        return [{from: start.t, to: end.t, net, stone, brick, judged,
            placements: rows.reduce((sum, row) => sum + row.placed, 0),
            refusals: rows.filter(row => row.drill_refused).length,
            work: rows.filter((row, i) => row.mining !== (i ? rows[i - 1] : start).mining).length,
            holds: net >= target * period / 60 && matches(stone, planned.stone) && matches(brick, planned.brick)}];
    });
    const baseline_cycles = cycles.filter(cycle => cycle.judged && cycle.from >= (summary.steady ?? Infinity) && cycle.to <= (cut?.start ?? 0));
    const tail_cycles = cycles.filter(cycle => cycle.from >= (protocol.tail?.from ?? Infinity));
    const cut_held = report.cut.cleared > 0 && cut_rows.length > 0
        && cut_rows.every(row => !row.drill_active && row.stock === 0 && row.placed === 0)
        && cut_rows.some(row => row.input === 0 && row.stone.pickup === 0 && row.stone.enabled)
        && placed !== undefined && arrived !== undefined && picked !== undefined && fed !== undefined
        && placed.t <= arrived.t && arrived.t <= picked.t && picked.t <= fed.t;
    const ordered = cut?.kind === "cut stone" && block?.kind === "block" && cut.recovered === block.start
        && [cut, block].every(loss => loss.drop !== undefined && loss.release === loss.drop && loss.recovered !== undefined
            && loss.start < loss.drop && loss.release < loss.recovered && loss.recovered - loss.release <= recoverBound);
    // The record's accepted stock step: the stock guard gives way to a settled, flat level above zero; nothing else does
    const known_differences = identity.clock === ROW2_STOCK_STEP.clock ? {stock_guard: ROW2_STOCK_STEP.stock_guard} : undefined;
    const settled = summary.stock?.after?.settled;
    // the tail's own readings must not fall either: at the record's period its second half holds one reading
    const tail_stock = summary.stock?.after?.stock ?? [];
    const tail_flat = tail_stock.length > 0 && tail_stock[tail_stock.length - 1] >= tail_stock[0];
    const stock_holds = known_differences
        ? runHolds({...summary, stock: null}) && settled != null && !settled.falling && settled.lowest > 0 && tail_flat
        : runHolds(summary);
    const holds = stock_holds && !protocol.error && ordered && period > 0 && identity.counted % period === 0
        && summary.steady !== null && summary.steady <= steadyBound && summary.baseline?.ticks === MINUTE && protocol.tail?.ticks === MINUTE
        && trace.length === report.ended + 1 && trace.every((row, tick) => row.t === tick && row.powered)
        && trace.some(row => row.recipe === "stone-brick") && from(0)?.input === 0
        && cut_held && full && restarted && report.block.prefilled > 0
        && report.block.cleared >= 0 && arm_checks.stone.holds && arm_checks.brick.holds
        && repeat !== undefined && baseline_cycles.length > 0 && tail_cycles.length > 0
        && cycles.filter(cycle => cycle.judged).every(cycle => cycle.holds);
    return {holds, summary, knownDifferences: known_differences, cutHeld: cut_held, full, restarted, repeat: repeat?.t, armChecks: arm_checks, cycles,
        refill: {placed: placed?.t, arrived: arrived?.t, picked: picked?.t, fed: fed?.t}};
}

export async function captureRow2(directory: string, options: HarnessOptions, scheduled: number[], identity: Row2Identity) {
    expect(scheduled).toEqual([1, 2]);
    const timing = row2ProtocolTiming(identity.period);
    const {cap} = timing;
    // The empty furnace has no recipe when the lock opens. Let the probe finish before extracting recorder tracks.
    const settle_ticks = cap + 1;
    expect(TRIAL + SATURATION_CAP + FILL_CAP + settle_ticks + MINUTE + SAVE_RESERVE).toBeLessThanOrEqual(TOTAL_CAP);
    const capture_options = {
        ...options, ticks: MINUTE, settle_ticks,
        staged_start: {trial_build_ticks: TRIAL, saturation_cap_ticks: SATURATION_CAP,
            backpressure: {window_ticks: FILL_WINDOW, cap_ticks: FILL_CAP}},
        lua: composeProbeSource(path.join(__dirname, "missing-recordings-clock-row2.lua"), timing),
    };
    const session = await HarnessSession.start(capture_options);
    const write = (file: string, contents: unknown) => fs.writeFileSync(path.join(directory, file), JSON.stringify(contents, null, 2) + "\n");
    try {
        // The trial build and all later stages use the player force on this session's own copy of the save.
        const mining_bonus = await session["command"]("/sc local force = game.forces.player; "
            + "force.mining_drill_productivity_bonus = 0; rcon.print(force.mining_drill_productivity_bonus)");
        expect(mining_bonus.trim(), "player force mining productivity before the trial build").toBe("0");
        const {build, start, recording} = await session.record(capture_options);
        const report = JSON.parse(fs.readFileSync(path.join(options.work_dir!, "script-output", "row2-clock.json"), "utf8")) as Row2Report;
        const staged = start.staged as {
            backpressure: {tick: number; ended: string; machines: {input: number; output: number; products_finished: number}[];
                inserters: {config_id: number; windowed: boolean; held: number}[]};
        };
        const saturation = build.saturation as {started_tick: number; saturated_tick: number;
            lanes: {belt: number; lane: number; full_since: number; in_use: boolean}[]};
        const wiring = start.clock as {wired: Record<string, {inserter: number; unit_number: number}>};
        const opening = staged.backpressure;
        write("opening.json", {harness: opening, saturation, observed: report.opening, wiring});
        const judged = judgeRow2(report, identity);
        const total = TRIAL + (recording.start_game_tick - saturation.started_tick) + recording.sample_count;
        const save = path.join(options.work_dir!, "saves", "row2-end.zip");
        const zip = fs.readFileSync(save);
        execFileSync("unzip", ["-tq", save], {stdio: "ignore"});
        fs.writeFileSync(path.join(directory, "row2-end.zip"), zip);
        const played = {...report.played_save, sha256: createHash("sha256").update(zip).digest("hex")};
        write("verdict.json", {case: ROW2, job: "config-STONE_BRICK_HALF_DRILL_BELT", ...identity, ...judged,
            game_version: report.game_version, total_ticks: total, cap: TOTAL_CAP, played});
        write("summary.json", judged.summary);
        write("controls-entry.json", {case: ROW2, clock: identity.clock, period: identity.period, native: judged.summary,
            game_version: report.game_version, ...(judged.knownDifferences && {known_differences: judged.knownDifferences})});
        expect(report.game_version).toBe("2.1.24");
        expect(total + SAVE_RESERVE).toBeLessThanOrEqual(TOTAL_CAP);
        expect(report.ended).toBeLessThan(cap);
        expect(opening).toMatchObject({tick: report.opening.tick, ended: "steady"});
        expect(opening.machines).toEqual([expect.objectContaining({input: 0, output: 0, products_finished: 0})]);
        expect(opening.inserters.filter(arm => arm.windowed).map(arm => [arm.config_id, arm.held]).sort()).toEqual([[1, 0], [2, 0]]);
        expect(Object.values(wiring.wired)).toEqual(expect.arrayContaining([
            expect.objectContaining({inserter: 1, unit_number: report.opening.stone_arm}),
            expect.objectContaining({inserter: 2, unit_number: report.opening.output_arm}),
        ]));
        expect(report.opening.standing).toBe(true);
        expect(played).toMatchObject({name: "row2-end.zip", tick: opening.tick + report.ended, run_tick: report.ended});
        expect(recording.start_game_tick, "the recorder started after the run's save request").toBeGreaterThanOrEqual(played.tick);
        expect(recording.start_game_tick, "the recorder started by the next tick").toBeLessThanOrEqual(played.tick + 1);
        expect(recording.sample_count).toBe(MINUTE);
        expect(judged.holds, "the selected clock held through both native disturbances").toBe(true);
        return judged.summary;
    } finally {
        await session.close(false);
    }
}
