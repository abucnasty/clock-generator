import fs from 'fs'; import path from 'path';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadConfigFromFile } from '../../../src/config/loader';
import { config_paths } from '../../../src/config/config-paths';
import { MAKER_LOG_EVENTS, MAKER_LOG_FORMAT, MAKER_REASON_CODES, type MakerLogEvent } from '../../../src/crafting/run-log/maker-log';
import { makerLogLines } from './blast-log';
import { generatedConfig, readLog, scratchFolder } from './maker-log-jobs';
import { openNativeSession } from '../../../src/node';
import { watchNativeTicks } from '../../core/core-backend';
import { PRIMARY_PLANNING_MAKER } from '../../../src/crafting/alternatives/alternatives-types';
import { ORDINARY_MODEL_VERSION } from '../../../src/crafting/search/ordinary/planner';

/** The kinds of event a job gives only where its copies share a lane */
const LANE_KINDS = ['job_lanes', 'lane_facts'];
/** The kinds of event a job gives only where it has repeated groups of machines (asserted on two groups of a foundry and two assemblers, region-layer.generation.test.ts) */
const REGION_KINDS = ['region_stagger'];
/** The kinds of event a job gives only where a whole-tick Takt Batches call runs the window room step, which depends on the build */
const STEP_KINDS = ['takt_step'];
/** The kinds of event a job gives only where a neighbour of the selected clock is made (asserted in neighbour-clocks.generation.test.ts); this one drops each neighbour before that */
const NEIGHBOUR_OUTCOME_KINDS = ['neighbour_outcome'];
/** The kinds of event a job gives only when CLOCK_FIND_PREVIEW is "0" or "1" (find_preview only on "1"); the blast passes the switch through (scripts/blast/key.py) */
const FIND_KINDS = ['find_preview', 'find_confirmed', 'find_examined'];
/** The kinds of event a job gives only when its generation asks for a priced proof (Search deeper) through the Node core */
const PROOF_KINDS = ['proof_cache'];
/** The kinds of event only a staged generation gives (src/crafting/alternatives/staged.ts; asserted in staged.generation.test.ts) */
const STAGED_KINDS = ['stage_ticks', 'staged_manifest', 'staged_pool'];
const SCRATCH = scratchFolder('maker-log-test');

/** A sample generated as the blast generates it */
function generated(name: keyof typeof config_paths, env: Record<string, string>, out: string) {
    return loadConfigFromFile(config_paths[name]).then(config => generatedConfig(`config-${name}`, name, config, env, out));
}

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
        for (const kind of MAKER_LOG_EVENTS.filter(it => !LANE_KINDS.includes(it) && !REGION_KINDS.includes(it) && !STEP_KINDS.includes(it) && !NEIGHBOUR_OUTCOME_KINDS.includes(it) && !FIND_KINDS.includes(it) && !PROOF_KINDS.includes(it) && !STAGED_KINDS.includes(it))) expect(events.filter(it => it.event === kind).length, `no ${kind} event`).toBeGreaterThan(0);
        for (const kind of [...REGION_KINDS, ...STAGED_KINDS, ...NEIGHBOUR_OUTCOME_KINDS]) expect(events.filter(it => it.event === kind), `a ${kind} event`).toEqual([]);
        for (const kind of PROOF_KINDS) expect(events.filter(it => it.event === kind), `a ${kind} event`).toEqual([]);
        if (process.env.CLOCK_FIND_PREVIEW === undefined) for (const kind of FIND_KINDS) expect(events.filter(it => it.event === kind), `a ${kind} event`).toEqual([]);
        expect(events.every(it => it.job === 'config-ACCUMULATOR_320')).toBe(true);
        expect(events.every(it => (MAKER_LOG_EVENTS as readonly string[]).includes(it.event))).toBe(true);
    });

    it('lists the events in the order of their kinds, the job first and the seconds last', () => {
        const kinds = events.map(it => MAKER_LOG_EVENTS.indexOf(it.event as (typeof MAKER_LOG_EVENTS)[number]));
        expect(kinds).toEqual([...kinds].sort((a, b) => a - b));
        expect(events[0]).toMatchObject({ event: 'job', format: MAKER_LOG_FORMAT, ranking_model: ORDINARY_MODEL_VERSION, group: 'config', name: 'ACCUMULATOR_320' });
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
        const rows = ticks[0].rows as { maker: string | null; purpose: string; stage: string; loop: string; runs: number; ticks: number }[];
        expect(rows.length).toBeGreaterThan(0);
        for (const row of rows) expect(Object.keys(row).sort()).toEqual(['left_out', 'loop', 'maker', 'purpose', 'runs', 'stage', 'ticks']);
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
