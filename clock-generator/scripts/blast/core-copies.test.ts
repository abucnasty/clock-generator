// The run backend's hook above the seam for the loss trials on the copies (src/crafting/plan/run-backend.ts `copiesLossRun`),
// offline on the corpus: run with vitest.core.config.ts (the engine from dist/). Every check passes only exactly.
//   CORE_TEST_DUMP=<corpus dump folder>  CORE_TEST_ADDON=<engine.node>  CORE_TEST_RADIUS=<pickup-radius.json>  CORE_TEST_OUT=<a new folder>
//   CORE_TEST_MORE=<job folder>,...   optional: more corpus job folders (one-job dumps), checked the same way; with them, the
//                                 part copies (a later copy that is a Set) are counted, and every one must be answered
// 1. The request: for every copies loss run of the corpus's copies jobs, the hook's request made from the run's copies record
//    (what `runOnSharedLanes` was given, through `copiesLossSeamInput`, the hook's own builder) equals the record at the seam:
//    the config's sha256, the options text, and as a value the copies record's layout with the record's config as its member
//    `config` (what the request carries). The control: the same request without the start rule differs on every run.
// 2. The answer: the add-on answers each from that request (with its layout), the twelve fields as codec values and the ticks
//    and loops equal the record's; the loss outcome built from the answer (`lossOutcomeOf`) equals the record's decoded deep.
//    The runs of jobs the core refuses for their engine parts are counted by reason.
// 3. The hook end to end on every run the core answers: TypeScript alone (under a ledger), shadow mode (request equal to the
//    seam's, outcome, loops and fills equal) and core mode (the outcome deep equal to TypeScript's and the ledger whole equal:
//    rows, memo hits, warm-up shadows). Controls: an outcome moved on the core's side is reported by the shadow; a request
//    without its layout is refused and falls back to TypeScript, with TypeScript's outcome and ledger.
import fs from 'fs';
import path from 'path';
import { expect, onTestFinished, test } from 'vitest';
import { readCorpusJob, sha256, quiet, windowsOf } from './corpus-dump';
import { loadCore, openCoreJob } from './blast.core';
import { CORPUS_FIELDS, decodeCorpus, encodeCorpus, sameCodecValue } from '../../src/crafting/plan/run-corpus';
import { asCodec, copiesRequestOf, installRunBackend, runBackendCounts, sameAsTheCore, type RunBackend } from '../../src/crafting/plan/run-backend';
import { lossOutcomeOf, PROVEN_CORE_PARTS, setMergedParts, valueDifferences } from '../../src/crafting/plan/core-result';
import { copiesLossSeamInput, lossOutcomeOnSharedLanes } from '../../src/crafting/shared-lane-model';
import { withTickLedger, withTickPurpose, type TickLedgerCount } from '../../src/crafting/tick-ledger';

const DUMP = process.env.CORE_TEST_DUMP, ADDON = process.env.CORE_TEST_ADDON, RADIUS = process.env.CORE_TEST_RADIUS, OUT = process.env.CORE_TEST_OUT;
const ready = !!(DUMP && ADDON && RADIUS && OUT);
const JOBS = ['config-METALLURGIC_SCIENCE_45', 'config-ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED', 'config-UTILITY_SCIENCE_120',
    'config-UTILITY_SCIENCE_320_METERED_TAKERS', 'config-AUTOMATION_SCIENCE_240', 'config-FLYING_ROBOT_FRAME_80', 'variants-AUTOMATION_SCIENCE_240_ONE_OUTPUT_SWING'];
const MORE = (process.env.CORE_TEST_MORE ?? '').split(',').filter(folder => folder !== '');
const FOLDERS = [...JOBS.map(name => path.join(DUMP ?? '', name)), ...MORE];
/** Whether a layout holds a part copy: a later copy that is a Set (the codec's `{"~set": [...]}`) */
const holdsPartCopy = (layout: any): boolean => Array.isArray(layout?.copies?.later) && layout.copies.later.some((copy: unknown) => copy instanceof Set);
const report: Record<string, any> = {};
const write = () => fs.writeFileSync(path.join(OUT!, 'report.json'), JSON.stringify(report, null, 1));

/** What `runOnSharedLanes` was given for a recorded run, from its copies record */
function givenOf(job: ReturnType<typeof readCorpusJob>, record: any) {
    return {
        config: decodeCorpus(job.configs.get(record.config)!) as any,
        windows: windowsOf(decodeCorpus(record.windows)),
        window_cycle: decodeCorpus(record.window_cycle) as any,
        layout: decodeCorpus(record.layout) as any,
        window_cycles: decodeCorpus(record.window_cycles) as number,
        trial: decodeCorpus(record.disturbance_trial) as any,
    };
}

/**
 * The layout a request carries for a recorded run: the copies record's layout with the config `runOnSharedLanes` was given
 * (the record's config) as its member `config`, as `copiesRequestOf` adds it
 */
function recordedLayoutOf(job: ReturnType<typeof readCorpusJob>, record: any): unknown {
    return { ...(decodeCorpus(record.layout) as object), config: decodeCorpus(job.configs.get(record.config)!) };
}

