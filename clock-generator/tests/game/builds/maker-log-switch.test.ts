import { itemRef as fixtureItem, type ItemRef } from '../../../src/data/item-ref';
import { timetable_recorders } from '../../../src/crafting/run-log/timetable';
import fs from 'fs'; import path from 'path';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadConfigFromFile, parseConfig } from '../../../src/config/loader';
import { config_paths } from '../../../src/config/config-paths';
import { withPlanningPeriod } from '../../../src/config/planning-period';
import { timedMaker, withMakerLog, type MakerLogEvent, type MakerLogSink } from '../../../src/crafting/run-log/maker-log';
import { generatedWithMakerLog, makerLogFolder, makerLogSwitchedOn, repeatCheckSwitchedOn } from './blast-log';
import { generatedConfig, quiet, readLog, scratchFolder } from './maker-log-jobs';
import { digestAlternative, digestJob } from '../../../scripts/blast/blast.digest';
import { windowsHashOf } from '../../../src/crafting/run-log/maker-log-events';
import { beginTickLoop, countCutReasons, emptyCutReasons, tickLedgerOn, withTickPurpose } from '../../../src/crafting/run-log/tick-ledger';
import { generateClockAlternatives } from '../../../src/crafting/alternatives/alternatives';
import { RANKING_MODEL } from '../../../src/crafting/search';

// The tests of the maker log that need no generation of the job in maker-log.test.ts, the longest one: they run beside it.

/** The fields of each kind of event checked by the format contract */
const FIRST_FORMAT_FIELDS: Record<string, string[]> = {
    job: ['copies', 'copy_offset', 'event', 'format', 'group', 'job', 'name', 'ranking_model', 'recipe', 'shared_lanes', 'unknown_end_lanes'],
    clock: ['event', 'holds', 'id', 'job', 'listed_index', 'loss_trials', 'maker', 'meets_target_rate', 'ranked_wake_ups', 'selected',
        'shared_lane_losses', 'shared_lanes_not_checked', 'verdict', 'wake_ups', 'window_cycle_ticks'],
};
const SCRATCH = scratchFolder('maker-log-switch-test');
beforeAll(() => fs.rmSync(SCRATCH, { recursive: true, force: true }));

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
        expect(events.find(it => it.event === 'job')!.ranking_model).toBe(RANKING_MODEL.short_name);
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
    let started = 0;
    let done = Infinity;
    const result = generateClockAlternatives(config, { logger: quiet, makerLog: event => events.push(event),
        onProgress: progress => {
            if (!started) started = performance.now();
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
    expect(holding_time.seconds).toBeLessThan(done);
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
