import { itemRef as fixtureItem, type ItemRef } from '../../../src/data/item-ref';
import { timetable_recorders } from '../../../src/crafting/timetable';
import fs from 'fs'; import path from 'path';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadConfigFromFile, parseConfig } from '../../../src/config/loader';
import { config_paths } from '../../../src/config/config-paths';
import { withPlanningPeriod } from '../../../src/config/planning-period';
import { MAKER_LOG_EVENTS, MAKER_LOG_FORMAT, MAKER_REASON_CODES, type MakerLogEvent, type MakerLogSink } from '../../../src/crafting/maker-log';
import { generatedWithMakerLog, makerLogFolder, makerLogLines, makerLogSwitchedOn, repeatCheckSwitchedOn } from './blast-log';
import { digestAlternative, digestJob } from '../../../scripts/blast/blast.digest';
import { windowsHashOf } from '../../../src/crafting/maker-log-events';
import { openNativeSession } from '../../../src/node';
import { watchNativeTicks } from '../../core/core-backend';
import { timedMaker, withMakerLog } from '../../../src/crafting/maker-log';
import { beginTickLoop, countCutReasons, emptyCutReasons, tickLedgerOn, withTickPurpose } from '../../../src/crafting/tick-ledger';
import { generateClockAlternatives } from '../../../src/crafting/alternatives';
import { PRIMARY_PLANNING_MAKER } from '../../../src/crafting/alternatives-types';

/** The kinds of event a job gives only where its copies share a lane */
const LANE_KINDS = ['job_lanes', 'lane_facts'];
/** The kinds of event a job gives only where it has repeated groups of machines (asserted on two groups of a foundry and two assemblers, region-layer.generation.test.ts) */
const REGION_KINDS = ['region_stagger'];
/** The kinds of event a job gives only where a whole-tick Takt Batches call runs the window room step, which depends on the build */
const STEP_KINDS = ['takt_step'];
/** The kinds of event a job gives only when CLOCK_FIND_PREVIEW is "0" or "1" (find_preview only on "1"); the blast passes the switch through (scripts/blast/key.py) */
const FIND_KINDS = ['find_preview', 'find_confirmed', 'find_examined'];
/** The kinds of event a job gives only when its generation asks for a priced proof (Search deeper) through the Node core */
const PROOF_KINDS = ['proof_cache'];
/** The kinds of event only a staged generation gives (src/crafting/staged.ts; asserted in staged.generation.test.ts) */
const STAGED_KINDS = ['stage_ticks', 'staged_manifest', 'staged_pool'];

/** The fields of each kind of event that format maker-log-1 had, which maker-log-2 keeps as they were */
const FIRST_FORMAT_FIELDS: Record<string, string[]> = {
    job: ['copies', 'copy_offset', 'event', 'format', 'group', 'job', 'name', 'recipe', 'shared_lanes', 'unknown_end_lanes'],
    clock: ['event', 'holds', 'id', 'job', 'listed_index', 'loss_trials', 'maker', 'meets_target_rate', 'ranked_wake_ups', 'selected',
        'shared_lane_losses', 'shared_lanes_not_checked', 'verdict', 'wake_ups', 'window_cycle_ticks'],
};

const quiet = { log() { }, info() { }, warn() { }, error() { }, debug() { } };
// ignored by git: the package's scratch folder
const SCRATCH = path.resolve(__dirname, '../../../.scratch/maker-log-test');

/** The generation of a job as the blast makes it, with the log a run with BLAST_LOG=1 writes, or without */
function generated(name: keyof typeof config_paths, env: Record<string, string>, out: string) {
    return loadConfigFromFile(config_paths[name]).then(config => generatedConfig(`config-${name}`, name, config, env, out));
}

function generatedConfig(key: string, name: string, config: Awaited<ReturnType<typeof loadConfigFromFile>>, env: Record<string, string>, out: string) {
    return generatedWithMakerLog(env, out, { key, group: 'config', name },
        (sink, repeat_check) => generateClockAlternatives(config, { logger: quiet, ...(sink && { makerLog: sink }), ...(repeat_check && { maker_log_repeat_check: true }) }));
}

