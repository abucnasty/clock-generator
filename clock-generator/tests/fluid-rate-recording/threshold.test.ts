import { createRequire } from "node:module";
import { expect, it } from "vitest";
import { goodCapture } from "./samples";

const fromScript = createRequire(__filename);
const { judge } = fromScript("../../scripts/fluid-rate-recording/judge.cjs");
type Cell = {
    id: string; feed: "arms" | "stock"; amount: number; ticks: number;
    seed_craft?: number; drain_at?: number; release?: { at: number; amount: number }[];
    fast?: boolean; pipe?: "full";
};
const { cells }: { cells: Cell[] } = fromScript("../../scripts/fluid-rate-recording/threshold-plan.cjs");
const fluid = (amount: number) => ({ amount, fluid: amount ? "molten-iron" : "" });

function thresholdRun() {
    const run = goodCapture("iron");
    const start = run.draw.samples[0].tick;
    const rows = cells.flatMap(cell => {
        const fed = cell.feed === "arms";
        const speed = cell.fast ? 30 : 4;
        const enablesAt = cell.pipe ? 2 : 0;
        const limitsFeed = cell.fast ? 1500 : 1000;
        const feedAt = cell.release ? 120 : cell.amount < limitsFeed ? enablesAt : Infinity;
        const startAt = fed ? feedAt + 20 : enablesAt + 1;
        const craftTicks = Math.ceil(1920 / speed);
        const second = cell.seed_craft === 2;
        const targetStart = startAt + (second ? craftTicks : 0);
        const restockAt = startAt + 239;
        const seedAt = targetStart + 239;
        let amount = 0;
        let pipeAmount = 0;
        let finished = 0;
        let paid = 0;
        return Array.from({ length: cell.ticks + 1 }, (_, offset) => {
            const tick = start + offset;
            const seed = cell.seed_craft ? (offset === seedAt ? cell.amount : offset === cell.drain_at ? 0 : undefined)
                : cell.release?.find(step => step.at === offset)?.amount ?? (offset === 0 ? cell.amount : undefined);
            const pipeSeed = cell.pipe && offset === 0 ? 100 : undefined;
            const craftDue = offset === startAt + craftTicks;
            const targetDue = offset === targetStart + craftTicks;
            if (craftDue || targetDue) {
                paid = Math.min(targetDue && second ? 2 : 1, Math.floor((2250 - amount) / 500));
                finished += paid;
                amount += 500 * paid;
            }
            if (cell.drain_at !== undefined && offset === cell.drain_at + 1 && finished < 3) {
                amount += 500 * (3 - finished);
                finished = 3;
            }
            const box_write = seed === undefined ? undefined : { requested: seed, before: fluid(amount), after: fluid(seed) };
            const pipe_write = pipeSeed === undefined ? undefined : { requested: pipeSeed, before: fluid(pipeAmount), after: fluid(pipeSeed) };
            if (seed !== undefined) amount = seed;
            if (pipeSeed !== undefined) pipeAmount = pipeSeed;
            const targetPending = offset >= targetStart + craftTicks && finished < (second ? 3 : 1);
            const active = offset >= startAt && offset < startAt + craftTicks - 1 ||
                second && offset >= targetStart && offset < targetStart + craftTicks - 1;
            const started = offset >= startAt;
            const feedTick = offset - feedAt;
            const fedOre = Math.min(50, Math.max(0, Math.floor(feedTick / 2) * 5));
            const holdsOre = feedTick > 0 && feedTick < 20 && feedTick % 2 === 1;
            const waiting = fed && !started && !holdsOre && !Number.isFinite(feedAt);
            const arm = (count: number, item: string) => ({
                count, item: count ? item : "", state: waiting ? "waiting_for_space_in_destination" : "working",
                phase: "pickup", powered: true,
            });
            const progress = targetPending ? 1 : active ? ((offset - startAt) % craftTicks + 1) / craftTicks : 0;
            const restocking = second && offset === restockAt;
            const stocked = offset < startAt || second && offset >= restockAt && offset < targetStart;
            return {
                cell: cell.id, tick, data: {
                    layout: offset === 0 ? {
                        speed, productivity: 0.5, quality: "normal", direction: 0, recipe: "iron-ore-melting", live_ports: cell.pipe ? 1 : 0,
                        connected_pipe: Boolean(cell.pipe), capacity: 2250, powered: true, feeders_verified: true, beacons: cell.fast ? 1 : 0,
                    } : undefined,
                    box_write, pipe_write,
                    solid_write: restocking ? { before: { ore: 0, calcite: 0 }, after: { ore: 50, calcite: 1 } } : undefined,
                    pipe: cell.pipe ? { ...fluid(pipeAmount), id: 1, capacity: 100 } : undefined,
                    arms: fed ? [arm(holdsOre ? 5 : 0, "iron-ore"), arm(feedTick === 1 ? 1 : 0, "calcite")] : undefined,
                    supply: fed ? [50, 10] : undefined,
                    machine: {
                        box: fluid(amount), ore: fed ? (started || waiting || !Number.isFinite(feedTick) ? 0 : fedOre)
                            : stocked ? 50 : 0,
                        calcite: fed ? (!started && feedTick >= 2 ? 1 : 0)
                            : stocked ? 1 : 0,
                        plates: 0, in_craft: Boolean(active || targetPending), progress, disabled: offset < enablesAt, finished,
                        bonus: second && finished === 2 ? 1 : finished === 1 ? 0.5 : 0,
                        status: targetPending || waiting || (!fed && !started && offset > 0) ? "full_output" : active ? "working" : "item_ingredient_shortage",
                        powered: true,
                    },
                },
            };
        });
    });
    return { ...run, threshold: { start, rows } };
}

