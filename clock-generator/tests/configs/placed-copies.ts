/**
 * Small builds of gear machines that are copies of one group moved by a constant step, listed in several orders: for the checks that
 * the copies are also found when the entities were placed in different orders.
 */
import type { Config } from "../../src/config/schema";

/** A gear machine with an output inserter, and a pickup from the belt for each hand (its stack size). `feeds`: the machine its gears go to, by its place in the list */
export interface PlacedMachine { x: number; y: number; belt?: number; speed?: number; hands: readonly number[]; feeds?: number }
type Random = (below: number) => number;

const PLATES = { name: "iron-plate", quality: "normal" } as const, GEARS = { name: "iron-gear-wheel", quality: "normal" } as const;

/** The build with its machines and inserters listed in the order given and numbered by it, or by `numbers` */
export function placedBuild(machines: readonly PlacedMachine[], shuffle: <T>(rows: T[]) => T[] = rows => rows, numbers: (count: number) => number[] = count => Array.from({ length: count }, (_, at) => at + 1)): Config {
    const listed = shuffle(machines.map((_, at) => at)), machine_numbers = numbers(machines.length);
    const numberOf = (at: number) => machine_numbers[listed.indexOf(at)];
    const machineEnd = (at: number) => ({ type: "machine" as const, id: numberOf(at) });
    const inserters = shuffle(listed.flatMap(at => {
        const { x, y, belt = 1, hands, feeds } = machines[at];
        return [...hands.map((hand, place) => ({ source: { type: "belt" as const, id: belt + 1, near_lane: 1 as const }, sink: machineEnd(at), stack_size: hand, filters: [PLATES], position: { x: x + place, y: y - 2 } })),
            { source: machineEnd(at), sink: feeds === undefined ? { type: "belt" as const, id: 1 } : machineEnd(feeds), stack_size: 1, filters: [GEARS], position: { x, y: y + 2 } }];
    }));
    const inserter_numbers = numbers(inserters.length);
    const lane = { stack_size: 1 };
    return {
        setpoint: { item: GEARS, items_per_second: 1, copies: 1 },
        machines: listed.map(at => ({ id: numberOf(at), recipe: GEARS, crafting_speed: machines[at].speed ?? 1, productivity: 0, position: { x: machines[at].x, y: machines[at].y } })),
        inserters: inserters.map((inserter, at) => ({ id: inserter_numbers[at], ...inserter })),
        belts: [{ id: 1, type: "transport-belt", lanes: [{ ingredient: GEARS, ...lane }, { ingredient: GEARS, ...lane }] },
            ...[...new Set(machines.map(it => it.belt ?? 1))].sort((a, b) => a - b).map(belt => ({ id: belt + 1, type: "transport-belt" as const,
                lanes: [{ ingredient: PLATES, ...lane, lane_end: { kind: "infinite" as const } }, { ingredient: null, ...lane }] }))],
        chests: [], overrides: { check_start_dependence: false, kick_start_items: 0 },
    } as unknown as Config;
}

export function randomFrom(seed: number): Random {
    let state = (seed * 7919 + 17) % 2147483647;
    return below => (state = (state * 48271) % 2147483647) % below;
}
export function shuffledBy(random: Random): <T>(rows: T[]) => T[] {
    return given => {
        const rows = [...given];
        for (let at = rows.length - 1; at > 0; at--) { const other = random(at + 1); [rows[at], rows[other]] = [rows[other], rows[at]]; }
        return rows;
    };
}

/** 2 to 6 copies of a group of 1 to 4 machines in 1 to 3 rows, also interleaved ones, on belts that all share or that are a copy's own */
export function randomCopies(seed: number): PlacedMachine[] {
    const random = randomFrom(seed);
    const copies = 2 + random(5), rows = 1 + random(3), size = 1 + random(4), down = rows === 1 && random(3) === 0;
    const step = 1 + random(4), belts = 1 + random(3), vary_speeds = random(3) === 0;
    const taken = new Set<string>(), group: { slot: number; row: number; belt: number | null; speed: number; hands: number[]; feeds?: number }[] = [];
    for (let tries = 0; group.length < size && tries < 60; tries++) {
        const slot = random(2 * step + 1), row = random(rows);
        const slots = Array.from({ length: copies }, (_, copy) => `${row}/${slot + copy * step}`);
        if (slots.some(it => taken.has(it))) continue;
        slots.forEach(it => taken.add(it));
        // a machine that feeds another is one unit with it. A belt of a copy's own serves one machine, since the check knows no other
        const feeds = group.length > 0 && group.at(-1)!.feeds === undefined && random(4) === 0 ? group.length - 1 : undefined;
        group.push({ slot, row, belt: random(4) === 0 ? null : random(belts), speed: 1 + random(3), hands: Array.from({ length: 1 + random(2) }, () => 1 + random(2)), feeds });
    }
    let own = belts;
    return Array.from({ length: copies }, (_, copy) => group.map(({ slot, row, belt, speed, hands, feeds }): PlacedMachine => {
        const along = 4 * (slot + copy * step), across = 10 * row;
        return { x: down ? across : along, y: down ? 2.5 * along : across, belt: 1 + (belt ?? own++), speed: vary_speeds ? 1 + random(3) : speed, hands,
            ...(feeds !== undefined && { feeds: copy * group.length + feeds }) };
    })).flat();
}

/** The build as made, by row, by column, and in random orders, the last of them with numbers that do not increase */
export function inOrders(machines: readonly PlacedMachine[], seed: number, random_orders = 4): Config[] {
    const random = randomFrom(seed + 1), shuffle = shuffledBy(random);
    const sorted = (compare: (a: PlacedMachine, b: PlacedMachine) => number): Config => {
        const order = machines.map((_, at) => at).sort((a, b) => compare(machines[a], machines[b]));
        return placedBuild(order.map(at => ({ ...machines[at], ...(machines[at].feeds !== undefined && { feeds: order.indexOf(machines[at].feeds) }) })));
    };
    const numbers = (count: number) => shuffle(Array.from({ length: count }, (_, at) => at + 1));
    return [placedBuild(machines), sorted((a, b) => a.y - b.y || a.x - b.x), sorted((a, b) => a.x - b.x || a.y - b.y), placedBuild(machines, rows => rows, numbers),
        ...Array.from({ length: random_orders }, () => placedBuild(machines, shuffle)), placedBuild(machines, shuffle, numbers)];
}
