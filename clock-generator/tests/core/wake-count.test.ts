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
import { countedInserters, countersOfStock } from '../../src/crafting/wake-ups/inserter-counters';
import type { StockDetail } from '../../src/crafting/wake-ups/machine-stock';
import { verifiedStockOf } from '../../src/crafting/plan/core-result-stock';
import { currentRunBackend } from '../../src/crafting/plan/run-backend';
import { runBuild } from '../../src/crafting/plan/unclocked-run-build';
import { judgeSharedLanes } from '../../src/crafting/shared-lanes/shared-lane-verdict';
import { FREE_RUNNING_CHECK_TICKS, longRunInputsOf, longRunOfFreeRunningBuild } from '../../src/crafting/trial/trial-long-run';
import { longRunCounts, wakeCountOf, wakeCountOver, wakeCountRequestOf } from '../../src/crafting/wake-ups/wake-count';
import { loadCore, openCoreJob } from '../../src/node';
import { automationRow } from '../../src/test-data/automation-row';
import { recordedClockOf } from '../configs/recorded-clock';
import { coreAddonFile } from './core-backend';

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
    const { windows, window_cycle_ticks } = recordedClockOf(`config-${name}`);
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

const HELD_THROUGH = 'held, held', HELD_AT_START = 'held, empty', HELD_AT_END = 'empty, held';

test.each<[keyof typeof config_paths, string, StockDetail, { proven: boolean; hands: string[]; shared_line: boolean }]>([
    ['AUTOMATION_SCIENCE_240', 'a repeat that starts and ends with a held hand', 'full', { proven: true, hands: [HELD_THROUGH], shared_line: false }],
    ['INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK', 'pickups from a line with several takers', 'loop-windows', { proven: true, hands: [HELD_THROUGH], shared_line: true }],
    ['IRON_ORE_VOIDER_400_EXACT_SPEED', 'machines that place their results themselves', 'wake-ups', { proven: true, hands: [], shared_line: false }],
    ['IRON_ORE_VOIDER_400_OVERBEACONED', 'inserters asleep at the container a machine places into', 'wake-ups', { proven: true, hands: [], shared_line: false }],
    ['LDS_240', 'part hands from chests that only inserters fill, into machines', 'wake-ups', { proven: true, hands: [HELD_THROUGH], shared_line: false }],
    ['STONE_BRICK_HALF_DRILL_BELT', 'no repeat, and a held hand that ends empty', 'wake-ups', { proven: false, hands: [HELD_AT_START], shared_line: false }],
    ['AGRICULTURAL_SCIENCE_250', 'no repeat, machines that feed each other and burn fuel', 'wake-ups', { proven: false, hands: [HELD_THROUGH, HELD_AT_END], shared_line: true }],
])('the core counts a long run as it is counted here: %s, %s', async (name, _what, detail, { proven, hands, shared_line }) => {
    const clock = await clockOf(name);
    const long_run = longRunOf(clock, detail);
    expect(long_run.proven).toBe(proven);
    const span = long_run.rateObservation();
    expect(wakeCountOver(long_run.wake_count?.count, span)).toBeDefined();
    const made = longRunCounts(span, clock.config, long_run.wake_count);
    expect(made).toStrictEqual(longRunCounts(span, clock.config, undefined));
    // some of these clocks wake no hand at all; every one of them works
    expect(made.wake_ups.inserters.some(it => it.enabled_share > 0)).toBe(true);
    // the recording holds what the case is named for
    const at = (held: number) => held > 0 ? 'held' : 'empty';
    const ends = span.stock.inserters.map(({ held }) => `${at(held[Math.max(1, span.from_tick) - 1])}, ${at(held[span.to_tick - 1])}`);
    expect([HELD_THROUGH, HELD_AT_START, HELD_AT_END].filter(it => ends.includes(it))).toEqual(hands);
    expect(long_run.wake_count!.counted.some(it => it.belt_lines?.some(line => line.takers.length > 1))).toBe(shared_line);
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
