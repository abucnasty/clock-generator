// The core's count of the wake-ups and counters of a recording (the run option `wake_count`: clock-generator-core
// recording/wake_count.rs) against the one made here from the same recording (inserter-counters.ts `countersOfStock`), which is the
// reference: every figure has to be the same number, to the last bit.
import { expect, test } from 'vitest';
import { config_paths } from '../../src/config/config-paths';
import { loadConfigFromFile } from '../../src/config/loader';
import { ConfigSchema, type Config } from '../../src/config/schema';
import { itemRef } from '../../src/data/item-ref';
import { windowMap } from '../../src/crafting/installation';
import { quiet } from '../../src/crafting/generate-blueprint-test-helpers';
import { countedInserters, countersOfStock, inserterEnds } from '../../src/crafting/wake-ups/inserter-counters';
import type { StockDetail } from '../../src/crafting/wake-ups/machine-stock';
import { verifiedStockOf } from '../../src/crafting/plan/core-result-stock';
import { currentRunBackend } from '../../src/crafting/plan/run-backend';
import { runBuild } from '../../src/crafting/plan/unclocked-run-build';
import { judgeSharedLanes } from '../../src/crafting/shared-lanes/shared-lane-verdict';
import { wakeUpsOfStock } from '../../src/crafting/wake-ups/wake-ups';
import { clockBuildInputs } from '../../src/crafting/trial/trial-core';
import { FREE_RUNNING_CHECK_TICKS, longRunInputsOf, longRunOfFreeRunningBuild } from '../../src/crafting/trial/trial-long-run';
import { longRunCounts, wakeCountOf, wakeCountOver, wakeCountRequestOf } from '../../src/crafting/wake-ups/wake-count';
import { loadCore, openCoreJob } from '../../src/node';
import { automationRow } from '../../src/test-data/automation-row';
import { clockOfAnotherStrategyOf } from '../configs/recorded-clock';
import { twoRecyclers, type Recycler } from '../configs/two-recyclers';
import { askingMembers, coreAddonFile } from './core-backend';

type Request = { config: string; options: string; copies?: string; members: Record<string, boolean> };

/** The requests that `work` makes, in their order */
function requestsOf(work: () => void): Request[] {
    const backend = currentRunBackend()!;
    const original = backend.core;
    const requests: Request[] = [];
    backend.core = { run: text => { requests.push({ members: {}, ...JSON.parse(text) }); return original.run(text); } };
    try { work(); } finally { backend.core = original; }
    return requests;
}

/** The answers of one job of their own to requests in turn */
function answersTo(requests: Request[]): any[] {
    const job = openCoreJob(loadCore(coreAddonFile()));
    try {
        return requests.map(request => {
            const answer = JSON.parse(job.call.run(JSON.stringify(request)));
            expect(answer.refused).toBeUndefined();
            return answer;
        });
    } finally { job.close(); }
}

const withOptions = (request: Request, more: object): Request => ({ ...request, options: JSON.stringify({ ...JSON.parse(request.options), ...more }) });

async function clockOf(name: keyof typeof config_paths) {
    const { windows, window_cycle_ticks } = clockOfAnotherStrategyOf(`config-${name}`);
    return { config: await loadConfigFromFile(config_paths[name]), windows: windowMap(windows), period: window_cycle_ticks };
}

const longRunOf = ({ config, windows, period }: Awaited<ReturnType<typeof clockOf>>, detail: StockDetail) =>
    longRunOfFreeRunningBuild(config, windows, period, 1, quiet, FREE_RUNNING_CHECK_TICKS, {}, detail)!;

/** Expects the count of an answer to be the one made here of its stock, over the ticks it says it counted */
function expectSameCount(config: Config, answer: any) {
    const stock = verifiedStockOf(answer.stock), count = wakeCountOf(answer.wake_count), counted = countedInserters(config);
    const span = { stock, from_tick: count.from_tick, to_tick: count.to_tick };
    expect(wakeCountOver(count, span)).toBe(count);
    expect(longRunCounts(span, config, { count, counted }))
        .toStrictEqual(countersOfStock(stock, counted, count.from_tick, { copies: config.setpoint.copies ?? 1 }, count.to_tick));
    return span;
}