const smallSharedLaneGears = () => parseConfig(JSON.stringify({
    setpoint: { item: { name: 'iron-gear-wheel', quality: 'normal' }, items_per_second: 60, copies: 3, copy_offset: { x: 3, y: 0 } },
    machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' }, prototype: 'assembling-machine-3', quality: 'legendary', crafting_speed: 18.75, productivity: 0, position: { x: 2.5, y: 1.5 } }],
    belts: [{ id: 1, type: 'turbo-transport-belt', flow_direction: 4, lanes: [
        { ingredient: { name: 'iron-plate', quality: 'normal' }, stack_size: 4, lane_end: { kind: 'dead_end' }, sharing: 'shared' },
        { ingredient: null, stack_size: 4 },
    ] }],
    inserters: [
        { id: 1, source: { type: 'belt', id: 1, near_lane: 2 }, sink: { type: 'machine', id: 1 }, prototype: 'stack-inserter', quality: 'legendary', stack_size: 16, position: { x: 2.5, y: -0.5 }, direction: 0 },
        { id: 2, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 }, prototype: 'stack-inserter', quality: 'legendary', stack_size: 16, position: { x: 2.5, y: 3.5 }, direction: 0 },
    ],
    chests: [{ id: 1, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true, position: { x: 2.5, y: 4.5 } }],
}));

const readLog = (out: string, key: string): MakerLogEvent[] =>
    fs.readFileSync(path.join(makerLogFolder(out), `${key}.jsonl`), 'utf8').trim().split('\n').map(line => JSON.parse(line));

