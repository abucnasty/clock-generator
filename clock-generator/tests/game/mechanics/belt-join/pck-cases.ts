import type { JoinLayout, JoinLine, SideLoad } from "../../../../src/entities/belt/join/join-model";
import {
    CURVE_INNER_LINE_LENGTH, CURVE_OUTER_LINE_LENGTH, LOADER_LINE_LENGTH, STRAIGHT_LINE_LENGTH,
    TILE_MIDDLE, TUNNEL_LINE_LENGTH_A_TILE, UNDERGROUND_END_LINE_LENGTH,
} from "../../../../src/entities/belt/join/join-rules";
import type { ShapeEntity, Stream } from "./cases";

export const PCK_WARMUP = 120;
export const PCK_TICKS = 2400;
export const AUDIT_TICKS = { 3: 300, 0: 180 } as const;
export const TIER_STEP = { yellow: 8, red: 16, blue: 24, turbo: 32 } as const;
type Tier = keyof typeof TIER_STEP;
type Lane = 1 | 2;
type Direction = 0 | 4 | 8 | 12;

export interface PeriodicInserter {
    name: string;
    tile: string;
    pickup: string;
    drop_line: string;
    first: number;
    period: number;
    periods?: number;
    swings: number;
    hand: number;
    override?: number;
}

export interface PckCopy {
    name: string;
    tier: Tier;
    ticks: number;
    belt_stack_size_bonus: 0 | 3;
    graph_replay: boolean;
    unpromoted?: true;
    entities: ShapeEntity[];
    layout: JoinLayout;
    inserters: PeriodicInserter[];
    streams: Stream[];
}

/** A board builds the entities and declares their two independent transport lanes. Tile keys name the game's readback. */
class Board {
    readonly entities: ShapeEntity[] = [];
    readonly inserters: PeriodicInserter[] = [];
    readonly streams: Stream[] = [];
    readonly side_loads: SideLoad[] = [];
    readonly lines = new Map<string, JoinLine>();
    private readonly prefix: string;

    constructor(tier: Tier) {
        this.prefix = { yellow: "", red: "fast-", blue: "express-", turbo: "turbo-" }[tier];
    }

    private place(name: string, x: number, y: number, extra: Partial<ShapeEntity> = {}): void {
        this.entities.push({ name, x: x + 0.5, y: y + 0.5, ...extra });
    }

    private piece(key: string, lengths: [number, number], end?: "loader"): string {
        lengths.forEach((length, i) => {
            const id = `${key}/${i + 1}`;
            this.lines.set(id, { id, length, ...(end && { end }) });
        });
        return key;
    }

    belt(x: number, y: number, direction: Direction = 4, inner?: Lane): string {
        this.place(`${this.prefix}transport-belt`, x, y, { direction });
        return this.piece(`${x},${y}`, inner === undefined ? [STRAIGHT_LINE_LENGTH, STRAIGHT_LINE_LENGTH]
            : inner === 1 ? [CURVE_INNER_LINE_LENGTH, CURVE_OUTER_LINE_LENGTH] : [CURVE_OUTER_LINE_LENGTH, CURVE_INNER_LINE_LENGTH]);
    }

    east(from: number, to: number, y: number): string[] {
        return Array.from({ length: to - from + 1 }, (_, i) => this.belt(from + i, y));
    }

    south(x: number, from: number, to: number): string[] {
        return Array.from({ length: to - from + 1 }, (_, i) => this.belt(x, from + i, 8));
    }

    underground(x: number, y: number, type: "input" | "output"): string {
        this.place("turbo-underground-belt", x, y, { direction: 4, type });
        return this.piece(`${x},${y}`, [UNDERGROUND_END_LINE_LENGTH, UNDERGROUND_END_LINE_LENGTH]);
    }

    sink(x: number, y: number): string {
        // x is the first occupied tile of the 2-by-1 loader; its centre is on the boundary.
        this.place(`${this.prefix}loader`, x + 0.5, y, { direction: 4, type: "input" });
        this.place("infinity-chest", x + 2, y, { chest: "end" });
        return this.piece(`${x},${y}`, [LOADER_LINE_LENGTH, LOADER_LINE_LENGTH], "loader");
    }

    path(...keys: string[]): void {
        for (let i = 0; i + 1 < keys.length; i++) {
            const from = keys[i], to = keys[i + 1];
            for (const lane of [1, 2]) this.lines.get(`${from}/${lane}`)!.feeds = `${to}/${lane}`;
        }
    }

    tunnel(entrance: string, exit: string, tiles: number): void {
        for (const lane of [1, 2]) {
            const id = `${entrance}/${lane + 2}`;
            this.lines.get(`${entrance}/${lane}`)!.feeds = id;
            this.lines.set(id, { id, length: tiles * TUNNEL_LINE_LENGTH_A_TILE, feeds: `${exit}/${lane}` });
        }
    }