/** Whether an inserter was woken by the hands and drills at a container alone, where no machine stands at that end */
function wokenAtContainer(config: Config, counts: ReturnType<typeof longRunCounts>): boolean {
    const ends_of = new Map(countedInserters(config).map(it => [it.inserter_id, it]));
    return counts.wake_ups.inserters.some(it => {
        const ends = ends_of.get(it.inserter_id)!;
        return it.output_wake_ups_per_minute > 0 && ends.source_container_id != null && !ends.source_placer_ids?.length
            || it.input_wake_ups_per_minute > 0 && ends.sink_container_id != null;
    });
}

const HELD_THROUGH = 'held, held', HELD_AT_START = 'held, empty', HELD_AT_END = 'empty, held';

test.each<[keyof typeof config_paths, string, StockDetail, { proven: boolean; hands: string[]; shared_line: boolean; at_containers?: boolean }]>([
    ['AUTOMATION_SCIENCE_240', 'a repeat that starts and ends with a held hand', 'full', { proven: true, hands: [HELD_THROUGH], shared_line: false }],
    ['INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK', 'pickups from a line with several takers', 'loop-windows', { proven: true, hands: [HELD_THROUGH], shared_line: true }],
    ['IRON_ORE_VOIDER_400_EXACT_SPEED', 'machines that place their results themselves', 'wake-ups', { proven: true, hands: [], shared_line: false }],
    ['IRON_ORE_VOIDER_400_OVERBEACONED', 'inserters asleep at the container a machine places into', 'wake-ups', { proven: true, hands: [], shared_line: false }],
    ['LDS_240', 'part hands from chests that only inserters fill, into machines', 'wake-ups', { proven: true, hands: [HELD_THROUGH], shared_line: false }],
    ['LITHIUM_PLATE_80_SILO_CHEST', 'inserters that take from a silo others fill', 'wake-ups', { proven: true, hands: [], shared_line: false }],
    ['PRODUCTIVITY_MODULE_80_CHEST_CHAIN', 'inserters that wait for room and for items at chests', 'wake-ups', { proven: false, hands: [HELD_THROUGH], shared_line: false, at_containers: true }],
    ['STEEL_PLATE_26_WAGON_CHEST', 'an inserter that takes from a wagon a drill fills', 'wake-ups', { proven: false, hands: [HELD_THROUGH], shared_line: false, at_containers: true }],
    ['STONE_BRICK_HALF_DRILL_BELT', 'no repeat, and a held hand that ends empty', 'wake-ups', { proven: false, hands: [HELD_AT_START], shared_line: false }],
    ['AGRICULTURAL_SCIENCE_250', 'no repeat, machines that feed each other and burn fuel', 'wake-ups', { proven: false, hands: [], shared_line: true }],
])('the core counts a long run as it is counted here: %s, %s', async (name, _what, detail, { proven, hands, shared_line, at_containers }) => {
    const clock = await clockOf(name);
    const long_run = longRunOf(clock, detail);
    expect(long_run.proven).toBe(proven);
    const span = long_run.rateObservation();
    expect(wakeCountOver(long_run.wake_count?.count, span)).toBeDefined();
    const made = longRunCounts(span, clock.config, long_run.wake_count);
    expect(made).toStrictEqual(longRunCounts(span, clock.config, undefined));
    // some of these clocks wake no hand at all; every one of them works
    expect(made.wake_ups.inserters.some(it => it.enabled_share > 0)).toBe(true);
    if (at_containers) expect(wokenAtContainer(clock.config, made)).toBe(true);
    // the recording holds what the case is named for
    const at = (held: number) => held > 0 ? 'held' : 'empty';
    const ends = span.stock.inserters.map(({ held }) => `${at(held[Math.max(1, span.from_tick) - 1])}, ${at(held[span.to_tick - 1])}`);
    expect([HELD_THROUGH, HELD_AT_START, HELD_AT_END].filter(it => ends.includes(it))).toEqual(hands);
    expect(span.stock.inserters.some(it => it.drill_drops !== undefined)).toBe(name === 'STEEL_PLATE_26_WAGON_CHEST');
    expect(long_run.wake_count!.counted.some(it => it.belt_lines?.some(line => line.takers.length > 1))).toBe(shared_line);
});

