import { itemRef as fixtureItem } from '../data/item-ref';
import { describe, it, expect } from 'vitest';
import { assertLaneCapacity, describeOnePerCopyFeed, laneCapacityIssues, onePerCopyFeeds, laneLoads, laneRateIssues, lanesExactlyFull, lanesExactlyFullWarning, lanesSharedByCopies, laneSharedByCopiesWarning, oneSideOverfilledWarning, sharedLaneSupplyIssues, sidesOverfilledByOneCopy, warnLanesSharedByCopies } from './lane-capacity-validator';
import { LaneCapacityError, LaneRateError, SharedLaneSupplyError } from './errors';
import { FeasibilityError } from './feasibility-errors';
import { Config, ConfigSchema } from './schema';
import { validateConfig } from '../crafting/plan/validate-config';
import { config_paths } from './config-paths';
import { loadConfigFromFile } from './loader';
import { toPlannerFacts } from '../crafting/facts/to-planner-facts';
import { plannerGraphOf } from '../crafting/graph/build-graph';
import { feasibilityOf } from '../crafting/plan/feasibility/assert-feasible';

type Belt = Config['belts'][number];
type Inserter = Config['inserters'][number];

const BELTS = [
    ['transport-belt', 15],
    ['fast-transport-belt', 30],
    ['express-transport-belt', 45],
    ['turbo-transport-belt', 60],
] as const;
const STACKS = [1, 2, 3, 4];

const belt = (id: number, lanes: [string, string], type: Belt['type'] = 'turbo-transport-belt', stack_size = 4): Belt =>
    ({ id, type, lanes: lanes.map(name => ({ ingredient: name ? fixtureItem(name) : null, stack_size })) as Belt['lanes'] });

const inserter = (id: number, source: Inserter['source'], sink: Inserter['sink']): Inserter => ({ id, source, sink });

/** A belt whose lanes move on past the build: an infinite end on each */
const moving = (belt: Belt): Belt => ({ ...belt, lanes: belt.lanes.map(lane => ({ ...lane, lane_end: { kind: 'infinite' } })) as Belt['lanes'] });

/**
 * Gear assemblers (2 iron plates a gear) fed from belt 1 (or an infinity chest) and dropping onto belt 2: the plates taken are twice the gears
 * a second, the gears dropped the target. Fast enough for any target here. With no `output`, belt 2 is an either-lane belt: gears on lane 1,
 * lane 2 empty, and each drop at a spot that names no lane (the old one-lane belt), so `drop_lane` is not read there.
 */
const gears = (parts: { items_per_second: number; copies?: number; machines?: number; input?: Belt | 'chest'; output?: Belt; drop_lane?: 1 | 2;
    side?: Side | ((machine: number) => Side | undefined) }): Config => {
    const machines = Array.from({ length: parts.machines ?? 1 }, (_, index) => index + 1);
    const chest = parts.input === 'chest';
    const sideOf = (machine: number) => typeof parts.side === 'function' ? parts.side(machine) : parts.side;
    const either_lane = parts.output === undefined;
    const drop = (id: number) => either_lane ? { drop: { position: id } }
        : parts.drop_lane === undefined ? {} : { drop: { lane: parts.drop_lane, position: id } };
    return {
        setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: parts.items_per_second, copies: parts.copies ?? 1 },
        machines: machines.map(id => ({ id, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, productivity: 0, crafting_speed: 1000 })),
        belts: [...(chest ? [] : [moving(parts.input as Belt | undefined ?? belt(1, ['iron-plate', '']))]), parts.output ?? belt(2, ['iron-gear-wheel', ''])],
        ...(chest ? { chests: [{ id: 1, type: 'infinity-chest' as const, item_filter: [{ item_name: { name: "iron-plate", quality: "normal" }, request_count: 100 }] }] } : {}),
        inserters: machines.flatMap(id => [
            inserter(2 * id - 1, { type: chest ? 'chest' : 'belt', id: 1 }, { type: 'machine', id }),
            {
                ...inserter(2 * id, { type: 'machine', id }, {
                    type: 'belt', id: 2, ...drop(id),
                    ...(sideOf(id)?.belt_direction === undefined ? {} : { belt_direction: sideOf(id)!.belt_direction }),
                    ...(sideOf(id)?.drop_capture === undefined ? {} : { drop_capture: sideOf(id)!.drop_capture }),
                }),
                ...(sideOf(id)?.direction === undefined ? {} : { direction: sideOf(id)!.direction }),
            },
        ]),
    };
};

/** How an output inserter stands to the belt it drops on: the way it faces (the side it takes from) and the way the belt runs */
interface Side {
    direction?: number;
    belt_direction?: number;
    drop_capture?: { status: 'side-loaded'; tiles: number };
}

// beside a belt that runs north: an inserter east of it faces east, takes from the east and drops on the belt's right
// side, which puts its items on the far lane, the left one (lane 1); one west of it drops on the right lane (lane 2)
const RIGHT_SIDE: Side = { direction: 4, belt_direction: 0 };
const LEFT_SIDE: Side = { direction: 12, belt_direction: 0 };

const feasibilityIssuesOf = (config: Config) => {
    const facts = toPlannerFacts(config);
    return feasibilityOf(facts, plannerGraphOf(facts)).issues;
};