describe('the maker log of a blast job', () => {
    // a small job that shows every kind of event: several makers, parts left out, compositions dropped, a maker that made nothing
    const out = path.join(SCRATCH, 'on');
    let result: Awaited<ReturnType<typeof generated>>;
    let events: MakerLogEvent[];
    let again: MakerLogEvent[];
    // native job ticks in the first generation, counted independently of the ledger
    let simulated_ticks = 0;
    beforeAll(async () => {
        fs.rmSync(SCRATCH, { recursive: true, force: true });
        const close = openNativeSession();
        const watch = watchNativeTicks();
        try {
            result = await generated('ACCUMULATOR_320', { BLAST_LOG: '1', BLAST_REPEAT_CHECK: '1' }, out);
        } finally {
            simulated_ticks = watch.ticks();
            watch.close();
            close();
        }
        events = readLog(out, 'config-ACCUMULATOR_320');
        // the same job again
        const second = path.join(SCRATCH, 'again');
        const closeAgain = openNativeSession();
        try {
            await generated('ACCUMULATOR_320', { BLAST_LOG: '1', BLAST_REPEAT_CHECK: '1' }, second);
        } finally {
            closeAgain();
        }
        again = readLog(second, 'config-ACCUMULATOR_320');
    }, 240_000);

    it('has every event of the schema but those of the lanes the copies share and of repeated groups, each line of the job', () => {
        for (const kind of MAKER_LOG_EVENTS.filter(it => !LANE_KINDS.includes(it) && !REGION_KINDS.includes(it) && !STEP_KINDS.includes(it) && !FIND_KINDS.includes(it) && !PROOF_KINDS.includes(it) && !STAGED_KINDS.includes(it))) expect(events.filter(it => it.event === kind).length, `no ${kind} event`).toBeGreaterThan(0);
        for (const kind of [...REGION_KINDS, ...STAGED_KINDS]) expect(events.filter(it => it.event === kind), `a ${kind} event`).toEqual([]);
        for (const kind of PROOF_KINDS) expect(events.filter(it => it.event === kind), `a ${kind} event`).toEqual([]);
        if (process.env.CLOCK_FIND_PREVIEW === undefined) for (const kind of FIND_KINDS) expect(events.filter(it => it.event === kind), `a ${kind} event`).toEqual([]);
        expect(events.every(it => it.job === 'config-ACCUMULATOR_320')).toBe(true);
        expect(events.every(it => (MAKER_LOG_EVENTS as readonly string[]).includes(it.event))).toBe(true);
    });

    it('lists the events in the order of their kinds, the job first and the seconds last', () => {
        const kinds = events.map(it => MAKER_LOG_EVENTS.indexOf(it.event as (typeof MAKER_LOG_EVENTS)[number]));
        expect(kinds).toEqual([...kinds].sort((a, b) => a - b));
        expect(events[0]).toMatchObject({ event: 'job', format: MAKER_LOG_FORMAT, group: 'config', name: 'ACCUMULATOR_320' });
        expect(events.at(-1)!.event).toBe('seconds');
    });

    it('has a clock event and a windows event for each listed clock, the selected one marked once', () => {
        const clocks = events.filter(it => it.event === 'clock');
        expect(clocks.map(it => it.id)).toEqual(result.alternatives.map(it => it.id));
        expect(events.filter(it => it.event === 'windows').map(it => it.id)).toEqual(result.alternatives.map(it => it.id));
        expect(clocks.filter(it => it.selected).map(it => it.listed_index)).toEqual([result.selected_index]);
        for (const clock of clocks) expect(clock).toMatchObject({ verdict: expect.any(String), holds: expect.any(Boolean), maker: expect.any(String) });
    });

    it('gives a completion time for every listed clock in the final seconds event', () => {
        const clocks = events.at(-1)!.clocks as { id: string; seconds: number }[];
        expect(clocks.map(clock => clock.id)).toEqual(result.alternatives.map(clock => clock.id));
        expect(clocks.every(clock => Number.isFinite(clock.seconds) && clock.seconds >= 0)).toBe(true);
    });

    it('gives the reason of each maker that made nothing as a code, and every code is one the schema knows', () => {
        const reasons = events.flatMap(it => (it.reasons as unknown[] | undefined) ?? (it.reason ? [it.reason] : [])).filter(Boolean) as { code: string }[];
        expect(reasons.length).toBeGreaterThan(0);
        for (const reason of reasons) {
            expect(Object.keys(MAKER_REASON_CODES), JSON.stringify(reason)).toContain(reason.code);
            expect(reason.code, 'a reason no site gave a code').not.toBe('other');
            expect(Object.keys(reason).filter(field => field !== 'code').sort()).toEqual([...MAKER_REASON_CODES[reason.code as keyof typeof MAKER_REASON_CODES]].sort());
        }
        expect(events.filter(it => it.event === 'not_made').length).toBe(result.not_made.length);
    });

    it('has a timetable and a ledger for each listed clock, and a ledger that adds up to the wakeups the record holds', () => {
        const clocks = events.filter(it => it.event === 'clock');
        const ids = clocks.map(it => it.id);
        expect(events.filter(it => it.event === 'timetable').map(it => it.id)).toEqual(ids);
        expect(events.filter(it => it.event === 'ledger').map(it => it.id)).toEqual(ids);
        for (const clock of clocks) {
            const ledger = events.find(it => it.event === 'ledger' && it.id === clock.id)!;
            const timetable = events.find(it => it.event === 'timetable' && it.id === clock.id)!;
            if (clock.wake_ups === null) {
                expect(ledger.reason, String(clock.id)).toEqual({ code: 'no_run_of_one_copy', cause: 'no_long_run' });
                continue;
            }
            // the ledger of the run whose wakeups the record holds gives the same count over the same ticks
            expect(ledger.reason, String(clock.id)).toBeNull();
            expect(ledger.adds_up, String(clock.id)).toBe(true);
            expect((ledger.record as { wake_ups_per_minute: number }).wake_ups_per_minute).toBe(clock.wake_ups);
            expect(timetable.reason, String(clock.id)).toBeNull();
            const line = timetable.one_copy as { rows: { unmapped_open_ticks: number; windows: unknown[] }[]; errors: string[] };
            expect(line.errors).toEqual([]);
            expect(line.rows.every(row => row.unmapped_open_ticks === 0), String(clock.id)).toBe(true);
        }
    });

    it('has a repeat check for each listed clock where the switch asks for it, run on the clocks that hold on one copy', () => {
        const checks = events.filter(it => it.event === 'repeat_check');
        expect(checks.map(it => it.id)).toEqual(result.alternatives.map(it => it.id));
        for (const check of checks) {
            const clock = events.find(it => it.event === 'clock' && it.id === check.id)!;
            if (!clock.holds) {
                expect(check.reason).toEqual({ code: 'not_repeat_checked', cause: 'does_not_hold_one_copy' });
                continue;
            }
            expect(check.reason, JSON.stringify(check)).toBeNull();
            // the run again on the clock's own windows repeats the first, and the first is the run whose wakeups the record holds
            expect(check.check).toMatchObject({ control_repeats: true, same_needed_as_timetable: true });
        }
    });

    it('has one ticks event, with a row for each maker, purpose and stage, that adds up to every tick simulated', () => {
        const ticks = events.filter(it => it.event === 'ticks');
        expect(ticks).toHaveLength(1);
        const rows = ticks[0].rows as { maker: string | null; purpose: string; stage: string; loop: string; runs: number; ticks: number; credited_ticks?: number }[];
        expect(rows.length).toBeGreaterThan(0);
        for (const { credited_ticks, ...row } of rows) {
            expect(Object.keys(row).sort()).toEqual(['left_out', 'loop', 'maker', 'purpose', 'runs', 'stage', 'ticks']);
            // the ticks a run took from a warm-up already made, in the rows that have some: they are not among the simulated ones
            if (credited_ticks !== undefined) expect(credited_ticks).toBeGreaterThan(0);
        }
        expect(rows.reduce((sum, row) => sum + row.ticks, 0)).toBe(simulated_ticks);
        expect(simulated_ticks).toBeGreaterThan(0);
        expect(rows.filter(row => row.purpose === 'no_purpose')).toEqual([]);
        // by maker: the makers the log times, the planning of the primary clock, and the runs no maker asked for
        const makers = new Set(rows.map(row => row.maker));
        const timed = Object.keys((events.find(it => it.event === 'seconds')!.makers as Record<string, number>));
        for (const maker of makers) if (maker !== null) expect(timed, String(maker)).toContain(maker);
        expect(Object.keys(ticks[0]).sort()).toEqual(['cut_reasons', 'event', 'job', 'memo_hits', 'rows']);
    });

    it('has one shadow event, a count by maker, purpose, outcome and cycle that adds up to the runs of the warm-up', () => {
        const shadow = events.filter(it => it.event === 'shadow');
        expect(shadow).toHaveLength(1);
        expect(Object.keys(shadow[0]).sort()).toEqual(['event', 'job', 'rows']);
        const rows = shadow[0].rows as { maker: string | null; purpose: string; outcome: string; cycle: number | null; stays: boolean; ran: number; asked: number; runs: number }[];
        for (const row of rows) expect(Object.keys(row).sort()).toEqual(['asked', 'cycle', 'maker', 'outcome', 'purpose', 'ran', 'runs', 'stays']);
        const runs = (list: { maker: string | null; purpose: string; runs: number }[]) => {
            const by = new Map<string, number>();
            for (const row of list) by.set(`${row.maker}/${row.purpose}`, (by.get(`${row.maker}/${row.purpose}`) ?? 0) + row.runs);
            return [...by].sort(([a], [b]) => (a < b ? -1 : 1));
        };
        const ticks = events.find(it => it.event === 'ticks')!.rows as { maker: string | null; purpose: string; loop: string; runs: number }[];
        expect(runs(rows)).toEqual(runs(ticks.filter(row => row.loop === 'warmup_step')));
        expect(rows.some(row => row.outcome === 'found')).toBe(true);
    });

    it('counts the planning of the primary clock to a maker of its own, with its seconds', () => {
        const seconds = events.find(it => it.event === 'seconds')!.makers as Record<string, number>;
        expect(Object.keys(seconds)).toContain(PRIMARY_PLANNING_MAKER);
        expect(seconds[PRIMARY_PLANNING_MAKER]).toBeGreaterThan(0);
        const rows = events.find(it => it.event === 'ticks')!.rows as { maker: string | null; purpose: string; ticks: number }[];
        expect(rows.filter(row => row.maker === PRIMARY_PLANNING_MAKER).some(row => row.purpose === 'planning' && row.ticks > 0)).toBe(true);
        // it is no clock's maker
        expect(events.filter(it => it.event === 'clock').map(it => it.maker)).not.toContain(PRIMARY_PLANNING_MAKER);
    });

    it('gives two logs of one job that are the same apart from the seconds', () => {
        const withoutSeconds = (log: MakerLogEvent[]) => log.filter(it => it.event !== 'seconds');
        expect(withoutSeconds(again)).toEqual(withoutSeconds(events));
        expect(again.filter(it => it.event === 'ticks')).toHaveLength(1);
        // and the seconds are what differs, with the same makers
        expect(Object.keys(again.find(it => it.event === 'seconds')!.makers as object)).toEqual(Object.keys(events.find(it => it.event === 'seconds')!.makers as object));
    });

    it('is written with the job on every line, in an order that does not depend on the order the events were made in', () => {
        const job = { key: 'k', group: 'g', name: 'n' };
        const reversed = [...events].reverse();
        expect(makerLogLines(job, reversed)).toHaveLength(events.length);
        expect(makerLogLines(job, reversed).map(line => JSON.parse(line).event)).toEqual(events.map(it => it.event));
    });
});