test('the wakeups by a belt come in the tick after a take from it, and are counted alike', async () => {
    const clock = await clockOf('UTILITY_SCIENCE_320_METERED_TAKERS');
    const long_run = longRunOf(clock, 'wake-ups'), span = long_run.rateObservation(), counts = longRunCounts(span, clock.config, long_run.wake_count);
    expect(wakeCountOver(long_run.wake_count?.count, span)).toBeDefined();
    expect(counts).toStrictEqual(longRunCounts(span, clock.config, undefined));
    const ends = inserterEnds(clock.config), by_belt = new Map<string, number>();
    wakeUpsOfStock(span.stock, ends, span.from_tick, (id, tick, _end, by) => {
        if (by !== 'belt') return;
        by_belt.set(id, (by_belt.get(id) ?? 0) + 1);
        const takers = ends.find(it => it.inserter_id === id)!.belt_lines!.flatMap(line => line.takers);
        const took = span.stock.inserters.filter(it => takers.includes(it.inserter_id) && it.held[tick - 1] > it.held[tick - 2]);
        expect(took.length, `${id} in tick ${tick}`).toBeGreaterThan(0);
    });
    expect(by_belt.size).toBeGreaterThan(0);
    // over a belt it has no other list at its source, so the core counts its wakeups by the belt there
    for (const { inserter_id, output_wake_ups_per_minute } of counts.wake_ups.inserters.filter(it => by_belt.has(it.inserter_id))) {
        expect(output_wake_ups_per_minute).toBe(by_belt.get(inserter_id)! * 3600 / counts.wake_ups.ticks);
    }
});

test('hands that take a part of a stack start their belt with the take of the rest, and are counted alike', () => {
    const gear = itemRef('iron-gear-wheel'), plate = itemRef('iron-plate'), circuit = itemRef('electronic-circuit');
    const ALWAYS = { enable_control: { mode: 'ALWAYS' } }, chest = (id: number) => ({ type: 'chest', id }), machine = (id: number) => ({ type: 'machine', id });
    const config = ConfigSchema.parse({
        setpoint: { item: gear, items_per_second: 1, copies: 1 },
        // machine 2 gets few cables, so inserter 2 waits at the belt with its machine full of plates
        machines: [{ id: 1, recipe: gear, crafting_speed: 1, productivity: 0 }, { id: 2, recipe: circuit, crafting_speed: 1, productivity: 0 }],
        belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: plate, stack_size: 4 }, { ingredient: null, stack_size: 4 }] }],
        chests: [
            { id: 1, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true },
            { id: 2, type: 'infinity-chest', item_filter: [{ item_name: itemRef('copper-cable'), request_count: 200 }] },
        ],
        inserters: [
            // a hand of 3 over stacks of 4: no take is a whole stack
            { id: 1, source: { type: 'belt', id: 1 }, sink: machine(1), stack_size: 3, overrides: ALWAYS },
            { id: 2, source: { type: 'belt', id: 1 }, sink: machine(2), stack_size: 3, overrides: ALWAYS },
            { id: 3, source: machine(1), sink: chest(1), stack_size: 1, overrides: ALWAYS },
            { id: 4, source: machine(2), sink: chest(1), stack_size: 1, overrides: ALWAYS },
            { id: 5, source: chest(2), sink: machine(2), stack_size: 3 },
        ],
    });
    const long_run = longRunOf({ config, windows: windowMap({ 'inserter:5': [{ start: 0, end: 3 }] }), period: 600 }, 'full');
    const span = long_run.rateObservation(), counts = longRunCounts(span, config, long_run.wake_count);
    expect(wakeCountOver(long_run.wake_count?.count, span)).toBeDefined();
    expect(counts).toStrictEqual(longRunCounts(span, config, undefined));
    const taker = span.stock.inserters.find(it => it.inserter_id === 'inserter:1')!.held;
    const takes = taker.map((held, tick) => tick === 0 ? 0 : Math.max(0, held - taker[tick - 1]));
    expect(Math.max(...takes)).toBeLessThan(4);
    const woken: number[] = [];
    wakeUpsOfStock(span.stock, inserterEnds(config), span.from_tick, (id, tick, _end, by) => { if (id === 'inserter:2' && by === 'belt') woken.push(tick); });
    expect(woken.length).toBeGreaterThan(2);
    // inserter 1 takes 4 and a half stacks in 180 ticks. From its first takes, 2 and 1 items, the lane began with a part of 2, so
    // the plates taken so far are 2 more than whole stacks whenever a stack is emptied
    expect(takes.filter(count => count > 0).slice(0, 2)).toEqual([2, 1]);
    let sum = 0;
    const emptied = takes.map(count => (sum += count) % 4 === 2 && count > 0);
    const expected = emptied.flatMap((is, tick) => is && tick >= span.from_tick && tick + 1 < span.to_tick && !emptied[tick - 1] && !emptied[tick - 2] ? [tick + 1] : []);
    expect(woken).toEqual(expected);
});