const issuesOf = (config: Config) => laneCapacityIssues(config).map(({ kind, belt_id, lanes, inserter_ids, items_per_second, capacity_per_second }) =>
    ({ kind, belt_id, lanes, inserter_ids, items_per_second, capacity_per_second }));

describe('what a lane carries', () => {
    it.each(BELTS.flatMap(([type, speed]) => STACKS.map(stack => [type, speed, stack] as const)))(
        '%s (%i items a second) at stack %i gives a take one lane and a drop both', (type, speed, stack) => {
            // the take off lane 1 of the input belt, and both sides of the output belt with gears on both lanes the gears drop onto
            const loads = laneLoads(gears({ items_per_second: 1, input: belt(1, ['iron-plate', ''], type, stack), output: belt(2, ['iron-gear-wheel', 'iron-gear-wheel'], type, stack) }));
            expect(loads.map(load => [load.belt_id, load.kind, load.lanes, load.capacity_per_second.toDecimal()])).toEqual([
                [1, 'take', [1], speed / 2 * stack],
                [2, 'drop', [1, 2], speed * stack],
            ]);
        });
});

describe('takes from a lane', () => {
    it.each([
        ['transport-belt', 1, 7.5],
        ['fast-transport-belt', 2, 30],
    ] as const)('%s at stack %i allows up to %d items a second on lane 1', (type, stack, capacity) => {
        const config = (takes: number) => gears({ items_per_second: takes / 2, input: belt(1, ['iron-plate', ''], type, stack) });
        expect(laneCapacityIssues(config(capacity - 0.25))).toEqual([]);
        expect(laneCapacityIssues(config(capacity))).toEqual([]);
        expect(issuesOf(config(capacity + 0.25))).toEqual([
            { kind: 'take', belt_id: 1, lanes: [1], inserter_ids: [1], items_per_second: capacity + 0.25, capacity_per_second: capacity },
        ]);
    });

    it('adds up the inserters of one unit on a lane and names them', () => {
        const config = gears({ items_per_second: 70, machines: 2 });
        expect(() => assertLaneCapacity(config)).toThrow(LaneCapacityError);
        expect(() => assertLaneCapacity(config)).toThrow(
            'A belt lane is asked for more than it carries at the target: Inserters 1 and 3 take 140 a second from lane 1 of belt 1, which carries 120.');
        expect(() => assertLaneCapacity(gears({ items_per_second: 60, machines: 2 }))).not.toThrow();
    });

    it('checks each lane of a belt with two items on its own', () => {
        // an electronic circuit takes 1 iron plate and 3 copper cables: 30 a second take 30 plates and 90 cables
        const circuits = (items_per_second: number, cable_stack = 4): Config => ({
            setpoint: { item: { name: "electronic-circuit", quality: "normal" }, items_per_second, copies: 1 },
            machines: [{ id: 1, recipe: { name: 'electronic-circuit', quality: 'normal' as const }, productivity: 0, crafting_speed: 1000 }],
            belts: [
                { id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4, lane_end: { kind: 'infinite' } }, { ingredient: { name: "copper-cable", quality: "normal" }, stack_size: cable_stack, lane_end: { kind: 'infinite' } }] },
                belt(2, ['electronic-circuit', 'electronic-circuit']),
            ],
            inserters: [inserter(1, { type: 'belt', id: 1 }, { type: 'machine', id: 1 }), inserter(2, { type: 'machine', id: 1 }, { type: 'belt', id: 2 })],
        });
        expect(laneCapacityIssues(circuits(40))).toEqual([]);
        expect(issuesOf(circuits(40, 2))).toEqual([
            { kind: 'take', belt_id: 1, lanes: [2], inserter_ids: [1], items_per_second: 120, capacity_per_second: 60 },
        ]);
        expect(issuesOf(circuits(41))).toEqual([
            { kind: 'take', belt_id: 1, lanes: [2], inserter_ids: [1], items_per_second: 123, capacity_per_second: 120 },
        ]);
    });

    it('lets a take of an item on both lanes use both', () => {
        const both = (takes: number) => gears({ items_per_second: takes / 2, input: belt(1, ['iron-plate', 'iron-plate']) });
        expect(laneCapacityIssues(both(240))).toEqual([]);
        expect(issuesOf(both(242))).toEqual([
            { kind: 'take', belt_id: 1, lanes: [1, 2], inserter_ids: [1], items_per_second: 242, capacity_per_second: 240 },
        ]);
        expect(() => assertLaneCapacity(both(242))).toThrow('Inserter 1 takes 242 a second from both lanes of belt 1, which carry 240.');
    });
});

