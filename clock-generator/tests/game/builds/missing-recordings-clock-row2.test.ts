import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { HarnessSession } from "../../../src/harness/factorio-harness";
import { parseRecording } from "../../../src/verification/recording";
import { captureRow2, judgeArmTrace, judgeRow2, ROW2_STOCK_STEP, row2ProtocolTiming, type Row2Tick } from "./missing-recordings-clock-row2";

const period = 120;
const windows = {stone: [{start: 8, end: 32}], brick: [{start: 74, end: 85}]};

it("budgets the 2,880-tick clock from the steady floor and the prefilled block", () => {
    expect(row2ProtocolTiming(2880)).toEqual({steadyBound: 9360, recoverBound: 6000, dropBound: 4000, cap: 39440});
});

function trace(ticks = 3 * period, stone = 16): Row2Tick[] {
    const arm = (t: number, name: "stone" | "brick", count: number) => {
        const phase = (t + period - 1) % period; // one observed tick between the clock and these arms
        const [{start, end}] = windows[name];
        const enabled = phase >= start && phase <= end;
        const pickup = phase === start ? count : 0;
        const drop = phase === end + 1 ? count : 0;
        return {x: 1, y: 2, held: enabled ? count : 0, enabled, signal: Number(enabled), pickup, drop};
    };
    return Array.from({length: ticks + 1}, (_, t) => ({
        t, phase: t % period + 1, stone: arm(t, "stone", stone), brick: arm(t, "brick", 1),
        stock: 76, terminal: 16, placed: 0, products: Math.floor(t / period),
        input: 2, output: 0, crafting: 0, recipe: "stone-brick", chest_full: false, drill_active: true,
        drill_refused: true, mining: 0, bonus: 0, powered: true, furnace_full: false,
    }));
}

describe("the drill-belt capture's clock checks", () => {
    // capture-05 ticks 16,184-16,199: held through the block at the full chest, dropped at release, then the return
    const heldThroughBlock = (dropped: boolean) => {
        const rows = trace();
        for (const row of rows.slice(330, 342)) row.brick = {...row.brick, held: 1, drop: 0};
        rows[341].brick = {...rows[341].brick, held: dropped ? 0 : 1, drop: dropped ? 1 : 0};
        if (!dropped) for (const row of rows.slice(330, 342)) row.brick = {...row.brick, held: 0};
        for (const [k, row] of rows.slice(342, 347).entries()) row.brick = {...row.brick, held: 0, x: 1.2 + 0.2 * k};
        return rows;
    };
    it("lets the brick arm return after the drop it held through the block (capture-05 ticks 16,184-16,199)", () => {
        expect(judgeArmTrace(heldThroughBlock(true), "brick", windows.brick, period)).toMatchObject({disabledStarts: [], holds: true});
    });
    it("still rejects a partial hand that dropped some and starts while disabled (result check 2, S2)", () => {
        const rows = trace();
        for (const row of rows.slice(330, 342)) row.brick = {...row.brick, held: 2, drop: 0};
        rows[341].brick = {...rows[341].brick, held: 1, drop: 1};
        for (const [k, row] of rows.slice(342, 347).entries()) row.brick = {...row.brick, held: 1, x: 1.2 + 0.2 * k};
        expect(judgeArmTrace(rows, "brick", windows.brick, period)).toMatchObject({disabledStarts: [342], holds: false});
    });
    it("still rejects an empty resting arm that starts while disabled", () => {
        expect(judgeArmTrace(heldThroughBlock(false), "brick", windows.brick, period)).toMatchObject({disabledStarts: [342], holds: false});
    });
    it.each(["stone", "brick"] as const)("accepts the %s arm's delayed enables", name => {
        expect(judgeArmTrace(trace(), name, windows[name], period)).toMatchObject({
            fromClock: 1, fromWire: 0, holds: true,
        });
    });
    it.each(["stone", "brick"] as const)("rejects continuously enabling the %s arm at full brick throughput", name => {
        const rows = trace();
        expect(rows.at(-1)?.products).toBe(3);
        for (const row of rows) row[name].enabled = true;
        expect(judgeArmTrace(rows, name, windows[name], period)).toMatchObject({closed: 0, holds: false});
    });
    it("rejects stone collected into the partial hand outside its window", () => {
        const rows = trace();
        rows[50].stone.pickup = 4;
        expect(judgeArmTrace(rows, "stone", windows.stone, period)).toMatchObject({disabledPickups: [50], holds: false});
    });
});

