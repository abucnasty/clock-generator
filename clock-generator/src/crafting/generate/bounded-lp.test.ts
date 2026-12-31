import { describe, expect, it } from "vitest";
import { solveBoundedLp } from "./bounded-lp";

describe("solveBoundedLp", () => {
    it("maximizes a bounded parallel sum and returns exact shadow prices", () => {
        // max T s.t. T - x1 - x2 <= 0, 0 <= x1 <= 6, 0 <= x2 <= 4
        const res = solveBoundedLp(
            3,
            [1, 0, 0],
            [Infinity, 6, 4],
            [{ coeffs: [{ col: 0, val: 1 }, { col: 1, val: -1 }, { col: 2, val: -1 }], rhs: 0 }],
        );
        expect(res.status).toBe("optimal");
        if (res.status !== "optimal") return;
        expect(res.value).toBeCloseTo(10, 9);
        expect(res.upper_duals.get(1)).toBeCloseTo(1, 9);
        expect(res.upper_duals.get(2)).toBeCloseTo(1, 9);
    });

    it("handles degenerate tied parallel bottlenecks and reveals the second after lifting the first", () => {
        // max T s.t. T <= 2*x1, T <= 2*x2, 0 <= x1 <= 5, 0 <= x2 <= 5 -> T* = 10 (degenerate)
        const rows = [
            { coeffs: [{ col: 0, val: 1 }, { col: 1, val: -2 }], rhs: 0 },
            { coeffs: [{ col: 0, val: 1 }, { col: 2, val: -2 }], rhs: 0 },
        ];
        const bounds = [Infinity, 5, 5];
        const first = solveBoundedLp(3, [1, 0, 0], bounds, rows);
        expect(first.status).toBe("optimal");
        if (first.status !== "optimal") return;
        expect(first.value).toBeCloseTo(10, 9);
        const tight1 = [1, 2].filter(j => (first.upper_duals.get(j) ?? 0) > 1e-9);
        expect(tight1.length).toBeGreaterThanOrEqual(1);

        // Lift tight bound(s) from round 1: if only one had positive dual, round 2 catches the other at the same T* = 10
        const next_bounds = [...bounds];
        for (const j of tight1) next_bounds[j] = Infinity;
        const second = solveBoundedLp(3, [1, 0, 0], next_bounds, rows);
        if (tight1.length === 1) {
            expect(second.status).toBe("optimal");
            if (second.status !== "optimal") return;
            expect(second.value).toBeCloseTo(10, 9);
            const other = tight1[0] === 1 ? 2 : 1;
            expect(second.upper_duals.get(other)).toBeCloseTo(2, 9);
        } else {
            expect(second.status).toBe("unbounded");
        }
    });

    it("solves a self-looping system (net output = made - feedback)", () => {
        // max T s.t. T + f <= 41*c, 40*c <= f, 0 <= c <= 3 -> T* = 3, dual on c = 1
        const res = solveBoundedLp(
            3,
            [1, 0, 0],
            [Infinity, 3, Infinity],
            [
                { coeffs: [{ col: 0, val: 1 }, { col: 2, val: 1 }, { col: 1, val: -41 }], rhs: 0 },
                { coeffs: [{ col: 1, val: 40 }, { col: 2, val: -1 }], rhs: 0 },
            ],
        );
        expect(res.status).toBe("optimal");
        if (res.status !== "optimal") return;
        expect(res.value).toBeCloseTo(3, 9);
        expect(res.upper_duals.get(1)).toBeCloseTo(1, 9);
    });

    it("handles Phase I with negative RHS (fixed export demand) and detects infeasibility", () => {
        // max T s.t. T + 5 <= x1 + x2  (i.e. T - x1 - x2 <= -5)
        const rows = [{ coeffs: [{ col: 0, val: 1 }, { col: 1, val: -1 }, { col: 2, val: -1 }], rhs: -5 }];
        const feasible = solveBoundedLp(3, [1, 0, 0], [Infinity, 4, 4], rows);
        expect(feasible.status).toBe("optimal");
        if (feasible.status === "optimal") {
            expect(feasible.value).toBeCloseTo(3, 9);
            expect(feasible.upper_duals.get(1)).toBeCloseTo(1, 9);
            expect(feasible.upper_duals.get(2)).toBeCloseTo(1, 9);
        }
        const infeasible = solveBoundedLp(3, [1, 0, 0], [Infinity, 2, 2], rows);
        expect(infeasible.status).toBe("infeasible");
    });

    it("reports unbounded and incomplete when iteration budget is exhausted", () => {
        const unbounded = solveBoundedLp(
            2,
            [1, 0],
            [Infinity, Infinity],
            [{ coeffs: [{ col: 0, val: 1 }, { col: 1, val: -1 }], rhs: 0 }],
        );
        expect(unbounded.status).toBe("unbounded");

        const incomplete = solveBoundedLp(
            3,
            [1, 0, 0],
            [Infinity, 6, 4],
            [{ coeffs: [{ col: 0, val: 1 }, { col: 1, val: -1 }, { col: 2, val: -1 }], rhs: 0 }],
            1,
        );
        expect(incomplete.status).toBe("incomplete");
    });
});