    side(sender: string, receiver: string, downstream: Lane, receiving: Lane, entity: SideLoad["entity"] = "belt"): void {
        for (const lane of [1, 2]) this.side_loads.push({
            sender: `${sender}/${lane}`, receiver: `${receiver}/${receiving}`, entity,
            lane: lane === downstream ? "downstream" : "upstream",
        });
    }

    feed(line: string, every: number, count: number): void {
        this.streams.push({ line, first: PCK_WARMUP, every, count });
    }

    arm(name: string, x: number, y: number, direction: 8 | 12, lane: Lane,
        schedule: Pick<PeriodicInserter, "period" | "swings" | "periods" | "override"> & { first?: number }): void {
        // In the game the arm's direction points towards pickup.
        const dx = direction === 12 ? -1 : 0, dy = direction === 8 ? 1 : 0;
        this.place("stack-inserter", x, y, { direction, quality: "legendary" });
        this.place("infinity-chest", x + dx, y + dy, { chest: "inserter" });
        this.place("small-electric-pole", x + 2 * dx, y + 2 * dy);
        // The 2x2 interface is centered on a tile corner, in the pole's supply
        // area. West-facing arms near the top edge use the quadrant below the pole.
        const [power_x, power_y] = direction === 8 ? [x + 1, y + 4] : [x - 2, y + (y < 2 ? 2 : -1)];
        this.entities.push({ name: "electric-energy-interface", x: power_x, y: power_y });
        this.inserters.push({
            name, tile: `${x},${y}`, pickup: `${x + dx},${y + dy}`, drop_line: `${x - dx},${y - dy}/${lane}`,
            ...schedule, first: schedule.first ?? PCK_WARMUP, hand: schedule.override ?? 16,
        });
    }

    copy(name: string, tier: Tier = "turbo", { ticks = PCK_TICKS, stack = 3, graph = true }:
        { ticks?: number; stack?: 0 | 3; graph?: boolean } = {}): PckCopy {
        return {
            name, tier, ticks, belt_stack_size_bonus: stack, graph_replay: graph, entities: this.entities,
            layout: { lines: [...this.lines.values()], side_loads: this.side_loads }, inserters: this.inserters, streams: this.streams,
        };
    }
}

function loneExit(curved: boolean): PckCopy {
    const board = new Board("turbo");
    const exit = board.underground(5, 4, "output");
    board.path(exit, ...board.east(6, 11, 4), board.sink(12, 4));
    if (curved) {
        board.path(board.belt(4, 3), board.belt(5, 3, 8, 2));
        board.arm("head", 4, 4, 8, 1, { period: 32, swings: 1, periods: 15 });
    } else {
        board.path(...board.south(5, 0, 3));
        board.feed("5,0/1", 2, 40);
        board.feed("5,0/2", 2, 40);
    }
    board.side("5,3", exit, 1, 1, "underground-exit");
    return board.copy(`pck-lone-exit-${curved ? "curved" : "empty"}`, "turbo", { ticks: 720 });
}

function laneChange(row: 3 | 5): PckCopy {
    const board = new Board("turbo");
    const north = row === 5;
    const inner = north ? 1 : 2, receive = north ? 2 : 1;
    board.path(...board.east(0, 4, row), board.belt(5, row, north ? 0 : 8, inner));
    board.path(...board.east(4, 10, 4), board.belt(11, 4, north ? 8 : 0, receive),
        board.belt(11, row, 4, inner), ...board.east(12, 14, row), board.sink(15, row));
    board.side(`5,${row}`, "5,4", receive, receive);
    board.feed(`0,${row}/${inner}`, 2, 300);
    return board.copy(`pck-lane-change-120-${north ? "north" : "south"}`);
}

function exitChain(full: boolean): PckCopy {
    const board = new Board("turbo");
    for (const x of [5, 14, 23, 32]) {
        const exit = board.underground(x, 4, "output");
        // Matched underground inputs preserve the row between the physical ends of each 9-tile interval.
        if (x > 5 || full) {
            const from = x === 5 ? 2 : x - 8;
            const entrance = board.underground(from, 4, "input");
            if (x === 5) board.path(...board.east(0, 1, 4), entrance);
            else board.path(`${x - 9},4`, entrance);
            board.tunnel(entrance, exit, x - from);
        }
        board.path(board.belt(x - 1, 3), board.belt(x, 3, 8, 2));
        board.side(`${x},3`, exit, 1, 1, "underground-exit");
        board.arm(`exit-${x}`, x - 1, 4, 8, 1, { period: 32, swings: 1 });
    }
    board.path("32,4", ...board.east(33, 36, 4), board.sink(37, 4));
    if (full) board.feed("0,4/2", 2, (PCK_TICKS - PCK_WARMUP) / 2);
    // Both captures are retained for the paired underground exit startup order follow-up.
    return { ...board.copy(`pck-four-exits-other-${full ? "full" : "empty"}`), unpromoted: true };
}