describe('drops onto a lane', () => {
    it.each([
        ['express-transport-belt', 3, 67.5],
        ['turbo-transport-belt', 4, 120],
    ] as const)('%s at stack %i allows up to %d items a second on lane 2', (type, stack, capacity) => {
        const output = belt(2, ['iron-gear-wheel', 'iron-gear-wheel'], type, stack);
        output.lanes[0].stack_size = 1;
        const config = (drops: number) => gears({ items_per_second: drops, drop_lane: 2, input: 'chest', output });
        expect(laneCapacityIssues(config(capacity - 0.25))).toEqual([]);
        expect(laneCapacityIssues(config(capacity))).toEqual([]);
        expect(issuesOf(config(capacity + 0.25))).toEqual([
            { kind: 'drop', belt_id: 2, lanes: [2], inserter_ids: [2], items_per_second: capacity + 0.25, capacity_per_second: capacity },
        ]);
    });

    it('reads an either-lane belt as both lanes for its drops, since a drop can land on either side', () => {
        const config = (drops: number) => gears({ items_per_second: drops, machines: 2, input: 'chest' });
        expect(laneCapacityIssues(config(120))).toEqual([]);
        expect(issuesOf(config(241))).toEqual([
            { kind: 'drop', belt_id: 2, lanes: [1, 2], inserter_ids: [2, 4], items_per_second: 241, capacity_per_second: 240 },
        ]);
        expect(() => assertLaneCapacity(config(241))).toThrow('Inserters 2 and 4 drop 241 a second onto both lanes of belt 2, which carry 240.');
    });

    it('gives an output belt with its item on lane 1 only one lane where its drops name no spot', () => {
        // a belt the site made with one lane picked: its other lane is empty, so the drops fill lane 1 only
        const config = (lanes: [string, string]) => gears({ items_per_second: 160, machines: 2, input: 'chest', output: belt(2, lanes) });
        expect(issuesOf(config(['iron-gear-wheel', '']))).toEqual([
            { kind: 'drop', belt_id: 2, lanes: [1], inserter_ids: [2, 4], items_per_second: 160, capacity_per_second: 120 },
        ]);
        expect(laneCapacityIssues(config(['iron-gear-wheel', 'iron-gear-wheel']))).toEqual([]);
    });

    it('checks the takes and the drops on one belt apart', () => {
        // a lane of iron plates taken (120 of 120 fits) and a lane of gears at stack 1 dropped onto (60 of 30 does not)
        const config: Config = {
            setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 60, copies: 1 },
            machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, productivity: 0, crafting_speed: 1000 }],
            belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4, lane_end: { kind: 'infinite' } }, { ingredient: { name: "iron-gear-wheel", quality: "normal" }, stack_size: 1 }] }],
            inserters: [inserter(1, { type: 'belt', id: 1 }, { type: 'machine', id: 1 }), inserter(2, { type: 'machine', id: 1 }, { type: 'belt', id: 1 })],
        };
        expect(issuesOf(config)).toEqual([
            { kind: 'drop', belt_id: 1, lanes: [2], inserter_ids: [2], items_per_second: 60, capacity_per_second: 30 },
        ]);
    });
});

describe('copies', () => {
    it('refuses one unit over capacity whatever the copies', () => {
        expect(issuesOf(gears({ items_per_second: 3 * 61, copies: 3 }))).toEqual([
            { kind: 'take', belt_id: 1, lanes: [1], inserter_ids: [1], items_per_second: 122, capacity_per_second: 120 },
        ]);
    });

    it('refuses the takes of copies that share a lane above its supply rate', () => {
        // 3 copies of a unit that takes 96 plates a second of a lane of 120: 288 if they share it
        const config = gears({ items_per_second: 3 * 48, copies: 3 });
        expect(laneCapacityIssues(config)).toEqual([]);
        expect(lanesSharedByCopies(config)).toEqual([]);
        expect(sharedLaneSupplyIssues(config)).toEqual([
            { belt_id: 1, lanes: [1], inserter_ids: [1], copies: 3, per_copy: false, items_per_second: 96, supply_per_second: 120 },
        ]);
        expect(() => assertLaneCapacity(config)).toThrow(SharedLaneSupplyError);
        expect(() => assertLaneCapacity(config)).toThrow('The 3 copies share lane 1 of belt 1. Together they take 3 × 96 = 288 a second '
            + 'from it. Its supply rate is 120 a second. Set the lane to per copy if the copies do not share it. If they share it, use a smaller number of copies.');
    });

    it('holds the takes against a stated supply rate, and the takes of one copy against a lane that is per copy', () => {
        const fed = (lane: Record<string, unknown>, copies: number) => {
            const config = gears({ items_per_second: copies * 48, copies });
            return { ...config, belts: config.belts.map(it => it.id !== 1 ? it : { ...it, lanes: [{ ...it.lanes[0], ...lane }, it.lanes[1]] }) } as Config;
        };
        expect(sharedLaneSupplyIssues(fed({ sharing: 'per_copy' }, 3))).toEqual([]);
        expect(sharedLaneSupplyIssues(fed({ supply_rate: 100 }, 1))).toEqual([]);
        expect(() => assertLaneCapacity(fed({ sharing: 'per_copy', supply_rate: 90 }, 3))).toThrow('Lane 1 of belt 1 is per copy. '
            + 'Each copy takes 96 a second from its lane, and the supply rate of the lane is 90 a second. Raise the supply rate, or lower the target.');
        expect(() => assertLaneCapacity(fed({ supply_rate: 90 }, 1))).toThrow('The build takes 96 a second from lane 1 of belt 1, and its supply rate '
            + 'is 90 a second. Raise the supply rate, or lower the target.');
    });

    it('refuses nothing at the supply rate summed, with fractional copies, or with one copy', () => {
        // 2.5 copies of a unit taking 48 plates a second: 120, the lane's capacity
        expect(() => assertLaneCapacity(gears({ items_per_second: 60, copies: 2.5 }))).not.toThrow();
        expect(() => assertLaneCapacity(gears({ items_per_second: 60.5, copies: 2.5 }))).toThrow('Together they take 2.5 × 48.4 = 121 a second from it. Its supply rate is 120 a second.');
        expect(() => assertLaneCapacity(gears({ items_per_second: 60, copies: 1 }))).not.toThrow();
    });

    it('only warns when the drops of the copies summed are over capacity, and not on a lane that is per copy', () => {
        // 3 copies of a unit that drops 60 gears a second onto lane 1 of belt 2, of 120
        const config = gears({ items_per_second: 3 * 60, copies: 3, drop_lane: 1, output: belt(2, ['iron-gear-wheel', 'iron-gear-wheel']) });
        expect(lanesSharedByCopies(config).map(issue => [issue.kind, issue.belt_id, issue.lanes, issue.items_per_second])).toEqual([['drop', 2, [1], 60]]);
        expect(laneSharedByCopiesWarning(config)).toBe('If the 3 copies share the iron gear wheel lane (lane 1 of belt 2), they drop 1.50 times what it carries '
            + '(3 × 60 = 180 a second, of 120). This is only a warning. If each copy has a lane of its own, set the lane to per copy.');
        const warned: string[] = [];
        warnLanesSharedByCopies(config, { log: () => { }, warn: (message: string) => warned.push(message), error: () => { }, debug: () => { } });
        expect(warned).toEqual([laneSharedByCopiesWarning(config)]);
        const own = { ...config, belts: config.belts.map(it => it.id !== 2 ? it : { ...it, lanes: it.lanes.map(lane => ({ ...lane, sharing: 'per_copy' as const })) as typeof it.lanes }) };
        expect(laneSharedByCopiesWarning(own)).toBeNull();
    });

    it('warns of the drops of the copies onto an either-lane belt, per copy: nothing says its other side is', () => {
        // 3 copies of a unit that drops 100 gears a second onto belt 2, whose drops can land on both sides, of 240
        const config = gears({ items_per_second: 3 * 100, copies: 3, input: 'chest' });
        const own = { ...config, belts: config.belts.map(it => it.id !== 2 ? it : { ...it, lanes: [{ ...it.lanes[0], sharing: 'per_copy' as const }, it.lanes[1]] }) } as Config;
        for (const build of [config, own]) {
            expect(lanesSharedByCopies(build).map(issue => [issue.kind, issue.belt_id, issue.lanes, issue.items_per_second])).toEqual([['drop', 2, [1, 2], 100]]);
        }
    });

    it('gives no warning for a config whose plan cannot be made', () => {
        expect(laneSharedByCopiesWarning({ ...gears({ items_per_second: 60, copies: 3 }), inserters: [] })).toBeNull();
    });
});