test('an inserter that waits for items at a rocket silo is woken by the drops there, and is counted alike', async () => {
    // a clock given by hand: the one the record selects has no wakeup at the silo
    const windows = windowMap(Object.fromEntries([
        { ids: [3, 6, 11, 12, 15, 16], ranges: [[1, 36], [218, 253], [433, 468], [650, 685], [865, 900], [1081, 1081]] },
        { ids: [14, 13, 10, 9, 8, 7], ranges: [[60, 65], [153, 158], [246, 251], [340, 345], [433, 438], [526, 531], [619, 624], [712, 717], [805, 810], [898, 903], [991, 996]] },
        { ids: [5, 4], ranges: [[62, 86], [155, 179], [248, 272], [342, 366], [435, 459], [621, 645], [714, 737], [807, 831], [900, 924]] },
        { ids: [2, 1], ranges: [[537, 542], [1002, 1007]] },
    ].flatMap(({ ids, ranges }) => ids.map(id => [`inserter:${id}`, ranges.map(([start, end]) => ({ start, end }))]))));
    const config = await loadConfigFromFile(config_paths.LITHIUM_PLATE_80_SILO_CHEST);
    const long_run = longRunOf({ config, windows, period: 1080 }, 'wake-ups');
    const span = long_run.rateObservation(), counts = longRunCounts(span, config, long_run.wake_count);
    expect(wakeCountOver(long_run.wake_count?.count, span)).toBeDefined();
    expect(counts).toStrictEqual(longRunCounts(span, config, undefined));
    expect(wokenAtContainer(config, counts)).toBe(true);
});

test('a held hand is counted by where the counted ticks end, tick by tick over the end of its swing', async () => {
    const { config, windows, period } = await clockOf('AUTOMATION_SCIENCE_240');
    const { built, first } = longRunInputsOf(config, windows, period, quiet, FREE_RUNNING_CHECK_TICKS, {}, 'wake-ups')!;
    const [request] = requestsOf(() => runBuild(built, { ...first, detect_repeat: false, record_next_repeat: undefined, simulate_window_cycles: 4 }));
    // without a repeat the counted ticks go from the first third to the end, so spans of other lengths begin and end elsewhere
    const lengths = Array.from({ length: 2 * period }, (_, at) => 2 * period + at);
    const seen = new Set<string>();
    for (const answer of answersTo(lengths.map(observation_ticks => withOptions(request, { observation_ticks })))) {
        const { stock, from_tick, to_tick } = expectSameCount(config, answer);
        for (const { held } of stock.inserters) seen.add(`${held[from_tick - 1] > 0}, ${held[to_tick - 1] > 0}`);
    }
    expect([...seen].sort()).toEqual(['false, false', 'false, true', 'true, false', 'true, true']);
});

test('a run of copies is counted alike, among the recorded inserters of the other copies', () => {
    const row = automationRow({ machines: 3, pitch: 9, copies: 2, copy_offset: { x: 27, y: 0 }, items_per_second: 160,
        input: { belt: 'turbo-transport-belt', lane_end: 'infinite' } });
    const config = { ...row, overrides: { terminal_swing_count: 1 } } as Config;
    const windows = Object.fromEntries([
        ...[1, 3, 5].map(id => [`inserter:${id}`, [{ start: 1, end: 24 }]] as const),
        ...[2, 4, 6].map(id => [`inserter:${id}`, [{ start: 0, end: 3 }, { start: 36, end: 39 }]] as const),
    ]);
    const request = requestsOf(() => judgeSharedLanes(config, windows, 72, quiet)).find(it => it.copies !== undefined)!;
    const recorded = { ...withOptions(request, { machine_stock: true, stock_detail: 'wake-ups', wake_count: wakeCountRequestOf(countedInserters(config)) }),
        members: { ...request.members, stock: true, stock_runs: true } };
    const [answer, plain] = answersTo([recorded, request]);
    const { stock } = expectSameCount(config, answer);
    const counted = answer.wake_count.inserters.map((it: any) => it.inserter_id);
    expect(counted).toEqual(countedInserters(config).map(it => it.inserter_id));
    expect(stock.inserters.map(it => it.inserter_id)).toEqual(expect.arrayContaining([...counted, 'inserter:100001']));
    // the run is the one asked for without the count
    expect(answer.copies).toEqual(plain.copies);
});

