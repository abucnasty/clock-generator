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
        const enables_at = cell.pipe ? 2 : 0;
        const limits_feed = cell.fast ? 1500 : 1000;
        const feed_at = cell.release ? 120 : cell.amount < limits_feed ? enables_at : Infinity;
        const start_at = fed ? feed_at + 20 : enables_at + 1;
        const craft_ticks = Math.ceil(1920 / speed);
        const second = cell.seed_craft === 2;
        const target_start = start_at + (second ? craft_ticks : 0);
        const restock_at = start_at + 239;
        const seed_at = target_start + 239;
        let amount = 0;
        let pipe_amount = 0;
        let finished = 0;
        let paid = 0;
        return Array.from({ length: cell.ticks + 1 }, (_, offset) => {
            const tick = start + offset;
            const seed = cell.seed_craft ? (offset === seed_at ? cell.amount : offset === cell.drain_at ? 0 : undefined)
                : cell.release?.find(step => step.at === offset)?.amount ?? (offset === 0 ? cell.amount : undefined);
            const pipe_seed = cell.pipe && offset === 0 ? 100 : undefined;
            const craft_due = offset === start_at + craft_ticks;
            const target_due = offset === target_start + craft_ticks;
            if (craft_due || target_due) {
                paid = Math.min(target_due && second ? 2 : 1, Math.floor((2250 - amount) / 500));
                finished += paid;
                amount += 500 * paid;
            }
            if (cell.drain_at !== undefined && offset === cell.drain_at + 1 && finished < 3) {
                amount += 500 * (3 - finished);
                finished = 3;
            }
            const box_write = seed === undefined ? undefined : { requested: seed, before: fluid(amount), after: fluid(seed) };
            const pipe_write = pipe_seed === undefined ? undefined : { requested: pipe_seed, before: fluid(pipe_amount), after: fluid(pipe_seed) };
            if (seed !== undefined) amount = seed;
            if (pipe_seed !== undefined) pipe_amount = pipe_seed;
            const target_pending = offset >= target_start + craft_ticks && finished < (second ? 3 : 1);
            const active = offset >= start_at && offset < start_at + craft_ticks - 1 ||
                second && offset >= target_start && offset < target_start + craft_ticks - 1;
            const started = offset >= start_at;
            const feed_tick = offset - feed_at;
            const fed_ore = Math.min(50, Math.max(0, Math.floor(feed_tick / 2) * 5));
            const holds_ore = feed_tick > 0 && feed_tick < 20 && feed_tick % 2 === 1;
            const waiting = fed && !started && !holds_ore && !Number.isFinite(feed_at);
            const arm = (count: number, item: string) => ({
                count, item: count ? item : "", state: waiting ? "waiting_for_space_in_destination" : "working",
                phase: "pickup", powered: true,
            });
            const progress = target_pending ? 1 : active ? ((offset - start_at) % craft_ticks + 1) / craft_ticks : 0;
            const restocking = second && offset === restock_at;
            const stocked = offset < start_at || second && offset >= restock_at && offset < target_start;
            return {
                cell: cell.id, tick, data: {
                    layout: offset === 0 ? {
                        speed, productivity: 0.5, quality: "normal", direction: 0, recipe: "iron-ore-melting", live_ports: cell.pipe ? 1 : 0,
                        connected_pipe: Boolean(cell.pipe), capacity: 2250, powered: true, feeders_verified: true, beacons: cell.fast ? 1 : 0,
                    } : undefined,
                    box_write, pipe_write,
                    solid_write: restocking ? { before: { ore: 0, calcite: 0 }, after: { ore: 50, calcite: 1 } } : undefined,
                    pipe: cell.pipe ? { ...fluid(pipe_amount), id: 1, capacity: 100 } : undefined,
                    arms: fed ? [arm(holds_ore ? 5 : 0, "iron-ore"), arm(feed_tick === 1 ? 1 : 0, "calcite")] : undefined,
                    supply: fed ? [50, 10] : undefined,
                    machine: {
                        box: fluid(amount), ore: fed ? (started || waiting || !Number.isFinite(feed_tick) ? 0 : fed_ore)
                            : stocked ? 50 : 0,
                        calcite: fed ? (!started && feed_tick >= 2 ? 1 : 0)
                            : stocked ? 1 : 0,
                        plates: 0, in_craft: Boolean(active || target_pending), progress, disabled: offset < enables_at, finished,
                        bonus: second && finished === 2 ? 1 : finished === 1 ? 0.5 : 0,
                        status: target_pending || waiting || (!fed && !started && offset > 0) ? "full_output" : active ? "working" : "item_ingredient_shortage",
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