describe('the side a drop lands on, on an either-lane belt', () => {
    /** The warning's lanes: belt, lanes, inserters, a copy's drop to two decimals, what the lanes carry */
    const warned = (config: Config) => lanesSharedByCopies(config).map(issue =>
        [issue.belt_id, issue.lanes, issue.inserter_ids, Math.round(issue.items_per_second * 100) / 100, issue.capacity_per_second]);
    const perCopy = (config: Config): Config => ({ ...config, belts: config.belts.map(it => it.id !== 2 ? it
        : { ...it, lanes: [{ ...it.lanes[0], sharing: 'per_copy' as const }, it.lanes[1]] }) } as Config);

    it('warns when the copies drop more onto one side than a lane carries', () => {
        // 3 copies of a unit that drops 53.33 gears a second, all on the right side: 160 on a lane of 120
        expect(warned(gears({ items_per_second: 160, copies: 3, input: 'chest', side: RIGHT_SIDE }))).toEqual([[2, [1], [2], 53.33, 120]]);
        expect(laneSharedByCopiesWarning(gears({ items_per_second: 160, copies: 3, input: 'chest', side: RIGHT_SIDE }))).toBe(
            'If the 3 copies share the iron gear wheel lane (lane 1 of belt 2), they drop 1.33 times what it carries (3 × 53.33 = 160 a second, of 120). '
            + 'This is only a warning. If each copy has a lane of its own, set the lane to per copy.');
        // the left side lands on lane 2, which the belt leaves empty: the warning names that lane
        expect(warned(gears({ items_per_second: 160, copies: 3, input: 'chest', side: LEFT_SIDE }))).toEqual([[2, [2], [2], 53.33, 120]]);
        expect(laneSharedByCopiesWarning(gears({ items_per_second: 160, copies: 3, input: 'chest', side: LEFT_SIDE }))).toContain(
            'If the 3 copies share lane 2 of the iron gear wheel belt (belt 2), they drop 1.33 times what it carries');
        // and so where the drops name no spot on a belt that lists its item on lane 1 only
        const listed = belt(2, ['iron-gear-wheel', '']);
        expect(warned(gears({ items_per_second: 160, copies: 3, input: 'chest', output: listed, side: LEFT_SIDE }))).toEqual([[2, [2], [2], 53.33, 120]]);
        expect(warned(gears({ items_per_second: 160, copies: 3, input: 'chest', output: listed, side: RIGHT_SIDE }))).toEqual([[2, [1], [2], 53.33, 120]]);
        expect(warned(gears({ items_per_second: 160, copies: 3, input: 'chest', output: listed }))).toEqual([[2, [1], [2], 53.33, 120]]);
    });

    it('says nothing when each side is within a lane', () => {
        expect(warned(gears({ items_per_second: 100, copies: 3, input: 'chest', side: RIGHT_SIDE }))).toEqual([]);
        // two machines a copy, one on each side: 105 a second on each side, 210 in all, more than one lane carries
        expect(warned(gears({ items_per_second: 210, copies: 3, machines: 2, input: 'chest', side: machine => machine === 1 ? RIGHT_SIDE : LEFT_SIDE }))).toEqual([]);
    });

    it('reads the drop as on both lanes where its side is not known', () => {
        const unknown: [string, Side][] = [
            ['no direction', { belt_direction: 0 }],
            ['no belt direction', { direction: 4 }],
            ['end-on', { direction: 8, belt_direction: 0 }],
            ['end-on, from the other end', { direction: 0, belt_direction: 0 }],
            ['a direction that is not cardinal', { direction: 2, belt_direction: 0 }],
            ['a belt direction that is not cardinal', { direction: 4, belt_direction: 6 }],
            ['a side-loaded drop', { ...RIGHT_SIDE, drop_capture: { status: 'side-loaded', tiles: 3 } }],
        ];
        for (const [, side] of unknown) {
            expect(warned(gears({ items_per_second: 160, copies: 3, input: 'chest', side }))).toEqual([]);
            // 300 a second is over both lanes together
            expect(warned(gears({ items_per_second: 300, copies: 3, input: 'chest', side }))).toEqual([[2, [1, 2], [2], 100, 240]]);
        }
    });

    it('reads the side on an either-lane belt, whose drops name no lane', () => {
        // the drops onto an either-lane belt name no lane, whichever side they are on (`drop_lane` is not read)
        const drop_lane = 1;
        expect(warned(gears({ items_per_second: 160, copies: 3, input: 'chest', side: LEFT_SIDE, drop_lane }))).toEqual([[2, [2], [2], 53.33, 120]]);
        expect(warned(gears({ items_per_second: 160, copies: 3, input: 'chest', side: RIGHT_SIDE, drop_lane }))).toEqual([[2, [1], [2], 53.33, 120]]);
        expect(warned(gears({ items_per_second: 210, copies: 3, machines: 2, input: 'chest', drop_lane,
            side: machine => machine === 1 ? RIGHT_SIDE : LEFT_SIDE }))).toEqual([]);
        expect(warned(gears({ items_per_second: 160, copies: 3, input: 'chest', drop_lane }))).toEqual([]);
    });

    it('reads the side on a belt that lists two lanes where the drop names none, and never where the configuration states its output belt', () => {
        const two = belt(2, ['iron-gear-wheel', 'iron-gear-wheel']);
        expect(warned(gears({ items_per_second: 160, copies: 3, input: 'chest', output: two, side: LEFT_SIDE }))).toEqual([[2, [2], [2], 53.33, 120]]);
        expect(warned(gears({ items_per_second: 160, copies: 3, input: 'chest', output: two, side: LEFT_SIDE, drop_lane: 1 }))).toEqual([[2, [1], [2], 53.33, 120]]);
        expect(warned(gears({ items_per_second: 160, copies: 3, input: 'chest', output: two }))).toEqual([]);
        for (const output of [undefined, two]) {
            const stated = (copies: number) => ({ ...gears({ items_per_second: 130 * copies, copies, input: 'chest', output, side: RIGHT_SIDE }),
                output_belt: { stretches: [{ points: [{ x: 0, y: 0 }] }] } }) as unknown as Config;
            expect(warned(stated(1))).toEqual([]);
            expect(oneSideOverfilledWarning(stated(1))).toBeNull();
        }
    });

    it('takes a lane that is per copy as both sides of an either-lane belt', () => {
        expect(warned(perCopy(gears({ items_per_second: 160, copies: 3, input: 'chest', side: RIGHT_SIDE })))).toEqual([]);
        expect(warned(perCopy(gears({ items_per_second: 160, copies: 3, input: 'chest', side: LEFT_SIDE })))).toEqual([]);
        expect(warned(perCopy(gears({ items_per_second: 2 * 160, copies: 3, machines: 2, input: 'chest',
            side: machine => machine === 1 ? RIGHT_SIDE : LEFT_SIDE })))).toEqual([]);
    });

    it('warns of two copies that drop more onto one side than a lane carries, which one unit is not refused for', () => {
        // 2 copies of a unit that drops 130 gears a second onto one side, from two machines
        const config = gears({ items_per_second: 260, copies: 2, machines: 2, input: 'chest', side: RIGHT_SIDE });
        expect(warned(config)).toEqual([[2, [1], [2, 4], 130, 120]]);
        expect(laneSharedByCopiesWarning(config)).toContain('(2 × 130 = 260 a second, of 120)');
        expect(laneCapacityIssues(config)).toEqual([]);
        expect(lanesExactlyFull(config)).toEqual([]);
        // the copies' warning tells of the lane, though one copy alone is over it too
        expect(oneSideOverfilledWarning(config)).toBeNull();
        // one copy of it: a warning of its own and no refusal
        const one = gears({ items_per_second: 130, copies: 1, machines: 2, input: 'chest', side: RIGHT_SIDE });
        expect(warned(one)).toEqual([]);
        expect(sidesOverfilledByOneCopy(one).map(issue => issue.inserter_ids)).toEqual([[2, 4]]);
        expect(laneCapacityIssues(one)).toEqual([]);
    });

    it('warns of each copy, not of the copies, over one side of a lane that is per copy', () => {
        for (const [side, lane] of [[RIGHT_SIDE, 'the iron gear wheel lane (lane 1 of belt 2)'], [LEFT_SIDE, 'lane 2 of the iron gear wheel belt (belt 2)']] as const) {
            const config = perCopy(gears({ items_per_second: 260, copies: 2, machines: 2, input: 'chest', side }));
            expect(warned(config)).toEqual([]);
            expect(oneSideOverfilledWarning(config)).toBe(`The inserters of each copy drop 1.08 times what ${lane} carries (130 a second, of 120). `
                + 'This is only a warning. Put some of them on the other side of the belt.');
            expect(laneCapacityIssues(config)).toEqual([]);
        }
    });

    describe('one copy over one side', () => {
        const two = belt(2, ['iron-gear-wheel', 'iron-gear-wheel']);
        const text = (lane: string) => `The inserters drop 1.08 times what ${lane} carries (130 a second, of 120). `
            + 'This is only a warning. Put some of them on the other side of the belt.';

        it.each([
            ['its item on lane 1 only', undefined, 'lane 2 of the iron gear wheel belt (belt 2)'],
            ['its item on both lanes', two, 'the iron gear wheel lane (lane 2 of belt 2)'],
        ])('is warned of, and not refused, on a belt with %s', (_, output, left_lane) => {
            const one = (side?: Side) => gears({ items_per_second: 130, input: 'chest', output, side });
            expect(oneSideOverfilledWarning(one(RIGHT_SIDE))).toBe(text('the iron gear wheel lane (lane 1 of belt 2)'));
            expect(oneSideOverfilledWarning(one(LEFT_SIDE))).toBe(text(left_lane));
            expect(() => assertLaneCapacity(one(LEFT_SIDE))).not.toThrow();
            expect(laneSharedByCopiesWarning(one(RIGHT_SIDE))).toBeNull();
            // exactly full is not over
            expect(oneSideOverfilledWarning(gears({ items_per_second: 120, input: 'chest', output, side: RIGHT_SIDE }))).toBeNull();
            const warnings: string[] = [];
            warnLanesSharedByCopies(one(RIGHT_SIDE), { log: () => { }, warn: (message: string) => warnings.push(message), error: () => { }, debug: () => { } });
            expect(warnings).toEqual([oneSideOverfilledWarning(one(RIGHT_SIDE))]);
        });

        it('is left to the refusal where the drops name the lane', () => {
            const given = gears({ items_per_second: 130, input: 'chest', output: two, side: RIGHT_SIDE, drop_lane: 1 });
            expect(() => assertLaneCapacity(given)).toThrow(LaneCapacityError);
            expect(oneSideOverfilledWarning(given)).toBeNull();
        });

        it.each([['its item on lane 1 only', undefined], ['its item on both lanes', two]])('is not said where both sides fit or a side is not known, on a belt with %s', (_, output) => {
            expect(oneSideOverfilledWarning(gears({ items_per_second: 200, machines: 2, input: 'chest', output,
                side: machine => machine === 1 ? RIGHT_SIDE : LEFT_SIDE }))).toBeNull();
            for (const side of [undefined, { direction: 8, belt_direction: 0 }, { ...RIGHT_SIDE, drop_capture: { status: 'side-loaded' as const, tiles: 3 } }]) {
                expect(oneSideOverfilledWarning(gears({ items_per_second: 130, input: 'chest', output, side }))).toBeNull();
            }
        });

        it('is told once where the copies are also over both lanes with a drop of unknown side', () => {
            // each copy: 130 on lane 1 and 65 of unknown side, on a belt that is per copy
            const config = perCopy(gears({ items_per_second: 585, copies: 3, machines: 3, input: 'chest', side: machine => machine === 3 ? undefined : RIGHT_SIDE }));
            expect(sidesOverfilledByOneCopy(config).map(issue => [issue.lanes, issue.inserter_ids])).toEqual([[[1], [2, 4]]]);
            expect(warned(config)).toEqual([]);
        });
    });

    it('holds the drops of a known side to their lane and those of an unknown side to both', () => {
        // three machines a copy, 25 a second each: two on the right side, 150 of 120 there, and one of unknown side
        expect(warned(gears({ items_per_second: 225, copies: 3, machines: 3, input: 'chest',
            side: machine => machine === 3 ? undefined : RIGHT_SIDE }))).toEqual([[2, [1], [2, 4], 50, 120]]);
        // one on each side and one of unknown side, 30 a second each: 90 on each side, 270 on both lanes, of 240
        expect(warned(gears({ items_per_second: 270, copies: 3, machines: 3, input: 'chest',
            side: machine => machine === 1 ? RIGHT_SIDE : machine === 2 ? LEFT_SIDE : undefined }))).toEqual([[2, [1, 2], [2, 4, 6], 90, 240]]);
    });

    it('makes one issue of the heavier side where both sides of one belt are over', () => {
        // two machines a copy on the right side and one on the left, 45 a second each: 270 and 135 of 120
        expect(warned(gears({ items_per_second: 405, copies: 3, machines: 3, input: 'chest',
            side: machine => machine === 3 ? LEFT_SIDE : RIGHT_SIDE }))).toEqual([[2, [1], [2, 4, 6], 90, 120]]);
    });

    it('warns of no other sample than utility science 320', async () => {
        const said: string[] = [];
        for (const [name, file] of Object.entries(config_paths)) {
            const config = await loadConfigFromFile(file);
            if (laneSharedByCopiesWarning(config) !== null || oneSideOverfilledWarning(config) !== null) said.push(name);
        }
        expect(said).toEqual(['UTILITY_SCIENCE_320_METERED_TAKERS']);
    });

    describe('on the utility science 320 sample', () => {
        // belt 3 lists its item on both lanes and its drops name no spot: they face so that they land on lane 2
        it('warns of the lane of belt 4 and of lane 2 of belt 3', async () => {
            const config = await loadConfigFromFile(config_paths.UTILITY_SCIENCE_320_METERED_TAKERS);
            expect(warned(config)).toEqual([[3, [2], [11, 18, 19], 53.33, 120], [4, [1], [1, 4, 13], 53.33, 120]]);
            expect(laneSharedByCopiesWarning(config)).toBe(
                'If the 3 copies share the utility science pack lane (lane 2 of belt 3), they drop 1.33 times what it carries (3 × 53.33 = 160 a second, of 120). '
                + 'If the 3 copies share the utility science pack lane (lane 1 of belt 4), they drop 1.33 times what it carries (3 × 53.33 = 160 a second, of 120). '
                + 'This is only a warning. If each copy has a lane of its own, set the lane to per copy.');
        });

        it('gives the Build check the inserters of both belts', async () => {
            // the live editor's chips are the inserters of the issues, each once, in order
            const config = await loadConfigFromFile(config_paths.UTILITY_SCIENCE_320_METERED_TAKERS);
            expect([...new Set(lanesSharedByCopies(config).flatMap(issue => issue.inserter_ids))].sort((a, b) => a - b)).toEqual([1, 4, 11, 13, 18, 19]);
        });
    });
});