test('an inserter that takes from a machine and comes back from a full wagon waits on the list of its machine, and is counted alike', () => {
    const gear = itemRef('iron-gear-wheel'), plate = itemRef('iron-plate'), ALWAYS = { enable_control: { mode: 'ALWAYS' } };
    const config = ConfigSchema.parse({
        setpoint: { item: gear, items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: gear, crafting_speed: 2, productivity: 0 }],
        chests: [
            { id: 1, type: 'infinity-chest', item_filter: [{ item_name: plate, request_count: 200 }] },
            // one slot is open: the machine has filled it again long before the taker's next window
            { id: 2, type: 'cargo-wagon', slot_filters: Array.from({ length: 39 }, (_, slot) => ({ slot: slot + 2, blocked: true })) },
            { id: 3, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true },
        ],
        inserters: [
            { id: 1, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 }, stack_size: 12, overrides: ALWAYS },
            { id: 2, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 2 }, stack_size: 4, overrides: ALWAYS },
            { id: 3, source: { type: 'chest', id: 2 }, sink: { type: 'chest', id: 3 }, stack_size: 16, filters: [gear] },
        ],
        belts: [],
    });
    const long_run = longRunOf({ config, windows: windowMap({ 'inserter:3': [{ start: 0, end: 3 }] }), period: 600 }, 'full');
    const span = long_run.rateObservation(), counts = longRunCounts(span, config, long_run.wake_count);
    expect(wakeCountOver(long_run.wake_count?.count, span)).toBeDefined();
    expect(counts).toStrictEqual(longRunCounts(span, config, undefined));
    // it takes from the machine and waits for its output between the takes: no tick of it is a wait for the wagon
    const inserter = counts.counters.inserters.find(it => it.inserter_id === 'inserter:2')!;
    expect(inserter.waiting_for_space.ticks_per_minute).toBe(0);
    expect(inserter.output_wake_ups_per_minute).toBe(96);
});

test('two recyclers that place into one car wake the inserter there alike in either order, and are counted alike', () => {
    // the windows of the build's Takt clock
    const thrice = (start: number, end: number) => [0, 640, 1280].map(turn => ({ start: turn + start, end: turn + end }));
    const windows = windowMap({ 'inserter:1': thrice(1, 6), 'inserter:2': thrice(1, 6), 'inserter:3': thrice(9, 81) });
    const wakeupsOf = (recyclers: Recycler[]) => {
        const config = twoRecyclers(recyclers, 3), long_run = longRunOf({ config, windows, period: 1920 }, 'wake-ups');
        const span = long_run.rateObservation(), counts = longRunCounts(span, config, long_run.wake_count);
        expect(wakeCountOver(long_run.wake_count?.count, span)).toBeDefined();
        expect(counts).toStrictEqual(longRunCounts(span, config, undefined));
        return counts.wake_ups.inserters.find(it => it.inserter_id === 'inserter:3')!.wake_ups_per_minute;
    };
    const fast_first = wakeupsOf([{ id: 1, crafting_speed: 1 }, { id: 2, crafting_speed: 0.6 }]);
    expect(wakeupsOf([{ id: 2, crafting_speed: 0.6 }, { id: 1, crafting_speed: 1 }])).toBe(fast_first);
    expect(wakeupsOf([{ id: 1, crafting_speed: 0.6 }, { id: 2, crafting_speed: 1 }])).toBe(fast_first);
    // more than each of them alone wakes it, 33.75 and 50.625
    expect(fast_first).toBeGreaterThan(50.625);
});

const blockedAfterFirst = (slots: number) => ({ slot_filters: Array.from({ length: slots - 1 }, (_, slot) => ({ slot: slot + 2, blocked: true })) });

