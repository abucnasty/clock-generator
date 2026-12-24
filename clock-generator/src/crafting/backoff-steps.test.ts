import { describe, expect, it } from 'vitest';
import { BackoffSteps } from './backoff-steps';

/** The counts tried and the count taken for a build that moves `share(count)` of its output */
function backoff(first: number, share: (count: number) => number, refused: number[] = []): { tried: number[]; taken: number | null } {
    const attempt = (count: number) => ({ terminal_swing_count: count, holds: share(count) >= 1, actual_output_items: share(count) * 100, expected_output_items: 100 });
    const steps = new BackoffSteps(attempt(first));
    const tried: number[] = [];
    let landed: number | null = null;
    for (let count = steps.next(); count >= 1; count = steps.next()) {
        if (landed !== null && count <= landed) break;
        if (refused.includes(count)) { steps.passOver(count); continue; }
        tried.push(count);
        if (steps.tried(attempt(count)) === "taken") return { tried, taken: count };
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
        const { tried, taken } = backoff(20, count => count <= 3 ? 1 : count <= 5 ? 0.8 : 0.2);
        expect(tried).toEqual([19, 17, 13, 7, 4, 6, 5, 3]);
        expect(taken).toBe(3);
    });

    it("finds none where none holds", () => {
        expect(backoff(12, () => 0.1)).toEqual({ tried: [11, 9, 5, 3, 2, 1], taken: null });
        expect(backoff(1, () => 0.1)).toEqual({ tried: [], taken: null });
    });

    it("passes over a count that may not be tried", () => {
        expect(backoff(6, count => count <= 2 ? 1 : 0.9, [5, 3])).toEqual({ tried: [4, 2], taken: 2 });
    });
});