describe('the maker log with no sink', () => {
    it('opens no ledger, builds no event and times no maker', () => {
        let events = 0;
        let clock_reads = 0;
        const now = performance.now.bind(performance);
        performance.now = () => { clock_reads++; return now(); };
        try {
            expect(withMakerLog(undefined, () => [tickLedgerOn(), timedMaker('derived', () => 'made')])).toEqual([false, 'made']);
            expect(clock_reads).toBe(0);
            // with a sink the ledger is open as long as the log is, and gives its two events once (the ticks and the shadow), then the seconds
            withMakerLog(() => { events++; }, () => expect(tickLedgerOn()).toBe(true));
            expect(events).toBe(3);
        } finally {
            performance.now = now;
        }
    });
});

describe('the switch of the maker log', () => {
    it('is on for BLAST_LOG=1 only', () => {
        expect(makerLogSwitchedOn({})).toBe(false);
        expect(makerLogSwitchedOn({ BLAST_LOG: '' })).toBe(false);
        expect(makerLogSwitchedOn({ BLAST_LOG: '0' })).toBe(false);
        expect(makerLogSwitchedOn({ BLAST_LOG: '1' })).toBe(true);
    });

    it('has the repeat check on for BLAST_REPEAT_CHECK=1 with the log only', () => {
        expect(repeatCheckSwitchedOn({ BLAST_REPEAT_CHECK: '1' })).toBe(false);
        expect(repeatCheckSwitchedOn({ BLAST_LOG: '1' })).toBe(false);
        expect(repeatCheckSwitchedOn({ BLAST_LOG: '1', BLAST_REPEAT_CHECK: '0' })).toBe(false);
        expect(repeatCheckSwitchedOn({ BLAST_LOG: '1', BLAST_REPEAT_CHECK: '1' })).toBe(true);
    });

    it('writes no log, not even its folder, when it is off; and the log changes no clock when it is on', async () => {
        const timetables = timetable_recorders.made;
        const off = path.join(SCRATCH, 'off');
        const on = path.join(SCRATCH, 'switched-on');
        const shared_config = await smallSharedLaneGears();
        // with the log off, no recorder of the four conditions goes into any run
        // nor any recorder of the timetable
        const without = await generatedConfig('config-SMALL_SHARED_LANE_GEARS', 'SMALL_SHARED_LANE_GEARS', shared_config, {}, off);
        expect(timetable_recorders.made).toBe(timetables);
        expect(fs.existsSync(off)).toBe(false);
        const with_log = await generatedConfig('config-SMALL_SHARED_LANE_GEARS', 'SMALL_SHARED_LANE_GEARS', shared_config, { BLAST_LOG: '1' }, on);
        expect(timetable_recorders.made).toBeGreaterThan(timetables);
        expect(fs.existsSync(makerLogFolder(on))).toBe(true);
        // the results the record holds a digest of are the same with and without the log
        expect(digestJob(with_log).results_sha256).toBe(digestJob(without).results_sha256);
        expect(with_log.alternatives.map(it => digestAlternative(it, undefined).results_sha256)).toEqual(without.alternatives.map(it => digestAlternative(it, undefined).results_sha256));
        expect(with_log.not_made).toEqual(without.not_made);
        // nothing the log keeps reaches an alternative: no component the digest hashes, and no part of the result that shows the lanes
        for (const alternative of with_log.alternatives) {
            expect(JSON.stringify(alternative)).not.toMatch(/for_log|claimed_stacks|lane_load|hand_at_source|missed_swings|readings|needed_by|open_without_pickup|ticks_to_swing|empty_hand_enabled_ticks|ticks_before_stock/);
        }
        expect(with_log.alternatives.map(it => [it.checked_lanes, it.shared_lane_loss_note])).toEqual(without.alternatives.map(it => [it.checked_lanes, it.shared_lane_loss_note]));
        expect(without.alternatives.some(it => it.shared_lane_loss_note !== undefined)).toBe(true);
        // and a clock that loses swings on a lane its copies share says which lane, which item, which copies and how many swings
        const events = readLog(on, 'config-SMALL_SHARED_LANE_GEARS');
        const lost = events.filter(it => it.event === 'clock').flatMap(it => it.shared_lane_losses as { belt_id: number; lane: number; item: ItemRef; copies: number[]; swings_lost: number }[]);
        expect(lost).toContainEqual({ belt_id: 1, lane: 1, item: fixtureItem('iron-plate'), copies: [2, 3], takers_losing: 2, swings_lost: 968 });
        expect(events.find(it => it.event === 'job')!.shared_lanes).toContainEqual({ belt_id: 1, lane: 1, item: fixtureItem('iron-plate') });
        // the events of the first format keep their fields
        for (const [kind, fields] of Object.entries(FIRST_FORMAT_FIELDS)) {
            for (const event of events.filter(it => it.event === kind)) expect(Object.keys(event).sort()).toEqual(fields);
        }
        // every listed clock has one lane_facts event, joined to its windows event by its window cycle and its windows
        const windows = events.filter(it => it.event === 'windows');
        const facts = events.filter(it => it.event === 'lane_facts');
        expect(facts.map(it => it.id)).toEqual(with_log.alternatives.map(it => it.id));
        for (const fact of facts) {
            const own = windows.find(it => it.id === fact.id)!;
            expect([fact.window_cycle_ticks, fact.windows_hash]).toEqual([own.window_cycle_ticks, windowsHashOf(own.windows as Record<string, [number, number][]>)]);
        }
        // a clock that holds on one copy has its facts; one that does not has the reason
        for (const clock of events.filter(it => it.event === 'clock')) {
            const fact = facts.find(it => it.id === clock.id)!;
            if (clock.holds) expect(fact.reason, String(clock.id)).toBeNull();
            else expect(fact.reason).toEqual({ code: 'not_run_with_copies', cause: 'does_not_hold_one_copy' });
        }
        expect(events.filter(it => it.event === 'job_lanes')).toHaveLength(1);
        // with the log alone, no repeat check; a clock that holds on one copy has the timetable of each run of the copies
        expect(events.filter(it => it.event === 'repeat_check')).toHaveLength(0);
        for (const clock of events.filter(it => it.event === 'clock' && it.holds)) {
            expect(events.find(it => it.event === 'ledger' && it.id === clock.id)!.adds_up, String(clock.id)).toBe(true);
        }
    }, 300_000);
});

