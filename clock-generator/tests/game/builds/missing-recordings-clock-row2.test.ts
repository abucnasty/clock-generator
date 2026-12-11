import { describe, expect, it, vi } from "vitest";
import { HarnessSession } from "../../../src/harness/factorio-harness";
import { captureRow2, judgeArmTrace, judgeRow2, row2ProtocolTiming, type Row2Tick } from "./missing-recordings-clock-row2";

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
    const steady = 7200, cutStart = 10800, cutRelease = 10920;
    const blockStart = 14760, blockRelease = 14880, tail = 18720, ended = 22320;
    const rows = trace(ended, 2);
    for (const row of rows) {
        if (row.t > cutStart) row.products -= 1;
        if (row.t > blockStart) row.products -= 1;
        if (row.t > cutStart && row.t <= cutRelease) {
            row.stone = {...row.stone, held: 0, pickup: 0, drop: 0};
            row.drill_active = false;
            row.input = row.stock = row.terminal = 0;
        }
        if (row.t > blockStart && row.t <= blockRelease) {
            row.chest_full = row.furnace_full = true;
            row.output = 100;
        }
    }
    rows[0].input = 0;
    rows[cutRelease + 2].placed = 4;
    for (const row of rows.slice(cutRelease + 1, cutRelease + 6)) row.terminal = 0;
    rows[blockRelease + 1].placed = 4;
    const sample = (t: number, at?: string) => ({ t, at, p: [rows[t].products], s: [rows[t].output], low: 0 });
    return {
        game_version: "2.1.24", opening: {tick: 0, standing: true, drill: 1, furnace: 2, stone_arm: 3, output_arm: 4},
        trace: rows, cut: {cleared: 76, start_status: 0, release_status: 0},
        block: {initial: 0, prefilled: 100, cleared: 100}, ended,
        played_save: {name: "row2-end.zip", tick: ended, run_tick: ended},
        protocol: {
            steady, window: 3600, expected: 30, baseline: {start: steady, ticks: 3600, min: 30, max: 30},
            disturbances: [
                {kind: "cut stone", start: cutStart, drop: cutRelease, release: cutRelease, recovered: blockStart},
                {kind: "block", start: blockStart, drop: blockRelease, release: blockRelease, recovered: tail},
            ],
            tail: {from: tail, ticks: 3600}, ended, result: "holds", finals: [{unit_number: 2, recipe: "stone-brick", worth: 1}],
            series: {judged_by: "finals", seconds: [], cycles: rows.filter(row => row.t >= steady && row.t % period === 0).map(row => sample(row.t)),
                marks: [sample(steady, "steady"), sample(cutStart, "baseline end"), sample(ended, "end")]},
        },
    };
}

const identity = { clock: "synthetic", generationVerdict: "stable", target: 0.5, period, counted: period,
    windows: {"inserter:1": windows.stone, "inserter:2": windows.brick}, planned: {stone: 2, brick: 1} };

it("sets the player force to zero mining productivity before the staged build", async () => {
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
        }, [1, 2], identity)).rejects.toThrow(stop);
        expect(command).toHaveBeenCalledWith(expect.stringContaining("mining_drill_productivity_bonus = 0"));
        expect(command).toHaveBeenCalledBefore(record);
        expect(close).toHaveBeenCalledOnce();
    } finally {
        start.mockRestore();
    }
});

it("judges both losses, the repeating cycles and the final stock from a synthetic capture", () => {
    expect(judgeRow2(capture(), identity)).toMatchObject({holds: true, cutHeld: true, full: true, restarted: true});
});

it("accepts a block whose drop comes before the output arm's next window", () => {
    const report = capture();
    const blockStart = 14760, blockRelease = 14880;
    for (const row of report.trace.slice(blockStart + 1, blockRelease + 1)) row.brick = {...row.brick, held: 0};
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

it.each(["stone", "brick"] as const)("rejects the full capture if the %s arm is continuously enabled", name => {
    const report = capture();
    for (const row of report.trace) row[name].enabled = true;
    const verdict = judgeRow2(report, identity);
    expect(verdict.summary.baseline?.meets).toBe(true);
    expect(verdict).toMatchObject({holds: false, armChecks: {[name]: {holds: false}}});
});