function capture(): Parameters<typeof judgeRow2>[0] {
    const steady = 7200, cut_start = 10800, cut_release = 10920;
    const block_start = 14760, block_release = 14880, tail = 18720, ended = 22320;
    const rows = trace(ended, 2);
    for (const row of rows) {
        if (row.t > cut_start) row.products -= 1;
        if (row.t > block_start) row.products -= 1;
        if (row.t > cut_start && row.t <= cut_release) {
            row.stone = {...row.stone, held: 0, pickup: 0, drop: 0};
            row.drill_active = false;
            row.input = row.stock = row.terminal = 0;
        }
        if (row.t > block_start && row.t <= block_release) {
            row.chest_full = row.furnace_full = true;
            row.output = 100;
        }
    }
    rows[0].input = 0;
    rows[cut_release + 2].placed = 4;
    for (const row of rows.slice(cut_release + 1, cut_release + 6)) row.terminal = 0;
    rows[block_release + 1].placed = 4;
    const sample = (t: number, at?: string) => ({ t, at, p: [rows[t].products], s: [rows[t].output], low: 0 });
    return {
        game_version: "2.1.24", opening: {tick: 0, standing: true, drill: 1, furnace: 2, stone_arm: 3, output_arm: 4},
        trace: rows, cut: {cleared: 76, start_status: 0, release_status: 0},
        block: {initial: 0, prefilled: 100, cleared: 100}, ended,
        played_save: {name: "row2-end.zip", tick: ended, run_tick: ended},
        protocol: {
            steady, window: 3600, expected: 30, baseline: {start: steady, ticks: 3600, min: 30, max: 30},
            disturbances: [
                {kind: "cut stone", start: cut_start, drop: cut_release, release: cut_release, recovered: block_start},
                {kind: "block", start: block_start, drop: block_release, release: block_release, recovered: tail},
            ],
            tail: {from: tail, ticks: 3600}, ended, result: "holds", finals: [{unit_number: 2, recipe: "stone-brick", worth: 1}],
            series: {judged_by: "finals", seconds: [], cycles: rows.filter(row => row.t >= steady && row.t % period === 0).map(row => sample(row.t)),
                marks: [sample(steady, "steady"), sample(cut_start, "baseline end"), sample(ended, "end")]},
        },
    };
}

const identity = { clock: "synthetic", generationVerdict: "stable", target: 0.5, period, counted: period,
    windows: {"inserter:1": windows.stone, "inserter:2": windows.brick}, planned: {stone: 2, brick: 1} };

it("sets the player force before the staged build and defers the minute of recording", async () => {
    const command = vi.fn().mockResolvedValue("0");
    const stop = new Error("stop before the offline test would build");
    const record = vi.fn().mockRejectedValue(stop);
    const close = vi.fn();
    const session: HarnessSession = Object.assign(Object.create(HarnessSession.prototype), {command, record, close});
    const start = vi.spyOn(HarnessSession, "start").mockResolvedValue(session);
    try {
        await expect(captureRow2(".", {
            factorio: "", save: "", blueprint: "", out: "", ticks: 0, warmup_ticks: 0, seed: [],
            unclocked: false, timeout_seconds: 1, log() {},
        }, [1, 2], {...identity, period: 2880})).rejects.toThrow(stop);
        expect(command).toHaveBeenCalledWith(expect.stringContaining("mining_drill_productivity_bonus = 0"));
        expect(command).toHaveBeenCalledBefore(record);
        expect(record).toHaveBeenCalledWith(expect.objectContaining({ticks: 3600, settle_ticks: 39441}));
        expect(close).toHaveBeenCalledOnce();
    } finally {
        start.mockRestore();
    }
});

it("reads the probe report and late recording and counts the run through the last sample", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "row2-host-"));
    const work_dir = path.join(dir, "game");
    const output = path.join(work_dir, "script-output");
    const saves = path.join(work_dir, "saves");
    const out = path.join(dir, "recording.json");
    const read = (file: string) => JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
    const report = capture();
    const saturation_tick = 98000;
    report.opening.tick = 100000;
    report.played_save.tick = report.opening.tick + report.ended;
    const close = vi.fn();
    const session = Object.assign(Object.create(HarnessSession.prototype), {
        command: vi.fn().mockResolvedValue("0"),
        record: async () => {
            const from = path.join(output, `clock-generator-recorder/recording-${report.played_save.tick + 1}.json`);
            fs.copyFileSync(from, out);
            return {
                recording: parseRecording(read("recording.json")),
                build: {saturation: {started_tick: saturation_tick}},
                start: {
                    staged: {backpressure: {tick: report.opening.tick, ended: "steady",
                        machines: [{input: 0, output: 0, products_finished: 0}],
                        inserters: [1, 2].map(config_id => ({config_id, windowed: true, held: 0}))}},
                    clock: {wired: {
                        stone: {inserter: 1, unit_number: report.opening.stone_arm},
                        brick: {inserter: 2, unit_number: report.opening.output_arm},
                    }},
                },
            };
        },
        close,
    });
    const start = vi.spyOn(HarnessSession, "start").mockResolvedValue(session);
    try {
        fs.mkdirSync(path.join(output, "clock-generator-recorder"), {recursive: true});
        fs.mkdirSync(saves);
        fs.writeFileSync(path.join(output, "row2-clock.json"), JSON.stringify(report));
        const recorder_file = path.join(output, `clock-generator-recorder/recording-${report.played_save.tick + 1}.json`);
        fs.writeFileSync(recorder_file, JSON.stringify({
            format: "clock-generator-recording", version: 1, factorio_version: "2.1.24",
            start_game_tick: report.played_save.tick + 1, sample_count: 3600, stop_reason: "recorded 3600 ticks",
            config: {inserters: {}, belts: {}}, inserters: {}, drills: {},
            machines: [{id: 1, unit_number: report.opening.furnace, name: "electric-furnace", recipe: "stone-brick",
                samples: {status: [[0, "working"]], crafting_progress: Array(3600).fill(0),
                    bonus_progress: Array(3600).fill(0), products_finished: Array(3600).fill(0), inputs: {}, outputs: {}}}],
        }));
        const save = path.join(saves, "row2-end.zip");
        // The host validates the archive and preserves its bytes. Its contents stand in for the game save.
        execFileSync("zip", ["-qj", save, path.join(output, "row2-clock.json")]);

        await captureRow2(dir, {
            factorio: "", save: "", blueprint: "", out, work_dir, ticks: 0, warmup_ticks: 0, seed: [],
            unclocked: false, timeout_seconds: 1, log() {},
        }, [1, 2], identity);

        expect(read("verdict.json")).toMatchObject({
            holds: true, total_ticks: 900 + (100000 - 98000) + 22320 + 1 + 3600,
            played: {...report.played_save, sha256: createHash("sha256").update(fs.readFileSync(save)).digest("hex")},
        });
        expect(read("opening.json").observed).toEqual(report.opening);
        expect(read("controls-entry.json").native).toEqual(read("summary.json"));
        expect(fs.readFileSync(path.join(dir, "row2-end.zip"))).toEqual(fs.readFileSync(save));
        expect(close).toHaveBeenCalledOnce();
    } finally {
        start.mockRestore();
        fs.rmSync(dir, {recursive: true, force: true});
    }
});

