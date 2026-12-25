import { describe, expect, test } from "vitest";
import { GAP, SIDE_LOAD_POINT, STRAIGHT_LINE_LENGTH, TILE_MIDDLE } from "../../../../src/entities/belt/join/join-rules";
import { COPIES, layoutOf } from "./cases";
import { checkPckSetup, type InserterTrace } from "./pck-audit";
import { PCK_COPIES, TIER_STEP, type PeriodicInserter } from "./pck-cases";
import type { JoinInfo, KeptCopy } from "./recording";
import { joinRun } from "./run-config";
import { replayTier } from "./tier-replay";

const CELL_W = 44, CELL_H = 18; // The strides in probe.lua.
const POLE_SUPPLY_RADIUS = 2.5;
const JOIN_X = 15, JOIN_Y = 4;

// Project free-running side drops to the join. The first drop is one tick of
// pickup plus the four-tick legendary swing, at one belt step past the midpoint.
function firstArrival(arm: PeriodicInserter, step: number): number {
    const [x, y] = arm.drop_line.split("/")[0].split(",").map(Number);
    const distance = y === JOIN_Y
        ? (JOIN_X - x) * STRAIGHT_LINE_LENGTH - SIDE_LOAD_POINT.belt.downstream!
        : (JOIN_Y - y - 1) * STRAIGHT_LINE_LENGTH;
    return arm.first + 5 + Math.ceil((distance + TILE_MIDDLE - step) / step);
}

function freeArrivals(arm: PeriodicInserter, step: number, stack_size: number): number[] {
    const spacing = Math.ceil(GAP / step);
    const stacks = Math.ceil(arm.hand / stack_size);
    const hand_period = stacks * spacing + 4;
    const first = firstArrival(arm, step);
    return Array.from({ length: arm.swings * stacks }, (_, i) =>
        first + Math.floor(i / stacks) * hand_period + (i % stacks) * spacing);
}

// The rear arm has an empty drop lane. At the front arm its stacks reserve
// their passage slots. The front hand can fill only slots with a full gap to
// either neighbor and must finish the hand before picking up another.
function mergedTurboArrivals(back: PeriodicInserter, front: PeriodicInserter): number[] {
    const step = TIER_STEP.turbo;
    const spacing = GAP / step;
    const arrivals = freeArrivals(back, step, 4);
    const front_stacks = Math.ceil(front.hand / 4);
    let tick = firstArrival(front, step);
    for (let i = 0; i < front.swings * front_stacks; i++) {
        while (arrivals.some(other => Math.abs(other - tick) < spacing)) tick++;
        arrivals.push(tick);
        // Allow eight ticks from the previous final stack to the next hand.
        tick += (i + 1) % front_stacks === 0 ? 8 : spacing;
    }
    return arrivals.sort((a, b) => a - b);
}

function exitRecording(name: string, exit_tiles: string[]) {
    const copy = PCK_COPIES.find(c => c.name === name)!;
    const last_tick = 125;
    const own: JoinInfo["copies"][number] = {
        name, built: copy.entities.length, pieces: [], actions: [],
        streams: copy.streams.map(stream => ({ line: stream.line, done: [stream.first], failed: [] })),
        inserters: copy.inserters.map(arm => ({
            name: arm.name, hand: arm.hand, quality: "legendary", override: arm.override ?? 0,
            pickup_target: arm.pickup, drop_target: arm.drop_line.split("/")[0], unpowered_ticks: [],
            refills: [{ t: arm.first, requested: arm.swings * arm.hand, inserted: arm.swings * arm.hand }],
        })),
    };
    const trace: InserterTrace[] = copy.inserters.flatMap(arm => Array.from({ length: last_tick + 1 }, (_, t) => ({
        t, copy: name, inserter: arm.name, held_stack: { count: t > arm.first ? arm.hand : 0 },
        status: 1, status_name: "working", supply: 0,
    })));
    const kept: KeptCopy = {
        name, factorio: "2.1.24", belt_stack_size: 4, ends: [],
        lines: [
            ...copy.layout.lines.map((line): [string, number] => [line.id, line.length]),
            ...exit_tiles.flatMap((tile): [string, number][] => [[`${tile}/3`, 256], [`${tile}/4`, 256]]),
        ],
        put_ons: copy.inserters.map(arm => [arm.first + 5, arm.drop_line, 96, 1]),
        rows: Array.from({ length: last_tick + 1 }, () => []),
    };
    return { kept, check: () => checkPckSetup(copy, own, kept, trace, last_tick) };
}