test.each([
    ['steel chest', { type: 'buffer-chest', storage_size: 1, item_filter: itemRef('iron-plate') }],
    ['cargo wagon', { type: 'cargo-wagon', ...blockedAfterFirst(40) }],
    ['car', { type: 'car', ...blockedAfterFirst(80) }],
    ['tank', { type: 'tank', ...blockedAfterFirst(80) }],
    ['rocket silo', { type: 'rocket-silo' }],
])('an empty hand from a chest that comes back from a full one is woken by the take there, and is counted alike: %s', (_name, container) => {
    const gear = itemRef('iron-gear-wheel'), plate = itemRef('iron-plate'), ALWAYS = { enable_control: { mode: 'ALWAYS' } };
    const chest = (id: number) => ({ type: 'chest', id });
    const config = ConfigSchema.parse({
        setpoint: { item: gear, items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: gear, crafting_speed: 2, productivity: 0 }],
        chests: [
            { id: 1, type: 'infinity-chest', item_filter: [{ item_name: plate, request_count: 200 }] },
            { id: 2, ...container },
            { id: 3, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true },
        ],
        inserters: [
            { id: 1, source: chest(1), sink: chest(2), stack_size: 4, filters: [plate], overrides: ALWAYS },
            { id: 2, source: chest(2), sink: chest(3), stack_size: 16, filters: [plate] },
            { id: 3, source: chest(1), sink: { type: 'machine', id: 1 }, stack_size: 12, filters: [plate], overrides: ALWAYS },
            { id: 4, source: { type: 'machine', id: 1 }, sink: chest(3), stack_size: 4, overrides: ALWAYS },
        ],
        belts: [],
    });
    // one take of 16 in 600 ticks, which four hands of 4 fill up again long before the next
    const long_run = longRunOf({ config, windows: windowMap({ 'inserter:2': [{ start: 0, end: 3 }] }), period: 600 }, 'wake-ups');
    const span = long_run.rateObservation(), counts = longRunCounts(span, config, long_run.wake_count);
    expect(wakeCountOver(long_run.wake_count?.count, span)).toBeDefined();
    expect(counts).toStrictEqual(longRunCounts(span, config, undefined));
    const inserter = counts.counters.inserters.find(it => it.inserter_id === 'inserter:1')!;
    expect(inserter.swings_per_minute).toBe(24);
    expect([inserter.input_wake_ups_per_minute, inserter.output_wake_ups_per_minute]).toEqual([6, 0]);
});

test('a run from a kept warm-up is counted alike, whichever of the two asked for the count', async () => {
    const { config, windows, period } = await clockOf('INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK');
    const { built, first } = longRunInputsOf(config, windows, period, quiet, FREE_RUNNING_CHECK_TICKS, {}, 'wake-ups')!;
    const [asked] = requestsOf(() => runBuild(built, first));
    const without = withOptions(asked, { wake_count: undefined });
    const pairs = [answersTo([asked, without]), answersTo([without, asked]).reverse()];
    for (const [answer, plain] of pairs) {
        const { wake_count, loop_ledger, ...rest } = answer;
        const { loop_ledger: plain_ledger, ...plain_rest } = plain;
        expect(plain.wake_count).toBeUndefined();
        expect(rest).toStrictEqual(plain_rest);
        expectSameCount(config, answer);
        // the second of a job takes over the warm-up of the first
        const reused = [loop_ledger, plain_ledger].map(ledger => ledger.warm_up.warmup_reused ?? 0);
        expect(reused.filter(ticks => ticks > 0)).toHaveLength(1);
        expect(Math.max(...reused)).toBe(Math.max(loop_ledger.warm_up.stepped, plain_ledger.warm_up.stepped));
        expect(wake_count).toStrictEqual(pairs[0][0].wake_count);
    }
});

test('a recording the core does not count, or a span that is not the counted one, is counted here', async () => {
    const clock = await clockOf('AUTOMATION_SCIENCE_240');
    const { config, windows, period } = clock;
    const { built, first } = longRunInputsOf(config, windows, period, quiet, FREE_RUNNING_CHECK_TICKS, {}, 'wake-ups')!;
    // details that leave out the states or the machines
    for (const stock_detail of ['hands', 'hand-items', 'hand-inputs'] as const) {
        expect(runBuild(built, { ...first, stock_detail }).wake_count).toBeUndefined();
    }
    // a run that ends at its repeat, with no tick recorded after it
    const { record_next_repeat, ...stopped } = first;
    expect(record_next_repeat).toBe(true);
    const run = runBuild(built, stopped);
    expect(run.state_repeat).toBeDefined();
    expect(run.wake_count).toBeUndefined();
    expect(longRunOf(clock, 'hands').wake_count).toBeUndefined();

    const long_run = longRunOf(clock, 'wake-ups');
    const span = long_run.rateObservation();
    const reference = countersOfStock(span.stock, countedInserters(config), span.from_tick, { copies: config.setpoint.copies ?? 1 }, span.to_tick);
    expect(longRunCounts(span, config, undefined)).toStrictEqual(reference);
    for (const other of [{ ...span, from_tick: span.from_tick + 1 }, { ...span, to_tick: span.to_tick - 1 }, { ...span, stock: long_run.stock, from_tick: 10, to_tick: long_run.stock.ticks }]) {
        expect(wakeCountOver(long_run.wake_count!.count, other)).toBeUndefined();
        expect(longRunCounts(other, config, long_run.wake_count))
            .toStrictEqual(countersOfStock(other.stock, countedInserters(config), other.from_tick, { copies: config.setpoint.copies ?? 1 }, other.to_tick));
    }
});

