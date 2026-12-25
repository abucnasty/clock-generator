import { describe, expect, it, vi } from 'vitest';
import type { Config } from '../../config/schema';
import { BackoffSteps } from './backoff-steps';
import { generateClockWithSwingBackoff } from './generate-clock';
import { ClockWindowCycleLimitError } from '../plan/clock-window-cycle-limit';
import { TaktOutputHandsError } from '../plan/takt-output-hands';
import type { BlueprintGenerationResult } from '../plan/unclocked-run-types';

/** The counts tried and the count taken for a build that moves `share(count)` of its output */
function backoff(first: number, share: (count: number) => number, not_allowed: number[] = []): { tried: number[]; taken: number | null } {
    const attempt = (count: number) => ({ terminal_swing_count: count, holds: share(count) >= 1, actual_output_items: share(count) * 100, expected_output_items: 100 });
    const steps = new BackoffSteps(attempt(first));
    const tried: number[] = [];
    let landed: number | null = null;
    for (let count = steps.next(); count >= 1; count = steps.next()) {
        if (not_allowed.includes(count)) { steps.passOver(count); continue; }
        tried.push(count);
        if (steps.tried(count, attempt(count)) === "taken") return { tried, taken: count };
        if (share(count) >= 1) landed = count;
    }
    return { tried, taken: landed };
}

describe("the output swing counts of a backoff", () => {
    it("goes down one by one where the attempts come near their output", () => {
        expect(backoff(8, count => count <= 4 ? 1 : 0.9)).toEqual({ tried: [7, 6, 5, 4], taken: 4 });
    });

    it("leaps over the counts between two attempts far from their output", () => {
        expect(backoff(38, count => count <= 3 ? 1 : count <= 5 ? 0.9 : 0.3)).toEqual({ tried: [37, 35, 31, 23, 12, 6, 3, 5, 4], taken: 3 });
    });

    it("takes the highest count that holds under the last far attempt", () => {
        expect(backoff(38, count => count <= 9 ? 1 : 0.3)).toEqual({ tried: [37, 35, 31, 23, 12, 6, 11, 10, 9], taken: 9 });
    });

    it("tries a count that came near after a leap once", () => {
        expect(backoff(20, count => count <= 3 ? 1 : count <= 5 ? 0.8 : 0.2)).toEqual({ tried: [19, 17, 13, 7, 4, 6, 5, 3], taken: 3 });
    });

    it("finds none where none holds", () => {
        expect(backoff(12, () => 0.1)).toEqual({ tried: [11, 9, 5, 3, 2, 1], taken: null });
        expect(backoff(1, () => 0.1)).toEqual({ tried: [], taken: null });
    });

    it("passes over a count that may not be tried", () => {
        expect(backoff(6, count => count <= 2 ? 1 : 0.9, [5, 3])).toEqual({ tried: [4, 2], taken: 2 });
    });

    it("tries the count under one that a leap may not land on", () => {
        expect(backoff(38, count => count <= 13 ? 1 : 0.3, [12]).tried).toEqual([37, 35, 31, 23, 11, 22, 21, 20, 19, 18, 17, 16, 15, 14, 13]);
    });

    it("tries the counts leapt over where no count from the landing down may be tried", () => {
        expect(backoff(12, count => count <= 4 ? 1 : 0.3, [3, 2, 1])).toEqual({ tried: [11, 9, 5, 4], taken: 4 });
    });
});