describe("Piece 6 setup audit for underground exits", () => {
    test.each([
        { name: "pck-lone-exit-empty", tiles: ["5,4"] },
        { name: "pck-four-exits-other-empty", tiles: ["5,4", "14,4", "23,4", "32,4"] },
    ])("$name accepts both empty underground lines for each exit", ({ name, tiles }) => {
        expect(exitRecording(name, tiles).check()).toEqual([]);
    });

    test("rejects an unexpected extra transport line", () => {
        const { kept, check } = exitRecording("pck-lone-exit-empty", ["5,4"]);
        kept.lines.push(["5,4/5", 256]);
        expect(check()).toEqual(["pck-lone-exit-empty: read 27 of 26 transport lines"]);
    });

    test.each(["5,4/3", "5,4/4"])("rejects the wrong length for %s", line => {
        const { kept, check } = exitRecording("pck-lone-exit-empty", ["5,4"]);
        kept.lines.find(([id]) => id === line)![1] = 128;
        expect(check()).toEqual([`pck-lone-exit-empty: line_length ${line}: 128 (expected 256)`]);
    });

    test.each(["5,4/3", "5,4/4"])("rejects a stack on %s at any sampled tick", line => {
        const { kept, check } = exitRecording("pck-lone-exit-empty", ["5,4"]);
        kept.rows[125].push([kept.lines.findIndex(([id]) => id === line), 128]);
        expect(check()).toEqual([`pck-lone-exit-empty: unused exit line ${line} contains a stack at tick 125`]);
    });
});