/**
 * The first shows the fault: its feeder's decider is built last, so the simulator updates the feeder before the taker.
 * So does the game where the feeder is wired to its decider last, as the recorder wires it.
 * In the last two another inserter opens in the same ticks on a clock with no place in the order. The simulator then sorts none of them by
 * their deciders, and the one with the lower number comes first
 */
test.each([
    { name: 'of the feeder built last', feeder: 2, taker: 1, unplaced: false },
    { name: 'of the taker built last', feeder: 1, taker: 2, unplaced: false },
    { name: 'of the feeder built last, beside one with no place', feeder: 2, taker: 1, unplaced: true },
    { name: 'of the taker built last, beside one with no place', feeder: 1, taker: 2, unplaced: true },
])('a feeder and a taker of one machine, switched on in one tick, are counted in the order of their deciders: the decider $name', ({ feeder, taker, unplaced }) => {
    const gear = itemRef('iron-gear-wheel'), plate = itemRef('iron-plate');
    const config = ConfigSchema.parse({
        setpoint: { item: gear, items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: gear, crafting_speed: 2, productivity: 0 }],
        chests: [
            { id: 1, type: 'infinity-chest', item_filter: [{ item_name: plate, request_count: 200 }] },
            { id: 2, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true },
        ],
        inserters: [
            { id: feeder, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 }, stack_size: 12 },
            { id: taker, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 2 }, stack_size: 16 },
            ...(unplaced ? [{ id: 3, source: { type: 'chest', id: 1 }, sink: { type: 'chest', id: 2 }, stack_size: 1 }] : []),
        ],
        belts: [],
    });
    // the machine stands at its output block long before both windows open
    const windows = { [`inserter:${feeder}`]: [{ start: 0, end: 200 }], [`inserter:${taker}`]: [{ start: 0, end: 3 }],
        ...(unplaced && { 'inserter:3': [{ start: 0, end: 1 }] }) };
    const [built, options] = clockBuildInputs({ ...config, overrides: { ...config.overrides, derive_clock_windows: false } }, windowMap(windows), 600, quiet, { simulate_window_cycles: 4, machine_stock: true, factorio_states: false });
    for (const { id, overrides } of built.inserters) {
        const control = overrides?.enable_control;
        if (id === 3 && control?.mode === 'CLOCKED') delete control.decider_build_order;
    }
    const inOrder = (woken: [number, string][]) => woken.sort(([a, one], [b, other]) => a - b || one.localeCompare(other));
    // what the simulator's own update list woke, but for the switch-ons
    const by_simulator: [number, string][] = [];
    const stock = askingMembers({ wake_activations: true }, answer => {
        for (const [tick, id, cause] of answer.stock === undefined ? [] : answer.wake_activations) {
            if (cause !== 'control-finish-enable-edge') by_simulator.push([tick, id]);
        }
    }, () => runBuild(built, options).machine_stock!);
    const counted: [number, string][] = [];
    wakeUpsOfStock(stock, inserterEnds(config), 1, (id, tick) => counted.push([tick, id]));
    expect(inOrder(counted)).toEqual(inOrder(by_simulator));
    // only a feeder updated before the taker finds no room and goes to sleep, and the take wakes it in the same tick
    expect(counted.some(([tick, id]) => id === `inserter:${feeder}` && tick === 1801)).toBe(feeder > taker !== unplaced);

    const wake_count = wakeCountRequestOf(countedInserters(config));
    const [answer] = answersTo(requestsOf(() => runBuild(built, { ...options, wake_count })));
    expectSameCount(config, answer);
});

/**
 * Two inserters switched on in one tick at a full steel chest, a full cargo wagon and a machine at its output block, one that fills it
 * and one that takes from it, on one decider and with a decider each. As in the game (tests/game/mechanics/same-tick-switch), the one
 * wired last to a decider's output acts first. On one decider the recorder wires them in the order of the clock's windows
 */
