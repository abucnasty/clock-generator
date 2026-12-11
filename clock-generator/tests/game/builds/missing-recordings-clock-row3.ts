import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect } from "vitest";
import { HarnessSession, type HarnessOptions } from "../../../src/harness/factorio-harness";
import { composeProbeSource } from "../helpers/probe-source";
import { judgeAfterLoss, runHolds } from "../helpers/run-judgement";
import { runSummary } from "./pickup-clock-capture";

export const ROW3 = "electronic-circuit-2-front-straight-end";
const TRIAL = 900;
const SATURATION_CAP = 1200;
const FILL_WINDOW = 1200;
const FILL_CAP = 2 * FILL_WINDOW;
const POST_OPEN_CAP = 49_000;
const RECORD_TICKS = POST_OPEN_CAP + 1;
const TOTAL_CAP = 54_000;
const MINUTE = 3600;

interface Row3Run {
    game_version: string;
    ended: number;
    opening: {
        tick: number; shape: string; mirrored: boolean; standing: boolean; surface: string;
        belt: {unit: number; x: number; y: number}; arm: number; centre: {x: number; y: number};
        lanes: {length: number; stacks: unknown[]}[];
    };
    played_save: {name: string; tick: number; baseline_tick: number};
    drops: {tick: number; arm: string; count: number}[];
    supply: {minimum: number[]};
    stages: {offset: number; protocol: Parameters<typeof runSummary>[0]}[];
}