it('times a listed unstable clock and the first holding clock before Done', async () => {
    const sample = await loadConfigFromFile(config_paths.PROCESSING_UNIT_15_CHEST_FED);
    // fractional window cycle (480/7 ticks per hand) so the generation lists subtick clocks, unstable first and one holding later
    const config = withPlanningPeriod({ ...sample, setpoint: { ...sample.setpoint, items_per_second: 14 } }, 3);
    const events: MakerLogEvent[] = [];
    // from before the log starts its own count: a clock may be checked in the last millisecond before Done
    const started = performance.now();
    let done = Infinity;
    const result = generateClockAlternatives(config, { logger: quiet, makerLog: event => events.push(event),
        onProgress: progress => {
            if (progress.step === 'Done') done = (performance.now() - started) / 1000;
        },
    });
    const first = result.alternatives[0];
    const holding = result.alternatives.find(clock => clock.assessment.holds && clock.verdict !== 'unstable')!;
    expect(first.verdict).toBe('unstable');
    expect(first.result.subtick).toBeDefined();
    expect(holding).toBeDefined();
    expect(holding.result.subtick).toBeDefined();
    const times = events.at(-1)!.clocks as { id: string; holds: boolean; seconds: number }[];
    const first_time = times.find(clock => clock.id === first.id)!;
    const holding_time = times.find(clock => clock.id === holding.id)!;
    expect(first_time.holds).toBe(false);
    expect(holding_time.holds).toBe(true);
    expect(first_time.seconds).toBeLessThan(holding_time.seconds);
    // the log rounds to a millisecond
    expect(holding_time.seconds).toBeLessThanOrEqual(done + 0.0005);
}, 240_000);