function r085(): PckCopy {
    const board = new Board("turbo");
    board.path(...board.east(0, 5, 4), board.sink(6, 4));
    board.feed("0,4/1", 2, 360);
    board.feed("0,4/2", 2, 360);
    return board.copy("pck-r085-loader-void-full");
}

function sharedBuffer(): PckCopy {
    const board = new Board("turbo");
    board.path(...board.east(0, 11, 15), board.sink(12, 15));
    board.path(...board.south(5, 1, 14));
    board.side("5,14", "5,15", 1, 1);
    for (const y of [1, 6, 12]) board.arm(`buffer-${15 - y}`, 4, y, 12, 1, { period: 128, swings: 2 });
    board.feed("0,15/1", 4, (PCK_TICKS - PCK_WARMUP) / 4);
    return board.copy("pck-shared-buffer-14-9-3-busy");
}

function checkSet(tier: Tier, buffer: 1 | 2 | 4, load: 0 | 50 | 100, swings: number, label = String(swings), stack: 0 | 3 = 3): PckCopy {
    const board = new Board(tier);
    const first = 4 - buffer;
    board.path(...board.east(7, 21, 4), board.sink(22, 4));
    board.path(...board.south(15, first, 3));
    board.side("15,3", "15,4", 1, 1);

    const period = { yellow: 320, red: 192, blue: 192, turbo: 160 }[tier];
    const step = TIER_STEP[tier];
    const buffer_travel = Math.ceil(((buffer - 1) * STRAIGHT_LINE_LENGTH + TILE_MIDDLE - step) / step);
    // First free arrival at the join, allowing five ticks for pickup and the
    // first drop. At half load the startup travel of the main feed varies by tier.
    const arrival = load === 100 ? 196 : { yellow: 320, red: 216, blue: 194, turbo: stack === 0 ? 172 : 184 }[tier];
    const buffer_start = load === 0 ? PCK_WARMUP : arrival - 5 - buffer_travel;
    board.arm("buffer", 14, first, 12, 1, { period, swings, first: buffer_start, override: stack === 0 ? 4 : undefined });

    if (load === 50) {
        // Hands × stacks/hand × GAP / STEP is half a period for each tier.
        const main_hands = { yellow: 5, red: 6, blue: 9, turbo: 10 }[tier];
        if (tier === "yellow") board.arm("main", 10, 5, 8, 1, { period, swings: main_hands });
        else {
            const hand = stack === 0 ? 4 : undefined;
            board.arm("main-back", 10, 5, 8, 1, { period, swings: Math.ceil(main_hands / 2), override: hand });
            board.arm("main-front", 12, 5, 8, 1, { period, swings: Math.floor(main_hands / 2), first: 136, override: hand });
        }
    } else if (load === 100) {
        // The rear arm reaches the join at tick 182. Four stacks in each
        // 12-tick cycle leave two slots at offsets 8 and 10 for the front arm.
        // The combined wall spans ticks 182–268 at one stack per two ticks.
        board.arm("main-back", 8, 5, 8, 1, { period, swings: 7 });
        board.arm("main-front", 12, 5, 8, 1, { period, swings: 4, first: 160 });
    }
    const stack_label = stack === 0 ? "s1" : "s4";
    const suffix = stack === 0 ? "h4" : `l${load}`;
    return board.copy(`pck-5c-${tier}-${stack_label}-b${buffer}-${suffix}-n${label}`, tier, { stack, graph: false });
}

const lengths = [1, 2, 4] as const;
// The 50% alternatives bracket the provisional free-hand bound. The recording determines the actual bound.
const free = { 1: 1, 2: 2, 4: 4 } as const;

export const PCK_COPIES: PckCopy[] = [
    loneExit(false), loneExit(true), laneChange(5), laneChange(3), exitChain(false), exitChain(true), r085(), sharedBuffer(),
    ...lengths.map(buffer => checkSet("turbo", buffer, 0, 3)),
    ...lengths.flatMap(buffer => [free[buffer], free[buffer] + 1].map(n => checkSet("turbo", buffer, 50, n))),
    ...([ [1, 1], [2, 1], [2, 2], [4, 3], [4, 4] ] as const).map(([buffer, n]) => checkSet("turbo", buffer, 100, n)),
    ...(["yellow", "red", "blue"] as const).flatMap(tier => [checkSet(tier, 2, 50, 2, "free"), checkSet(tier, 2, 50, 3, "wait")]),
    checkSet("turbo", 2, 50, 1, "1", 0), checkSet("turbo", 2, 50, 2, "2", 0),
];

export const PROMOTED_PCK_COPIES = PCK_COPIES.filter(copy => !copy.unpromoted);