export async function captureRow3(
    directory: string, options: HarnessOptions, scheduled: number[],
    identity: { clock: string; generationVerdict: string; target: number; period: number },
) {
    expect(scheduled).toContain(1);
    expect(TRIAL + SATURATION_CAP + FILL_CAP + RECORD_TICKS).toBeLessThan(TOTAL_CAP);
    const captureOptions = {
        ...options,
        ticks: RECORD_TICKS,
        staged_start: {
            trial_build_ticks: TRIAL, saturation_cap_ticks: SATURATION_CAP,
            backpressure: {window_ticks: FILL_WINDOW, cap_ticks: FILL_CAP},
        },
        lua: composeProbeSource(path.join(__dirname, "missing-recordings-clock-row3.lua"), {
            cap: POST_OPEN_CAP, ticks: RECORD_TICKS, item: "electronic-circuit", recipes: ["electronic-circuit"],
        }),
    };
    // Both captures are live. The harness cache only restores a recording and cannot recreate a played server save.
    const session = await HarnessSession.start(captureOptions);
    try {
        const { build, start, recording } = await session.record(captureOptions);
        const read = path.join(options.work_dir!, "script-output", "row3-clock.json");
        const report = JSON.parse(fs.readFileSync(read, "utf8")) as Row3Run;
        const staged = start.staged as {
            backpressure: {tick: number; ended: string; machines: {input: number; output: number; products_finished: number}[];
                inserters: {config_id: number; windowed: boolean; held: number}[]};
        };
        const saturation = build.saturation as {started_tick: number; saturated_tick: number;
            lane_log: {belt: number; lane: number; full_since: number; in_use: boolean}[]};
        const wiring = start.clock as {wired: Record<string, {inserter: number; unit_number: number}>};
        const opening = staged.backpressure;
        const total = TRIAL + (opening.tick - saturation.started_tick) + recording.sample_count;
        const lossNames = ["block", "cut copper-cable"];
        const stages = report.stages.map(({offset, protocol}, index) => {
            const summary = runSummary(protocol, identity);
            const finals = Array.isArray(protocol.finals) ? protocol.finals : [];
            const rows = Array.isArray(protocol.series?.cycles) ? protocol.series.cycles : [];
            const from = summary.steady ?? Infinity;
            const baseline = judgeAfterLoss(finals, rows.filter(row => row.t >= from && row.t <= from + MINUTE), [0], 2, MINUTE);
            const recovery = judgeAfterLoss(finals, rows.filter(row => row.t >= (protocol.tail?.from ?? Infinity)), [0], 2, MINUTE);
            const loss = summary.disturbances[0];
            const holds = runHolds(summary) && !protocol.error && finals.length === 1 && summary.steady !== null
                && summary.steady <= 36_000 && summary.baseline?.ticks === MINUTE && loss?.kind === lossNames[index]
                && loss.drop !== undefined && loss.release !== undefined && loss.recovered !== undefined
                && loss.start < loss.drop && loss.drop <= loss.release && loss.release < loss.recovered
                && baseline.cycles.length > 0 && baseline.short.length === 0
                && recovery.cycles.length > 0 && recovery.short.length === 0;
            return {offset, summary, baseline, recovery, holds};
        });
        fs.writeFileSync(path.join(directory, "opening.json"), JSON.stringify({harness: opening, saturation, observed: report.opening, wiring}, null, 2) + "\n");

        const save = path.join(options.work_dir!, "saves", "row3-baseline.zip");
        let played: (Row3Run["played_save"] & {sha256: string}) | null = null;
        if (report.played_save) {
            expect(report.played_save.name).toBe("row3-baseline.zip");
            execFileSync("unzip", ["-tq", save], {stdio: "ignore"});
            const zip = fs.readFileSync(save);
            fs.writeFileSync(path.join(directory, "row3-baseline.zip"), zip);
            played = {...report.played_save, sha256: createHash("sha256").update(zip).digest("hex")};
        }
        const holds = stages.length === 2 && stages.every(stage => stage.holds);
        const verdict = {case: ROW3, job: "config-ELECTRONIC_CIRCUIT_2_FRONT_STRAIGHT_END", ...identity,
            game_version: report.game_version, total_ticks: total, cap: TOTAL_CAP, stages, played, holds};
        fs.writeFileSync(path.join(directory, "verdict.json"), JSON.stringify(verdict, null, 2) + "\n");
        fs.writeFileSync(path.join(directory, "summary.json"), JSON.stringify({
            clock: identity.clock, stages: stages.map(stage => stage.summary),
            game_version: report.game_version,
        }) + "\n");
        fs.writeFileSync(path.join(directory, "controls-entry.json"), JSON.stringify({
            case: ROW3, clock: identity.clock, period: identity.period, expected: identity.target * identity.period / 60,
            native: stages.map(stage => stage.summary), game_version: report.game_version,
        }, null, 2) + "\n");

        expect(report.game_version).toBe("2.1.24");
        expect(total, "ticks from trial placement through recording").toBeLessThanOrEqual(TOTAL_CAP);
        expect(report.ended).toBeLessThan(POST_OPEN_CAP);
        expect(opening.ended).toBe("steady");
        expect(opening.tick).toBe(report.opening.tick);
        expect(opening.machines).toHaveLength(1);
        expect(opening.machines[0]).toMatchObject({input: 0, output: 0, products_finished: 0});
        const windowed = opening.inserters.filter(arm => arm.windowed);
        expect(windowed.map(arm => arm.config_id).sort()).toEqual([...scheduled].sort());
        expect(windowed.every(arm => arm.held === 0)).toBe(true);
        expect([...new Set(Object.values(wiring.wired).map(arm => arm.inserter))].sort()).toEqual([...scheduled].sort());
        expect(Object.values(wiring.wired)).toContainEqual(expect.objectContaining({inserter: 1, unit_number: report.opening.arm}));
        expect(report.opening).toMatchObject({shape: "straight", mirrored: false, standing: true});
        expect(report.opening.lanes).toHaveLength(2);
        expect(saturation.lane_log.filter(lane => lane.belt === report.opening.belt.unit && lane.in_use
            && saturation.saturated_tick - lane.full_since >= 29).map(lane => lane.lane).sort()).toEqual([1, 2]);
        expect(report.supply.minimum).toHaveLength(2);
        expect(report.supply.minimum.every(plates => plates > 0)).toBe(true);
        expect(new Set(report.drops.map(drop => drop.arm))).toEqual(new Set(["front", "cable", "output"]));
        expect(played, "completed server save before shutdown").not.toBeNull();
        expect(played!.tick).toBe(opening.tick + played!.baseline_tick);
        expect(played!.baseline_tick).toBeGreaterThan(stages[0].summary.steady!);
        expect(played!.baseline_tick).toBeLessThan(stages[0].summary.disturbances[0]?.start ?? Infinity);
        expect(holds, "both native losses and their recovery cycles").toBe(true);
    } finally {
        await session.close(false);
    }
}