it('puts stepped and left-out ticks and cut reasons in the job ledger with the maker log off', () => {
    const work: unknown[] = [];
    const reason = { ...emptyCutReasons(), jumped: 1 };
    generatedWithMakerLog({}, SCRATCH, { key: 'config-cut', group: 'config', name: 'cut' }, sink => {
        expect(sink).toBeUndefined();
        beginTickLoop('warmup_step', () => 10, 6)?.close();
        beginTickLoop('loss_trials', () => 20, 80)?.close();
        countCutReasons(reason);
    }, ledger => work.push(ledger));
    expect(work).toEqual([{ stepped: 30, left_out: 86, cut_left_out: 80, cut_reasons: reason }]);
});

it('gives the job checks after the generation a purpose of their own, so that no row of the log is no_purpose', () => {
    const job = { key: 'config-job-check', group: 'config', name: 'job-check' };
    generatedWithMakerLog({ BLAST_LOG: '1' }, SCRATCH, job, (sink, _repeat_check, jobChecked?: <T>(work: () => T) => T) => {
        withMakerLog(sink, () => withTickPurpose('planning', () => beginTickLoop('warmup_step', () => 10)?.close()));
        // the blast's properties and job checks (blast.blastrun.ts `clocksOf`), with their own purpose inside where they set one
        const checked = jobChecked ?? (<T>(work: () => T) => work());
        checked(() => beginTickLoop('warmup_step', () => 20)?.close());
        checked(() => withTickPurpose('first_span', () => beginTickLoop('simulate_step', () => 30)?.close()));
    });
    const log = readLog(SCRATCH, job.key);
    const rows = log.find(event => event.event === 'ticks')!.rows as { maker: string | null; purpose: string; loop: string; ticks: number }[];
    expect(rows.filter(row => row.purpose === 'no_purpose')).toEqual([]);
    expect(rows.map(row => [row.purpose, row.loop, row.ticks])).toEqual([
        ['planning', 'warmup_step', 10], ['job_check', 'warmup_step', 20], ['job_check', 'simulate_step', 30]]);
});