describe('lanes exactly full', () => {
    it('says so of the lanes the drops of the copies fill exactly, here both lanes of an either-lane belt', () => {
        // 2 copies of a unit that drops 120 gears a second on a belt of 2 x 120
        const config = gears({ items_per_second: 240, copies: 2 });
        expect(lanesExactlyFull(config).map(issue => [issue.kind, issue.belt_id, issue.lanes, issue.items_per_second, issue.capacity_per_second])).toEqual([['drop', 2, [1, 2], 120, 240]]);
        expect(lanesExactlyFullWarning(config)).toBe('Both lanes of the iron gear wheel belt (belt 2) are exactly full at the target: the 2 copies drop 2 × 120 = 240 a second onto lanes that carry 240. '
            + 'Nothing is left over, so every hand has to land in a gap the others leave, and a wait is not made up later.');
    });

    it('says so of one lane, and of a build of one copy', () => {
        const lane = gears({ items_per_second: 120, copies: 3, drop_lane: 1, output: belt(2, ['iron-gear-wheel', 'iron-gear-wheel']) });
        expect(lanesExactlyFullWarning(lane)).toBe('The iron gear wheel lane (lane 1 of belt 2) is exactly full at the target: the 3 copies drop 3 × 40 = 120 a second onto a lane that carries 120. '
            + 'Nothing is left over, so every hand has to land in a gap the others leave, and a wait is not made up later.');
        expect(lanesExactlyFullWarning(gears({ items_per_second: 240 }))).toBe('Both lanes of the iron gear wheel belt (belt 2) are exactly full at the target: the build drops 240 a second onto lanes that carry 240. '
            + 'Nothing is left over, so every hand has to land in a gap the others leave, and a wait is not made up later.');
    });

    it('says nothing below capacity, above it, of takes, or of a config whose plan cannot be made', () => {
        expect(lanesExactlyFullWarning(gears({ items_per_second: 239, copies: 2 }))).toBeNull();
        expect(lanesExactlyFullWarning(gears({ items_per_second: 242, copies: 2 }))).toBeNull();
        // 60 gears a second take 120 plates a second from lane 1, which carries 120: a take, not told
        expect(lanesExactlyFullWarning(gears({ items_per_second: 60 }))).toBeNull();
        expect(lanesExactlyFullWarning({ ...gears({ items_per_second: 240, copies: 2 }), inserters: [] })).toBeNull();
    });
});