test.skipIf(!ready)('the hook above the seam for the loss trials on the copies: request, answer, shadow and core mode exact', () => {
    expect(fs.existsSync(OUT!), `${OUT} exists`).toBe(false);
    fs.mkdirSync(OUT!, { recursive: true });
    const binding = loadCore(ADDON!);
    const core = openCoreJob(binding, RADIUS!);
    report.jobs = {};
    const answered: { job: ReturnType<typeof readCorpusJob>; run: any; record: any }[] = [];
    let request_runs = 0, request_equal = 0, without_start_differ = 0, answer_equal = 0, outcome_equal = 0;
    const request_first: unknown[] = [], answer_first: unknown[] = [];
    const refused: Record<string, number> = {};
    const part = { loss_runs: 0, answered: 0, answer_equal: 0, refused: 0 };
    for (const folder of FOLDERS) {
        const job = readCorpusJob(folder);
        const name = job.job;
        const of_job = report.jobs[name] = { loss_runs: 0, request_equal: 0, answered: 0, answer_equal: 0, refused: 0, part_copies: 0 };
        for (const run of [...job.runs].sort((a, b) => a.seq - b.seq)) {
            const request = job.requests.get(run.origin);
            if (request === undefined || request.copies === null || request.copies === undefined || !run.options.includes('"disturbance_trial"')) continue;
            const record = job.copies.get(request.copies);
            const given = givenOf(job, record);
            of_job.loss_runs++;
            request_runs++;
            const is_part = holdsPartCopy(given.layout);
            if (is_part) { of_job.part_copies++; part.loss_runs++; }
            // 1. the request, as the hook builds it (under the purpose that made windows where the run was inside one)
            const build = () => copiesLossSeamInput(given.config, given.windows, given.window_cycle, given.layout, given.window_cycles, quiet, given.trial);
            const input = run.windows_making ? withTickPurpose('margin_check', build) : build();
            const made = copiesRequestOf(input, { shadow: true });
            const layout_equal = sameCodecValue(decodeCorpus(made.layout_text), recordedLayoutOf(job, record));
            const same = made.live.length === 0 && sha256(made.config_text) === run.config && made.options_text === run.options && layout_equal;
            if (same) { request_equal++; of_job.request_equal++; }
            else if (request_first.length < 3) request_first.push({ job: name, seq: run.seq, live: made.live, config: [sha256(made.config_text), run.config],
                options: [made.options_text, run.options], layout_equal });
            const { fill_start: _start, ...without_start } = input.options;
            if (encodeCorpus(without_start).text !== run.options) without_start_differ++;
            // 2. the answer
            const answer = JSON.parse(core.call.run(made.text));
            if (answer.ok !== true) {
                refused[answer.refused] = (refused[answer.refused] ?? 0) + 1;
                of_job.refused++;
                if (is_part) part.refused++;
                continue;
            }
            of_job.answered++;
            if (is_part) part.answered++;
            const field = CORPUS_FIELDS.find(f => !sameAsTheCore(run.fields[f], answer.fields[f]));
            const outcome = valueDifferences(decodeCorpus(run.fields.disturbance_trial), lossOutcomeOf(answer), 'disturbance_trial');
            if (outcome.length === 0) outcome_equal++;
            if (field === undefined && answer.ticks === run.ticks && answer.loop_count === run.loops && outcome.length === 0) {
                answer_equal++;
                of_job.answer_equal++;
                if (is_part) part.answer_equal++;
                answered.push({ job, run, record });
            } else if (answer_first.length < 3) {
                answer_first.push({ job: name, seq: run.seq, field, core: field && asCodec(answer.fields[field]).slice(0, 300), recorded: field && run.fields[field]?.slice(0, 300),
                    ticks: [answer.ticks, answer.loop_count, run.ticks, run.loops], outcome });
            }
        }
    }
    report.request = { runs: request_runs, equal: request_equal, without_start_differ, first_differ: request_first };
    report.answer = { answered: answered.length, equal: answer_equal, outcome_equal, refused, first_differ: answer_first };
    report.part_copies = part;
    write();
    expect(request_first).toEqual([]);
    expect(request_equal).toBe(request_runs);
    expect(without_start_differ).toBe(request_runs);
    expect(answer_first).toEqual([]);
    if (MORE.length > 0) {
        expect(part.loss_runs).toBeGreaterThan(0);
        expect(part.refused).toBe(0);
        expect(part.answer_equal).toBe(part.loss_runs);
    }

    // 3. the hook end to end, on every run the core answers, with the merged parts the blast's proven mode asks (the shapes of
    //    a run of the copies among them), set back when the test ends
    const merged_before = setMergedParts(PROVEN_CORE_PARTS.merged);
    onTestFinished(() => { setMergedParts(merged_before); });
    const madeIn = (entry: typeof answered[number], mode: 'shadow' | 'core' | undefined, extra: Partial<RunBackend> = {}) => {
        const given = givenOf(entry.job, entry.record);
        let ledger: TickLedgerCount | undefined;
        const events: any[] = [];
        if (mode !== undefined) installRunBackend({ mode, core: core.call, log: event => { events.push(event); }, ...extra });
        try {
            const outcome = withTickLedger(count => { ledger = count; }, () => withTickPurpose('trial_copies', () =>
                lossOutcomeOnSharedLanes(given.config, given.windows, given.window_cycle, given.layout, given.window_cycles, quiet, given.trial), { claim: true }));
            return { outcome, ledger: ledger!, counts: runBackendCounts(), events };
        } finally {
            if (mode !== undefined) installRunBackend(undefined);
        }
    };
    let ts_record = 0, shadow_equal = 0, core_equal = 0, ledger_equal = 0;
    const end_first: unknown[] = [];
    // every reason the hook gave a run to TypeScript, by count, in each mode
    const fallback_reasons: Record<'shadow' | 'core', Record<string, number>> = { shadow: {}, core: {} };
    const countFallbacks = (mode: 'shadow' | 'core', fallback: Record<string, number>) => {
        for (const [reason, runs] of Object.entries(fallback)) fallback_reasons[mode][reason] = (fallback_reasons[mode][reason] ?? 0) + runs;
    };
    let ms_ts = 0, ms_core = 0;
    for (const entry of answered) {
        const t0 = performance.now();
        const base = madeIn(entry, undefined);
        ms_ts += performance.now() - t0;
        if (encodeCorpus(base.outcome).text === entry.run.fields.disturbance_trial) ts_record++;
        const shadow = madeIn(entry, 'shadow');
        const hook = shadow.counts!.copies_hook;
        countFallbacks('shadow', hook.fallback);
        const shadow_ok = hook.runs === 1 && hook.request_equal === 1 && hook.compared === 1 && hook.equal === 1;
        if (shadow_ok) shadow_equal++;
        const t1 = performance.now();
        const cored = madeIn(entry, 'core');
        ms_core += performance.now() - t1;
        countFallbacks('core', cored.counts!.copies_hook.fallback);
        const differences = valueDifferences(base.outcome, cored.outcome, 'disturbance_trial');
        const same_ledger = JSON.stringify(base.ledger) === JSON.stringify(cored.ledger);
        if (same_ledger) ledger_equal++;
        const core_ok = cored.counts!.copies_hook.answered === 1 && cored.counts!.runs === 0 && differences.length === 0;
        if (core_ok) core_equal++;
        if ((!shadow_ok || !core_ok || !same_ledger) && end_first.length < 4) {
            end_first.push({ job: entry.job.job, seq: entry.run.seq, hook: shadow_ok ? 'equal' : hook, shadow_events: shadow.events.filter(e => e.kind !== 'copies_run' && e.kind !== 'run').slice(0, 3),
                core: { hook: cored.counts!.copies_hook, seam_runs: cored.counts!.runs, differences }, ledger: same_ledger ? 'equal' : [base.ledger, cored.ledger] });
        }
    }
    report.end_to_end = { runs: answered.length, ts_equal_to_record: ts_record, shadow_equal, core_equal, ledger_equal, ms_ts, ms_core, fallback_reasons, first: end_first };
    write();

    // the controls, on the first run of each job answered
    const firsts = Object.keys(report.jobs).map(name => answered.find(entry => entry.job.job === name)).filter(entry => entry !== undefined) as typeof answered;
    const controls: unknown[] = [];
    let moved_reported = 0, no_layout_fallback = 0;
    for (const entry of firsts) {
        const base = madeIn(entry, undefined);
        const moved = madeIn(entry, 'shadow', { alterAnswer: answer => {
            const trial = answer.fields?.disturbance_trial?.trials?.[0];
            if (trial !== undefined && typeof trial.loss_ticks === 'number') trial.loss_ticks += 1;
        } }).counts!.copies_hook;
        if (moved.differ === 1 && moved.differ_members.disturbance_trial === 1) moved_reported++;
        const no_layout = madeIn(entry, 'core', { alter: request => { const { copies: _copies, ...rest } = JSON.parse(request); return JSON.stringify(rest); } });
        const fallback = Object.keys(no_layout.counts!.copies_hook.fallback);
        const ok = no_layout.counts!.copies_hook.answered === 0 && fallback.length === 1 && fallback[0].startsWith('core refused: ')
            && valueDifferences(base.outcome, no_layout.outcome, 'disturbance_trial').length === 0 && JSON.stringify(base.ledger) === JSON.stringify(no_layout.ledger);
        if (ok) no_layout_fallback++;
        controls.push({ job: entry.job.job, seq: entry.run.seq, moved: { differ: moved.differ, members: moved.differ_members }, no_layout: { fallback: no_layout.counts!.copies_hook.fallback, ok } });
    }
    report.controls = { runs: firsts.length, moved_reported, no_layout_fallback, each: controls };
    write();
    core.close();
    expect(end_first).toEqual([]);
    expect(ts_record).toBe(answered.length);
    expect(shadow_equal).toBe(answered.length);
    expect(core_equal).toBe(answered.length);
    expect(ledger_equal).toBe(answered.length);
    expect(moved_reported).toBe(firsts.length);
    expect(no_layout_fallback).toBe(firsts.length);
});