it('counts the whole job in the job ledger and the ticks event with the maker log on, as with it off', () => {
    const job = { key: 'config-scope', group: 'config', name: 'scope' };
    const reason = { ...emptyCutReasons(), jumped: 1 };
    const generate = (sink: MakerLogSink | undefined, checked: <T>(work: () => T) => T) => {
        withMakerLog(sink, () => withTickPurpose('planning', () => {
            beginTickLoop('warmup_step', () => 10, 6)?.close();
            countCutReasons(reason);
        }));
        // the work of the job after its generation returns: the blast's properties and job checks
        checked(() => beginTickLoop('loss_trials', () => 20, 80)?.close());
    };
    const quiet: unknown[] = [];
    const logged: unknown[] = [];
    generatedWithMakerLog({}, SCRATCH, job, (sink, _repeat_check, checked) => generate(sink, checked), ledger => quiet.push(ledger));
    generatedWithMakerLog({ BLAST_LOG: '1' }, SCRATCH, job, (sink, _repeat_check, checked) => generate(sink, checked), ledger => logged.push(ledger));
    expect(quiet).toEqual([{ stepped: 30, left_out: 86, cut_left_out: 80, cut_reasons: reason }]);
    expect(logged).toEqual(quiet);
    const ticks = readLog(SCRATCH, job.key).filter(event => event.event === 'ticks');
    expect(ticks).toHaveLength(1);
    expect((ticks[0].rows as { ticks: number }[]).reduce((sum, row) => sum + row.ticks, 0)).toBe(30);
    expect((ticks[0].rows as { purpose: string }[]).filter(row => row.purpose === 'no_purpose')).toEqual([]);
});