const MIDDLES = {
    'steel chest': { type: 'buffer-chest', storage_size: 1, item_filter: itemRef('iron-plate') },
    'cargo wagon': { type: 'cargo-wagon', ...blockedAfterFirst(40) },
    machine: null,
};
test.each((Object.keys(MIDDLES) as (keyof typeof MIDDLES)[]).flatMap(middle => [true, false].flatMap(one_decider =>
    [[1, 2], [2, 1]].flatMap(([feeder, taker]) => (['feeder', 'taker'] as const)
        // with a decider each, that of the lower number is built and wired first
        .filter(last => one_decider || last === (feeder > taker ? 'feeder' : 'taker'))
        .map(wired_last => ({ middle, one_decider, feeder, taker, wired_last }))))))(
    'at a $middle, one decider: $one_decider, feeder $feeder, taker $taker: the $wired_last is wired last and acts first', ({ middle, one_decider, feeder, taker, wired_last }) => {
        const gear = itemRef('iron-gear-wheel'), plate = itemRef('iron-plate'), ALWAYS = { enable_control: { mode: 'ALWAYS' } };
        const chest = (id: number) => ({ type: 'chest', id }), machine = { type: 'machine', id: 1 }, between = MIDDLES[middle] === null ? machine : chest(3);
        const config = ConfigSchema.parse({
            setpoint: { item: gear, items_per_second: 1, copies: 1 },
            machines: [{ id: 1, recipe: gear, crafting_speed: 2, productivity: 0 }],
            chests: [
                { id: 1, type: 'infinity-chest', item_filter: [{ item_name: plate, request_count: 200 }] },
                { id: 2, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true },
                ...(MIDDLES[middle] === null ? [] : [{ id: 3, ...MIDDLES[middle] }]),
            ],
            inserters: [
                { id: feeder, source: chest(1), sink: between, stack_size: 4, filters: [plate] },
                { id: taker, source: between, sink: chest(2), stack_size: 16, filters: [MIDDLES[middle] === null ? gear : plate] },
                ...(MIDDLES[middle] === null ? [] : [
                    { id: 3, source: chest(1), sink: machine, stack_size: 12, filters: [plate], overrides: ALWAYS },
                    { id: 4, source: machine, sink: chest(2), stack_size: 16, overrides: ALWAYS },
                ]),
                { id: 5, source: chest(1), sink: between, stack_size: 4, filters: [plate] },
            ],
            belts: [],
        });
        const both = { [`inserter:${feeder}`]: [{ start: 0, end: 3 }], [`inserter:${taker}`]: [{ start: 0, end: one_decider ? 3 : 4 }] };
        const order = wired_last === 'feeder' ? [taker, feeder] : [feeder, taker];
        // inserter 5 has filled it up again long before both are switched on
        const windows = { ...Object.fromEntries(order.map(id => [`inserter:${id}`, both[`inserter:${id}`]])), 'inserter:5': [{ start: 100, end: 420 }] };
        const [built, options] = clockBuildInputs({ ...config, overrides: { ...config.overrides, derive_clock_windows: false } }, windowMap(windows), 600, quiet,
            { simulate_window_cycles: 40, machine_stock: true, factorio_states: false });
        const by_simulator: [number, string][] = [];
        const stock = askingMembers({ wake_activations: true }, answer => {
            for (const [tick, id, cause] of answer.stock === undefined ? [] : answer.wake_activations) {
                if (cause !== 'control-finish-enable-edge') by_simulator.push([tick, id]);
            }
        }, () => runBuild(built, options).machine_stock!);
        const heldBy = (id: number) => stock.inserters.find(it => it.inserter_id === `inserter:${id}`)!.held;
        const firstRise = (held: readonly number[]) => held.findIndex((items, tick) => tick > 600 * 38 && items > held[tick - 1]);
        // one that acts before the take finds no room, and the take wakes it for the next tick
        expect(firstRise(heldBy(feeder)) - firstRise(heldBy(taker))).toBe(wired_last === 'feeder' ? 1 : 0);

        const inOrder = (woken: [number, string][]) => woken.filter(([, id]) => [feeder, taker].some(it => id === `inserter:${it}`))
            .sort(([a, one], [b, other]) => a - b || one.localeCompare(other));
        const counted: [number, string][] = [];
        wakeUpsOfStock(stock, inserterEnds(config), 1, (id, tick) => counted.push([tick, id]));
        expect(inOrder(counted)).toEqual(inOrder(by_simulator));
        const [answer] = answersTo(requestsOf(() => runBuild(built, { ...options, wake_count: wakeCountRequestOf(countedInserters(config)) })));
        expectSameCount(config, answer);
    });