it("judges both losses, the repeating cycles and the final stock from a synthetic capture", () => {
    expect(judgeRow2(capture(), identity)).toMatchObject({holds: true, cutHeld: true, full: true, restarted: true});
});

it("accepts a block whose drop comes before the output arm's next window", () => {
    const report = capture();
    const block_start = 14760, block_release = 14880;
    for (const row of report.trace.slice(block_start + 1, block_release + 1)) row.brick = {...row.brick, held: 0};
    expect(judgeRow2(report, identity)).toMatchObject({holds: true, full: true});
});

it("finds the repeat when only the drill and its lane drift", () => {
    const report = capture();
    for (const row of report.trace.slice(0, 10800)) {
        row.mining = (row.t % 7) / 24;
        row.stock += row.t % 3;
        row.terminal += row.t % 5;
    }
    expect(judgeRow2(report, identity)).toMatchObject({holds: true});
});

// The block leaves a flat step in the output stock: the baseline's lowest is 6, the tail settles at a lowest of 1 (capture-05)
function steppedCapture(tail: (k: number, t: number) => number, tail_low = 1) {
    const report = capture();
    const {cycles} = report.protocol.series!;
    const tail_from = report.protocol.tail!.from;
    cycles.forEach((row, k) => {
        if (row.t < tail_from) Object.assign(row, {s: [8], low: 6});
        else Object.assign(row, {s: [tail(k, row.t)], low: tail_low});
    });
    return report;
}
const record_clock = {...identity, clock: ROW2_STOCK_STEP.clock};

it("accepts the recorded stock step of this record's clock (Q449, as backlog-01-037)", () => {
    expect(judgeRow2(steppedCapture(() => 3), record_clock)).toMatchObject({holds: true, knownDifferences: {stock_guard: ROW2_STOCK_STEP.stock_guard}});
});

it("still rejects the same stock step on a clock with no exception", () => {
    expect(judgeRow2(steppedCapture(() => 3), identity)).toMatchObject({holds: false, summary: {stock: {holds: false}}});
});

it("still rejects a tail that falls before its second half under the exception (result check 2, M1)", () => {
    // at the record's period the second half of the tail holds one reading, so its own fall test compares that reading with itself
    const {from, ticks} = capture().protocol.tail!;
    expect(judgeRow2(steppedCapture((_, t) => t < from + ticks / 2 ? 5 : 3), record_clock)).toMatchObject({holds: false});
});

it("still rejects a settled stock of 0 under the exception (result check 2, S1)", () => {
    expect(judgeRow2(steppedCapture(() => 3, 0), record_clock)).toMatchObject({holds: false});
});

it("still rejects a missing tail under the exception", () => {
    const report = steppedCapture(() => 3);
    delete (report.protocol as {tail?: unknown}).tail;
    expect(judgeRow2(report, record_clock)).toMatchObject({holds: false});
});

it("still rejects a falling stock under the exception", () => {
    expect(judgeRow2(steppedCapture(k => 200 - k), record_clock)).toMatchObject({holds: false});
});

it.each(["stone", "brick"] as const)("rejects the full capture if the %s arm is continuously enabled", name => {
    const report = capture();
    for (const row of report.trace) row[name].enabled = true;
    const verdict = judgeRow2(report, identity);
    expect(verdict.summary.baseline?.meets).toBe(true);
    expect(verdict).toMatchObject({holds: false, armChecks: {[name]: {holds: false}}});
});