describe("a refusal that lowers the count during a leap", () => {
    const quiet = { log() {}, warn() {}, error() {}, debug() {} };
    /** One output swing takes 60 ticks, so a window cycle takes 60 ticks for each swing */
    const config: Config = { setpoint: { item: { name: "iron-plate", quality: "normal" }, items_per_second: 16, copies: 1 },
        machines: [{ id: 1, recipe: { name: 'iron-plate', quality: 'normal' as const }, productivity: 0, crafting_speed: 100 }], belts: [],
        chests: [{ id: 1, type: 'infinity-chest', item_filter: [{ item_name: { name: "iron-ore", quality: "normal" }, request_count: 100 }] },
            { id: 2, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true }],
        inserters: [{ source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 } },
            { source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 2 } }] };
    const takt = (count: number) => new TaktOutputHandsError({ stage: "planning", first_cycle: 0, period: 60 * count, terminal_swing_count: count }, "refused");
    const windowCycle = (count: number, limit_ticks: number) => new ClockWindowCycleLimitError({ terminal_swing_count: count, base_cycle_ticks: 60 * count,
        computed_lcm: 1, effective_lcm: 1, window_cycle_ticks: 60 * count, limit_ticks }, { config_json: JSON.stringify(config), terminal_swing_count: count });

    /** Backs off from 38, where the leaps land on 37, 35, 31, 23 and 12, all but the last far from their output */
    function backedOff(share: (count: number) => number, refusal: (count: number) => Error | null) {
        const asked: number[] = [];
        const generate = vi.fn((candidate: Config) => {
            const count = candidate.overrides?.terminal_swing_count ?? 38;
            const refused = refusal(count);
            if (refused !== null) throw refused;
            asked.push(count);
            return { used_terminal_swing_count: count, stability_check: { holds: share(count) >= 1, actual_output_items: share(count) * 100,
                expected_output_items: 100, used_lcm: 1 }, output_cycle_plan: {} } as BlueprintGenerationResult;
        });
        const result = generateClockWithSwingBackoff(config, { logger: quiet }, generate);
        return { made: asked.slice(1), used: result.used_terminal_swing_count, report: result.swing_backoff_report! };
    }
    const refused12To10 = (count: number) => count <= 12 && count >= 10 ? takt(count) : null;

    it("tries the counts leapt over before it takes the lowered count that holds", () => {
        const { made, used, report } = backedOff(count => count <= 15 ? 1 : 0.3, refused12To10);
        expect(made).toEqual([37, 35, 31, 23, 9, 22, 21, 20, 19, 18, 17, 16, 15]);
        expect(used).toBe(15);
        expect(report.stable_terminal_swing_count).toBe(15);
        expect(report.attempts.map(it => it.terminal_swing_count)).toEqual([37, 35, 31, 23, 22, 21, 20, 19, 18, 17, 16, 15, 9]);
    });

    it("takes the lowered count where no count leapt over holds, and tries it once", () => {
        const { made, used, report } = backedOff(count => count <= 9 ? 1 : 0.3, refused12To10);
        expect(made).toEqual([37, 35, 31, 23, 9, 22, 21, 20, 19, 18, 17, 16, 15, 14, 13]);
        expect(used).toBe(9);
        expect(report.stable_terminal_swing_count).toBe(9);
    });

    it("tries the counts leapt over, then goes on under a lowered count that came near", () => {
        const share = (holds: number[]) => (count: number) => holds.includes(count) ? 1 : count <= 9 ? 0.9 : 0.3;
        expect(backedOff(share([14, 7]), refused12To10)).toMatchObject({ made: [37, 35, 31, 23, 9, 22, 21, 20, 19, 18, 17, 16, 15, 14], used: 14 });
        expect(backedOff(share([7]), refused12To10)).toMatchObject({ made: [37, 35, 31, 23, 9, 22, 21, 20, 19, 18, 17, 16, 15, 14, 13, 8, 7], used: 7 });
    });

    it("tries the counts leapt over where every count from the landing down is refused", () => {
        const { made, used } = backedOff(count => count <= 15 ? 1 : 0.3, count => count <= 12 ? takt(count) : null);
        expect(made).toEqual([37, 35, 31, 23, 22, 21, 20, 19, 18, 17, 16, 15]);
        expect(used).toBe(15);
        const none = backedOff(() => 0.3, count => count <= 12 ? takt(count) : null);
        expect(none.made).toEqual([37, 35, 31, 23, 22, 21, 20, 19, 18, 17, 16, 15, 14, 13]);
        expect(none.report.stable_terminal_swing_count).toBeNull();
    });

    it("tries the counts leapt over where the window cycle time refused the landing", () => {
        // 12 to 10 swings reach the limit of 600 ticks: the counts allowed below are listed from there down only
        const refusal = (count: number) => count <= 12 && count >= 10 ? windowCycle(count, 600) : null;
        const held = backedOff(count => count <= 15 ? 1 : 0.3, refusal);
        expect(held).toMatchObject({ made: [37, 35, 31, 23, 9, 22, 21, 20, 19, 18, 17, 16, 15], used: 15 });
        const under = backedOff(count => count <= 7 ? 1 : count <= 9 ? 0.9 : 0.3, refusal);
        expect(under).toMatchObject({ made: [37, 35, 31, 23, 9, 22, 21, 20, 19, 18, 17, 16, 15, 14, 13, 8, 7], used: 7 });
        expect(under.report.window_cycle_limit_pruning!.rejections.map(it => it.terminal_swing_count)).toEqual([12, 11, 10]);
    });

    it("makes no count from the landing down twice where a count leapt over is refused too", () => {
        const refusal = (count: number) => count <= 17 && count >= 10 ? windowCycle(count, 600) : null;
        const { made, used, report } = backedOff(count => count <= 9 ? 1 : 0.3, refusal);
        expect(made).toEqual([37, 35, 31, 23, 9, 22, 21, 20, 19, 18]);
        expect(used).toBe(9);
        const rejected = report.window_cycle_limit_pruning!.rejections.map(it => it.terminal_swing_count);
        expect([...rejected].sort((a, b) => b - a)).toEqual([17, 16, 15, 14, 13, 12, 11, 10]);
    });
});