describe('where it runs', () => {
    // the one inserter brings at most 87.27 iron plates a second (a hand of 16 every 11 ticks), less than the lane's 120:
    // the feasibility pass refuses 61 gears a second (122 plates) for the inserter before the lane check sees the lane
    it('Check refuses a lane over capacity in one unit: the feasibility pass first, the lane check behind it', () => {
        expect(() => validateConfig(gears({ items_per_second: 61 }))).toThrow(FeasibilityError);
        expect(issuesOf(gears({ items_per_second: 61 }))).toEqual([
            { kind: 'take', belt_id: 1, lanes: [1], inserter_ids: [1], items_per_second: 122, capacity_per_second: 120 },
        ]);
        expect(() => validateConfig(gears({ items_per_second: 43 }))).not.toThrow();
    });

    // four machines drop 130 gears a second onto lane 1 of belt 2, which lists gears on both lanes: the feasibility pass
    // holds a drop to the belt's two sides, 240 a second, and passes it (4 hands of 16 every 11 ticks bring 349.09 plates of the 260 and take 349.09
    // gears out); the lane check counts the drops on the lane they name, 130 of its 120, and refuses it. The machines
    // differ in speed, so that the copies check does not take them for four copies of one
    it('Check refuses drops over a lane\'s capacity that the feasibility pass lets through: the lane check behind it', () => {
        const dropping = (items_per_second: number) => {
            const config = gears({ items_per_second, machines: 4, input: 'chest', drop_lane: 1, output: belt(2, ['iron-gear-wheel', 'iron-gear-wheel']) });
            config.machines = config.machines.map(machine => ({ ...machine, crafting_speed: 1000 + machine.id }));
            return config;
        };
        expect(feasibilityIssuesOf(dropping(130))).toEqual([]);
        expect(() => validateConfig(dropping(130))).toThrow(LaneCapacityError);
        expect(() => validateConfig(dropping(130))).toThrow('Inserters 2, 4, 6 and 8 drop 130 a second onto lane 1 of belt 2, which carries 120.');
        expect(() => validateConfig(dropping(120))).not.toThrow();
    });

    it('lets the feasibility pass refuse a target the machines cannot make before the lane check', () => {
        const slow = gears({ items_per_second: 1000 });
        slow.machines = slow.machines.map(machine => ({ ...machine, crafting_speed: 1 }));
        expect(() => validateConfig(slow)).toThrow('Machine 1 (iron gear wheel) crafts at most 2 a second. The target needs 1000 crafts a second of it');
    });

    it('refuses no sample with a lane over capacity in one unit', async () => {
        for (const sample of [config_paths.LDS_240, config_paths.MILITARY_SCIENCE_240, config_paths.INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK]) {
            expect(laneCapacityIssues(await loadConfigFromFile(sample))).toEqual([]);
        }
        // agricultural science 250 gives each copy a bioflux lane of its own on each of its two belts: shared, its five copies
        // would take 80 of 120 on belt 1 and 100 of 120 on belt 2, so neither is over its supply
        const agricultural = await loadConfigFromFile(config_paths.AGRICULTURAL_SCIENCE_250);
        expect(sharedLaneSupplyIssues(agricultural)).toEqual([]);
        const shared = { ...agricultural, belts: agricultural.belts.map(belt => ({ ...belt,
            lanes: belt.lanes.map(({ sharing: _sharing, ...lane }) => lane) as typeof belt.lanes })) } as Config;
        expect(sharedLaneSupplyIssues(shared).map(issue => [issue.belt_id, issue.lanes, issue.items_per_second * issue.copies, issue.supply_per_second]))
            .toEqual([]);
        expect(laneSharedByCopiesWarning(await loadConfigFromFile(config_paths.ADVANCED_CIRCUIT_240))).toBeNull();
    });
});