describe("Piece 6 recording matrix", () => {
    test("allocates the exact matrix to separate force settings and limits audit ticks", () => {
        const a = joinRun({ JOIN_SUITE: "pck-stack4", JOIN_AUDIT_ONLY: "1" });
        const b = joinRun({ JOIN_SUITE: "pck-stack1", JOIN_AUDIT_ONLY: "1" });
        expect([a.copies.length, b.copies.length]).toEqual([28, 2]);
        expect([a.beltStackSizeBonus, b.beltStackSizeBonus]).toEqual([3, 0]);
        expect([a.ticks, b.ticks]).toEqual([300, 180]);
        expect(a.probe).toMatchObject({ ticks: 300, belt_stack_size_bonus: 3 });
        expect(b.probe).toMatchObject({ ticks: 180, belt_stack_size_bonus: 0 });
        expect(a.probe.copies.every(copy => "ticks" in copy && copy.ticks === 300)).toBe(true);
        expect(b.probe.copies.every(copy => "ticks" in copy && copy.ticks === 180)).toBe(true);
        for (const run of [a, b]) {
            for (const copy of run.copies) {
                if ("inserters" in copy) {
                    for (const arm of copy.inserters) expect(arm.first + 5, `${copy.name}: ${arm.name}`).toBeLessThan(run.ticks);
                }
            }
        }
        expect(joinRun({ JOIN_SUITE: "pck-stack4" }).ticks).toBe(2400);
        expect(joinRun({ JOIN_SUITE: "pck-stack1" }).ticks).toBe(2400);
        expect(joinRun({ JOIN_SUITE: "pck-stack4", JOIN_COPIES: "" }).copies).toEqual(a.copies);
        expect(joinRun({}).copies).toEqual(COPIES);
        expect(COPIES.filter(copy => copy.kept)).toHaveLength(41);
        expect(joinRun({ JOIN_SUITE: "pck-stack1", JOIN_COPIES: b.copies[1].name }).copies).toEqual([b.copies[1]]);
        expect(() => joinRun({ JOIN_SUITE: "pck-stack4", JOIN_COPIES: b.copies[1].name })).toThrow();
    });

    test.each(PCK_COPIES.map(copy => [copy.name, copy] as const))("%s fits without collisions and references built lines", (_, copy) => {
        const occupied = new Map<string, string>();
        const poles = copy.entities.filter(e => e.name === "small-electric-pole");
        for (const e of copy.entities) {
            const width = e.name.endsWith("loader") || e.name === "electric-energy-interface" ? 2 : 1;
            const height = e.name === "electric-energy-interface" ? 2 : 1;
            const left = Math.floor(e.x - width / 2), top = Math.floor(e.y - height / 2);
            expect(left, e.name).toBeGreaterThanOrEqual(0);
            expect(left + width, e.name).toBeLessThanOrEqual(CELL_W);
            expect(top, e.name).toBeGreaterThanOrEqual(0);
            expect(top + height, e.name).toBeLessThanOrEqual(CELL_H);
            for (let x = left; x < left + width; x++) {
                for (let y = top; y < top + height; y++) {
                    const tile = `${x},${y}`;
                    expect(occupied.get(tile), `${e.name} at ${tile}`).toBeUndefined();
                    occupied.set(tile, e.name);
                }
            }
            expect([e.x, e.y], e.name).toEqual([left + width / 2, top + height / 2]);
            if (e.name === "electric-energy-interface" || e.name === "stack-inserter") {
                expect(poles.some(pole =>
                    Math.abs(e.x - pole.x) + width / 2 <= POLE_SUPPLY_RADIUS &&
                    Math.abs(e.y - pole.y) + height / 2 <= POLE_SUPPLY_RADIUS),
                `${e.name} at ${e.x},${e.y} is in pole supply`).toBe(true);
            }
        }
        const layout = layoutOf(copy);
        const ids = new Set(layout.lines.map(line => line.id));
        expect(ids.size).toBe(layout.lines.length);
        for (const id of ids) expect(occupied.has(id.split("/")[0]), id).toBe(true);
        for (const s of copy.streams) expect(ids.has(s.line), s.line).toBe(true);
        for (const arm of copy.inserters) {
            expect(ids.has(arm.drop_line), arm.drop_line).toBe(true);
            expect(occupied.has(arm.pickup)).toBe(true);
            expect(occupied.has(arm.tile)).toBe(true);
            expect(arm.first).toBeGreaterThanOrEqual(120);
        }
    });

    test("logs the lone head through tick 720 with exactly 15 curved feed periods", () => {
        const copy = PCK_COPIES.find(c => c.name === "pck-lone-exit-curved")!;
        expect(copy.ticks).toBe(720);
        expect(copy.inserters[0]).toMatchObject({ first: 120, period: 32, swings: 1, periods: 15 });
    });

    test("uses the inner curve and upstream merge on both lane changes", () => {
        for (const [row, lane, other] of [[5, 1, 2], [3, 2, 1]]) {
            const copy = PCK_COPIES.find(c => c.name === `pck-lane-change-120-${row === 5 ? "north" : "south"}`)!;
            const layout = layoutOf(copy);
            expect(layout.lines.find(line => line.id === `5,${row}/${lane}`)?.length).toBe(106);
            expect(layout.side_loads).toContainEqual({ sender: `5,${row}/${lane}`, receiver: `5,4/${other}`, lane: "upstream", entity: "belt" });
            expect(copy.streams).toEqual([{ line: `0,${row}/${lane}`, first: 120, every: 2, count: 300 }]);
        }
    });

    test("keeps all four exit arms clear of the full-lane tunnel", () => {
        const copy = PCK_COPIES.find(c => c.name === "pck-four-exits-other-full")!;
        expect(copy.inserters.map(arm => [arm.tile, arm.drop_line, arm.first, arm.period])).toEqual(
            [5, 14, 23, 32].map(x => [`${x - 1},4`, `${x - 1},3/1`, 120, 32]));
        expect(copy.entities.filter(e => e.name === "stack-inserter").every(e => e.direction === 8)).toBe(true);
        expect(layoutOf(copy).lines).toContainEqual({ id: "2,4/4", length: 768, feeds: "5,4/2" });
    });

    test.each(PCK_COPIES.filter(c => c.name.includes("-l100-")))("$name sends the buffer burst inside an unbroken main-lane wall", copy => {
        const [buffer, back, front] = copy.inserters;
        expect(copy.inserters).toHaveLength(3);
        expect(back.first).not.toBe(front.first);
        expect([back.period, front.period]).toEqual([buffer.period, buffer.period]);
        const spacing = GAP / TIER_STEP.turbo;
        const wall = mergedTurboArrivals(back, front);
        expect(wall[0]).toBe(182);
        expect(wall.at(-1)).toBe(268);
        for (let i = 1; i < wall.length; i++) expect(wall[i] - wall[i - 1], `wall at tick ${wall[i]}`).toBe(spacing);
        const demands = freeArrivals(buffer, TIER_STEP.turbo, 4);
        expect(demands[0]).toBeGreaterThan(wall[0]);
        expect(demands.at(-1)).toBeLessThan(wall.at(-1)!);
    });

    test.each(PCK_COPIES.filter(c => c.name.includes("-l50-") || c.belt_stack_size_bonus === 0))(
        "$name sends the first buffer hand during the upstream feed", copy => {
            const [buffer, ...main] = copy.inserters;
            expect(main.every(arm => arm.period === buffer.period)).toBe(true);
            const step = TIER_STEP[copy.tier];
            const stack_size = copy.belt_stack_size_bonus + 1;
            const upstream = main.flatMap(arm => freeArrivals(arm, step, stack_size));
            const demand = freeArrivals({ ...buffer, swings: 1 }, step, stack_size);
            expect(demand[0]).toBeGreaterThan(Math.min(...upstream));
            expect(demand.at(-1)).toBeLessThan(Math.max(...upstream));
            expect(upstream.some(t => t >= demand[0] && t <= demand.at(-1)!)).toBe(true);
        },
    );

    test("uses a five-tile yellow feed", () => {
        for (const copy of PCK_COPIES.filter(c => c.tier === "yellow")) {
            expect(copy.inserters[1].drop_line).toBe("10,4/1");
            expect(copy.inserters[0].period).toBeLessThanOrEqual(320);
        }
    });

    test.each([8, 16, 24] as const)("compares motion, side landing and loader take at STEP %i", step => {
        const layout = {
            lines: [{ id: "send", length: 256 }, { id: "receive", length: 128, feeds: "loader" },
                { id: "loader", length: 128, end: "loader" as const }],
            side_loads: [{ sender: "send", receiver: "receive", lane: "downstream" as const, entity: "belt" as const }],
        };
        const rows = [[[2, 2 * step - 1], [0, step - 1]], [[1, 66]], [[1, 66 - step]]];
        const kept = {
            name: "synthetic", factorio: "2.1.24", belt_stack_size: 4,
            lines: [["send", 256], ["receive", 128], ["loader", 128]] as [string, number][],
            put_ons: [[0, "send", step - 1, 1], [0, "loader", 2 * step - 1, 1]] as [number, string, number, 1][],
            ends: [], rows: rows as [number, number][][],
        };
        expect(replayTier(layout, kept, step)).toBeNull();
        expect(replayTier(layout, { ...kept, rows: kept.rows.slice(0, 1).concat([[]]) }, step)).toMatchObject({
            t: 1, game: [], model: ["receive@66"],
        });
    });
});
