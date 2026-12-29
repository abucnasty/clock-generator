import { describe, expect, it } from "vitest";
import { MAX_CONFIRMATIONS } from "./search";
import { screenedSearch } from "./screened-search";

interface Trial { holds: boolean; cost: number }

/** A line of candidates next to each other: what the first runs find moves by `slope` a step; `screens` and `holds` say which trials pass */
interface Line { length: number; cost: number; slope: number; screens: boolean; holds: boolean }

/** One candidate each, for a pattern of quick trials that follows no line */
const singles = (costs: number[], holds: boolean[]): Line[] => costs.map((cost, index) => ({ length: 1, cost, slope: 0, screens: true, holds: holds[index] }));

/** Searches rows of `row` candidates that go round, by their screens or with a quick trial of every one; `trials` counts the runs made */
function searches(lines: Line[], row: number, confirms: (candidate: number) => boolean) {
    const found = lines.flatMap(line => Array.from({ length: line.length }, (_, step) => ({
        screen: { holds: line.screens, cost: line.cost + step * line.slope },
        quick: line.screens && line.holds,
    })));
    const candidates = found.map((_, index) => index);
    const neighbours = (a: number, b: number) => Math.floor(a / row) === Math.floor(b / row);
    const tieBreak = (a: { candidate: number; quick: Trial }, b: { candidate: number; quick: Trial }) =>
        a.quick.cost - b.quick.cost || Math.floor(a.candidate / row) - Math.floor(b.candidate / row);
    const quick = (candidate: number): Trial => ({ ...found[candidate].screen, holds: found[candidate].quick });
    return (screened: boolean) => {
        const trials = { screens: 0, quick: 0 };
        const passed: number[] = [];
        const confirmed: number[] = [];
        const confirm = ({ candidate }: { candidate: number }) => { confirmed.push(candidate); return confirms(candidate) ? "picked" : null; };
        if (!screened) {
            const holds = candidates.map(candidate => quick(candidate).holds);
            const beside = (candidate: number, step: number) => Math.floor(candidate / row) * row + (candidate % row + step + row) % row;
            const margin = (candidate: number) => row > 1 && holds[beside(candidate, 1)] && holds[beside(candidate, -1)] ? 1 : 0;
            const ranked = candidates.filter(candidate => holds[candidate]).map(candidate => ({ candidate, quick: quick(candidate) }))
                .sort((a, b) => margin(b.candidate) - margin(a.candidate) || tieBreak(a, b));
            return { pick: ranked.slice(0, MAX_CONFIRMATIONS).find(it => confirm(it) !== null)?.candidate ?? null, confirmed, trials, passed };
        }
        const result = screenedSearch<number, Trial, string, Trial>({
                candidates, neighbours, tieBreak, confirm,
                screen: candidate => { trials.screens++; return found[candidate].screen; },
                quick: candidate => { trials.quick++; if (found[candidate].quick) passed.push(candidate); return quick(candidate); },
                between: (first, last, step, steps) => first.holds !== last.holds ? null
                    : { holds: first.holds, cost: first.cost + (last.cost - first.cost) * step / steps },
                unbeatable: ({ candidate, quick: { cost } }) => cost === 0 && candidate < row,
                max_confirmations: MAX_CONFIRMATIONS,
            });
        return { pick: result.pick?.candidate ?? null, confirmed, trials, passed };
    };
}

/** A small generator of the same numbers each run */
function numbers(seed: number) {
    return () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
}

describe("a search that screens its candidates", () => {
    it("picks and confirms what the search that tries every candidate does, on lines between jumps", () => {
        const next = numbers(17);
        for (let round = 0; round < 3000; round++) {
            const row = 1 + Math.floor(next() * 40);
            const rows = 1 + Math.floor(next() * 3);
            const lines: Line[] = [];
            for (let left = row * rows; left > 0;) {
                const length = Math.min(left, 1 + Math.floor(next() * 15));
                // now and then one line of candidates that none can beat
                const perfect = next() < 0.1 && lines.every(line => line.cost > 0);
                lines.push({ length, cost: perfect ? 0 : 1 + Math.floor(next() * 1e6), slope: perfect ? 0 : 1 + Math.floor(next() * 1e4),
                    screens: next() < 0.8, holds: next() < 0.7 });
                left -= length;
            }
            const refused = Array.from({ length: row * rows }, () => next() < 0.5);
            const run = searches(lines, row, candidate => !refused[candidate]);
            const whole = run(false), screened = run(true);
            expect({ pick: screened.pick, confirmed: screened.confirmed }, `round ${round}`).toEqual({ pick: whole.pick, confirmed: whole.confirmed });
        }
    });

    it("makes as many trials as there are jumps to find, not as there are candidates", () => {
        const rowOf = (ticks: number): Line[] => [40, 25, 35].map((share, index) =>
            ({ length: ticks * share / 100, cost: [5000, 100, 9000][index], slope: 13, screens: true, holds: true }));
        for (const ticks of [3200, 32000]) {
            const screened = searches([...rowOf(ticks), ...rowOf(ticks), ...rowOf(ticks)], ticks, () => true)(true);
            // the first of the lowest line
            expect(screened.pick).toBe(ticks * 40 / 100);
            expect(screened.trials.quick).toBe(3);
            expect(screened.trials.screens).toBeLessThan(80);
        }
    });

    it("picks a candidate without margin that it saw pass where the rest of its stretch fails", () => {
        const run = searches(singles([4, 3, 2, 1, 2, 3, 4], [false, false, true, false, false, false, false]), 7, () => true);
        expect(run(false).pick).toBe(2);
        expect(run(true).pick).toBe(2);
    });

    it("gives up only when every candidate it saw pass was refused", () => {
        const next = numbers(19);
        for (let round = 0; round < 3000; round++) {
            const row = 5 + Math.floor(next() * 40);
            const low = Math.floor(next() * row);
            const holds = Array.from({ length: row }, () => next() < 0.15);
            const run = searches(singles(holds.map((_, index) => 1 + Math.abs(index - low)), holds), row, () => false)(true);
            const seen = run.passed.length;
            expect(run.confirmed.length, `round ${round}`).toBe(Math.min(MAX_CONFIRMATIONS, seen));
        }
    });

    it("leaves a stretch that none can beat but whose other starts fail", () => {
        const failing: Line = { length: 3000, cost: 0, slope: 0, screens: true, holds: false };
        expect(searches([failing], 3000, () => true)(true)).toEqual({ pick: null, confirmed: [], passed: [], trials: { screens: 3, quick: 3 } });
    });

    it("leaves a stretch whose ends and middle fail their other starts", () => {
        const failing: Line = { length: 3000, cost: 100, slope: 1, screens: true, holds: false };
        const screened = searches([failing, { ...failing, length: 200, cost: 9000, holds: true }], 3200, () => true)(true);
        expect(screened.pick).toBe(3001);
        expect(screened.trials.quick).toBeLessThan(40);
        expect(searches([failing], 3000, () => true)(true)).toEqual({ pick: null, confirmed: [], passed: [], trials: { screens: 3, quick: 3 } });
    });
});