describe('the feed of a lane that is per copy', () => {
    it('is what the inserters of one copy take from it, and none is told for a lane the copies share', () => {
        const config = gears({ items_per_second: 3 * 48, copies: 3 });
        const own = { ...config, belts: config.belts.map(it => it.id !== 1 ? it : { ...it, lanes: [{ ...it.lanes[0], sharing: 'per_copy' as const }, it.lanes[1]] }) } as Config;
        expect(onePerCopyFeeds(config)).toEqual([]);
        expect(onePerCopyFeeds(own)).toEqual([{ belt_id: 1, lanes: [1], inserter_ids: [1], items_per_second: 96 }]);
        expect(describeOnePerCopyFeed(onePerCopyFeeds(own)[0])).toBe('Lane 1 of belt 1 is per copy. The lane of each copy needs a supply rate '
            + 'of at least 96 a second, which the inserters of one copy take from it.');
    });
});

describe('the rates a lane states', () => {
    const stated = (lane: Record<string, unknown>) => {
        const config = gears({ items_per_second: 10 });
        return { ...config, belts: config.belts.map(it => it.id !== 1 ? it : { ...it, lanes: [{ ...it.lanes[0], ...lane }, it.lanes[1]] }) } as Config;
    };

    it('refuses a supply rate above what the lane can carry, and lets one at it through', () => {
        expect(laneRateIssues(stated({ supply_rate: 120, lane_end: { kind: 'infinite' } }))).toEqual([]);
        expect(laneRateIssues(stated({ supply_rate: 120.5, lane_end: { kind: 'infinite' } }))).toEqual([
            { belt_id: 1, lane: 1, fact: 'supply rate', items_per_second: 120.5, capacity_per_second: 120 },
        ]);
        expect(() => assertLaneCapacity(stated({ supply_rate: 130 }))).toThrow(LaneRateError);
        expect(() => assertLaneCapacity(stated({ supply_rate: 130 }))).toThrow('Lane 1 of belt 1 states a supply rate of 130 a second. '
            + 'The lane can carry 120 a second. Lower the rate, or remove it to use what the lane can carry.');
    });

    it('refuses a lane end beside a consumption rate: the consumption rate states what leaves the end of an export lane', () => {
        const config = gears({ items_per_second: 10 });
        const exported = (lane: Record<string, unknown>) => ConfigSchema.safeParse({ ...config, belts: config.belts.map(it => it.id !== 2 ? it
            : { ...it, strategy: 'export', lanes: [{ ...it.lanes[0], consumption_per_second: 5, ...lane }, it.lanes[1]] }) });
        expect(exported({}).success).toBe(true);
        const refused = exported({ lane_end: { kind: 'dead_end' } });
        expect(refused.success).toBe(false);
        expect(refused.error?.issues.map(issue => [issue.path.join('.'), issue.message])).toEqual([['belts.1.lanes.0.lane_end',
            'Lane 1 of belt 2 states a consumption rate and a lane end. The consumption rate states what leaves the end of the lane. Remove the lane end.']]);
    });
});