it("measures the arm feed limit separately from the stocked start limit at both speeds", () => {
    const run = thresholdRun();
    expect(judge(run)).toMatchObject({
        status: "pass",
        threshold: {
            status: "pass", cell_count: 31,
            limits: {
                speed_4: { speed: 4, highest_fed: 999, lowest_feed_blocked: 1000, highest_start: 2250, lowest_start_blocked: null, no_start_limit_through_capacity: true },
                fast: { speed: 30, highest_fed: 1499, lowest_feed_blocked: 1500, highest_start: 1500, lowest_start_blocked: null, no_start_limit_through_capacity: false },
            },
            pipe_limits: {
                full: { highest_fed: 999, lowest_feed_blocked: 1000 },
            },
            cells: {
                release: { first_delivery: { tick: run.threshold.start + 122 }, first_start: { tick: run.threshold.start + 140 } },
                "stocked-2250": { outcome: "started", first_held_tick: run.threshold.start + 482, payouts: [] },
            },
        },
    });
});

it("separates a paid craft from a held craft and records partial and combined bonus payouts", () => {
    const run = thresholdRun();
    expect(judge(run).threshold).toMatchObject({
        cells: {
            "finish-1750": { outcome: "paid", payouts: [{ units: 500 }] },
            "finish-1751": { outcome: "held", first_held_tick: run.threshold.start + 482, payouts: [] },
            "bonus-1250": { outcome: "paid", first_held_tick: null, payouts: [{ units: 1000, kind: "combined" }], held_payouts: [],
                restock: { tick: run.threshold.start + 240, before: { ore: 0, calcite: 0 }, after: { ore: 50, calcite: 1 } } },
            "bonus-1251": { outcome: "partially-paid", payouts: [{ units: 500, kind: "ordinary" }, { units: 500, kind: "bonus" }], held_payouts: ["bonus"] },
        },
    });
});

it("leaves the piped measurement inconclusive when the full pipe does not stay full", () => {
    const run = thresholdRun();
    for (const { cell, data } of run.threshold.rows) {
        if (cell !== "pipe-full-arms-999" || !data.pipe || data.pipe_write) continue;
        data.pipe = { ...data.pipe, amount: 90 };
    }
    expect(judge(run).threshold.cells["pipe-full-arms-999"]).toMatchObject({
        status: "inconclusive", reason: "threshold-pipe-no-qualified-ticks",
    });
});

it("requires a finish seed during the target craft and a pipe filled at the start", () => {
    const run = thresholdRun();
    const seed = run.threshold.rows.find(row => row.cell === "finish-1000" && row.data.box_write);
    if (!seed) throw new Error("missing synthetic seed");
    const original = seed.data.box_write;
    seed.data.box_write = undefined;
    expect(judge(run).threshold).toMatchObject({ status: "inconclusive", reason: "threshold-seed", cell: "finish-1000" });
    seed.data.box_write = original;
    const pipe = run.threshold.rows.find(row => row.cell === "pipe-full-arms-999" && row.tick === run.threshold.start);
    if (!pipe) throw new Error("missing synthetic pipe read");
    pipe.data.pipe_write = undefined;
    expect(judge(run).threshold).toMatchObject({ status: "inconclusive", reason: "threshold-seed", cell: "pipe-full-arms-999" });
});
