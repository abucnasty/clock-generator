// The run backend (src/crafting/plan/run-backend.ts, scripts/blast/blast.core.ts) on one corpus job, offline: run with
// vitest.core.config.ts (the engine from dist/). Every check passes only exactly; nothing fills in its own expected values.
//   CORE_TEST_JOB=<a corpus job folder>  CORE_TEST_ADDON=<engine.node>  CORE_TEST_RADIUS=<pickup-radius.json>  CORE_TEST_OUT=<a new folder>
// 1. Unset, nothing is loaded and the seam makes TypeScript's run alone.
// 2. The request the adapter builds is the corpus's own text, on every run of the job (config sha256, options text).
// 3. The core makes every run of the job from that request: the twelve fields, as codec values, and the ticks and loops
//    equal the record's (the offline replay of all the job's runs through the add-on).
// 4. Shadow mode on recorded runs: unaltered, equal; with one window moved by a tick on the core's side, a difference; with an
//    option the core does not read, a refusal by its name. A panic of the core and a bad request come back as refusals.
// 5. The second shadow and core mode on a sample of each purpose, with their controls.
// 6. The compact stock: the runs that ask a stock, without a reader, equal in the second shadow and in core mode; the compact
//    form read by stockOf equals the old form decoded whole; a count and a value moved are reported; a whole-run refusal
//    (the detail "full", refused before the run) falls back to TypeScript with its result and ledger.
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { expect, test } from 'vitest';
import { readCorpusJob, sha256, quiet } from './corpus-dump';
import { coreFromEnv, laterFirstTransfer, loadCore, openCoreJob } from './blast.core';
import { CORPUS_FIELDS, decodeCorpus } from '../../src/crafting/plan/run-corpus';
import { asCodec, installRunBackend, requestOf, runBackendCounts, runBackendOn, sameAsTheCore, withMembersUnread, type RunBackend } from '../../src/crafting/plan/run-backend';
import { fallbackReasonOf, runDifferences, setStockForm, stockOf, valueDifferences } from '../../src/crafting/plan/core-result';
import { alwaysEnabledByConfig, runBuild, trialRunOf } from '../../src/crafting/plan/unclocked-run';
import { withTickLedger, withTickPurpose, type TickLedgerCount } from '../../src/crafting/tick-ledger';

const JOB = process.env.CORE_TEST_JOB, ADDON = process.env.CORE_TEST_ADDON, RADIUS = process.env.CORE_TEST_RADIUS, OUT = process.env.CORE_TEST_OUT;
const ready = !!(JOB && ADDON && RADIUS && OUT);
const report: Record<string, unknown> = {};
const write = () => fs.writeFileSync(path.join(OUT!, 'report.json'), JSON.stringify(report, null, 1));

/** The seam input of a run as it was given: the record's options with the members the corpus left out put back */
function seamInputOf(job: ReturnType<typeof readCorpusJob>, run: any): { config: any; options: any } {
    const config = decodeCorpus(job.configs.get(run.config)!) as any;
    const options = decodeCorpus(run.options) as Record<string, unknown>;
    const given: Record<string, unknown> = { logger: quiet, ...options };
    if (run.dropped.includes('debug')) given.debug = undefined;
    if (run.dropped.includes('debug_steps')) given.debug_steps = undefined;
    return { config, options: given };
}

test.skipIf(!ready)('the run backend on one job: unset loads nothing; request, offline replay and shadow mode exact', () => {
    expect(fs.existsSync(OUT!), `${OUT} exists`).toBe(false);
    fs.mkdirSync(OUT!, { recursive: true });
    const job = readCorpusJob(JOB!);
    const runs = [...job.runs].sort((a, b) => a.seq - b.seq);
    report.job = job.job;
    report.runs = runs.length;

    // 1. unset: no backend, no add-on in the module cache, the backend module imports nothing of Node's
    const cache = () => Object.keys(createRequire(__filename).cache).filter(file => file.endsWith('.node'));
    expect(coreFromEnv({})).toBeUndefined();
    expect(runBackendOn()).toBe(false);
    expect(runBackendCounts()).toBeUndefined();
    const first = runs.find(run => run.purpose === 'first_span' && !run.windows_making)!;
    const unset = seamInputOf(job, first);
    runBuild(unset.config, unset.options);
    expect(runBackendCounts()).toBeUndefined();
    expect(cache()).toEqual([]);
    const backend_source = fs.readFileSync(path.resolve(__dirname, '../../src/crafting/plan/run-backend.ts'), 'utf8');
    expect(backend_source.match(/^import .* from "(fs|path|module|node:[a-z_]+|crypto)";$/m)).toBeNull();
    report.unset = { loaded: cache(), counts: null };

    // 2. the request text, on every run
    let request_equal = 0;
    const request_first: unknown[] = [];
    for (const run of runs) {
        const { config, options } = seamInputOf(job, run);
        const made = requestOf(config, options);
        const same = made.live.length === 0 && sha256(made.config_text) === run.config && made.options_text === run.options;
        if (same) request_equal++;
        else if (request_first.length < 3) request_first.push({ seq: run.seq, live: made.live, options: [made.options_text, run.options] });
    }
    report.request = { equal: request_equal, first_differ: request_first };
    write();
    expect(request_first).toEqual([]);
    expect(request_equal).toBe(runs.length);

    // 3. the offline replay: every run, in recorded order, through the add-on
    const binding = loadCore(ADDON!);
    expect(cache().length).toBe(1);
    const core = openCoreJob(binding, RADIUS!);
    let equal = 0, bytes_in = 0, bytes_out = 0;
    const differ: unknown[] = [];
    const refused: Record<string, number> = {};
    const started = performance.now();
    for (const run of runs) {
        const { config, options } = seamInputOf(job, run);
        const text = requestOf(config, options).text;
        const answer_text = core.call.run(text);
        bytes_in += text.length;
        bytes_out += answer_text.length;
        const answer = JSON.parse(answer_text);
        if (answer.ok !== true) {
            refused[answer.refused] = (refused[answer.refused] ?? 0) + 1;
            continue;
        }
        const field = CORPUS_FIELDS.find(name => !sameAsTheCore(run.fields[name], answer.fields[name]));
        if (field !== undefined) {
            differ.push({ seq: run.seq, purpose: run.purpose, member: field, core: asCodec(answer.fields[field]), recorded: run.fields[field] });
        } else if (!run.memo_hit && (answer.ticks !== run.ticks || answer.loop_count !== run.loops)) {
            differ.push({ seq: run.seq, purpose: run.purpose, member: 'ticks', core: [answer.ticks, answer.loop_count, answer.loops], recorded: [run.ticks, run.loops] });
        } else {
            equal++;
        }
    }
    report.offline = { runs: runs.length, equal, differ: differ.length, refused, first_differ: differ.slice(0, 5), core_ms: performance.now() - started,
        bytes_in, bytes_out, core_job: JSON.parse(binding.jobSizes(core.handle)) };
    write();
    expect(differ.slice(0, 1)).toEqual([]);
    expect(refused).toEqual({});
    expect(equal).toBe(runs.length);

    // 4. shadow mode on recorded runs, through the seam as a generation makes them
    const shadowOf = (run: any, alter?: (request: string) => string) => {
        const events: unknown[] = [];
        const backend: RunBackend = { mode: 'shadow', core: core.call, log: event => { events.push(event); }, ...(alter && { alter }) };
        installRunBackend(backend);
        try {
            const { config, options } = seamInputOf(job, run);
            const make = () => runBuild(config, options);
            if (run.windows_making) withTickPurpose('margin_check', make);
            else make();
            return { counts: runBackendCounts()!, events };
        } finally {
            installRunBackend(undefined);
        }
    };
    const moved = (request: string) => {
        const parsed = JSON.parse(request);
        const config = JSON.parse(parsed.config);
        const range = config.inserters.find((it: any) => (it.overrides?.enable_control?.ranges?.length ?? 0) > 0).overrides.enable_control.ranges[0];
        range.start += 1;
        range.end += 1;
        return JSON.stringify({ ...parsed, config: JSON.stringify(config) });
    };
    const unknown_option = (request: string) => {
        const parsed = JSON.parse(request);
        return JSON.stringify({ ...parsed, options: JSON.stringify({ ...JSON.parse(parsed.options), not_an_option: true }) });
    };
    const samples = runs.filter(run => run.purpose === 'first_span').slice(0, 3);
    const plain = samples.map(run => shadowOf(run));
    const negative = samples.map(run => shadowOf(run, moved));
    const refusal = shadowOf(samples[0], unknown_option);
    report.shadow = {
        samples: samples.map(run => run.seq),
        plain: plain.map(it => ({ compared: it.counts.compared, equal: it.counts.equal, differ: it.counts.differ, events: it.events })),
        negative: negative.map(it => ({ compared: it.counts.compared, differ: it.counts.differ, members: it.counts.differ_members, first: it.events[0] })),
        refusal: { refused: refusal.counts.refused, events: refusal.events },
        panic: JSON.parse(binding.panicCaughtForTest()),
        bad_request: JSON.parse(binding.runJob(core.handle, '{}')),
        no_job: JSON.parse(binding.runJob(987654, requestOf(seamInputOf(job, samples[0]).config, seamInputOf(job, samples[0]).options).text)),
    };
    write();
    for (const it of plain) expect([it.counts.runs, it.counts.compared, it.counts.equal, it.counts.differ]).toEqual([1, 1, 1, 0]);
    // the control: the first sample's window moved a tick is reported (test-1 found that the same move on the other two samples
    // changes none of the compared members; they are reported in the file, not asserted)
    expect([negative[0].counts.compared, negative[0].counts.differ]).toEqual([1, 1]);
    expect(refusal.counts.refused).toEqual({ 'run option: unknown field `not_an_option`': 1 });
    expect(report.shadow).toMatchObject({ panic: { ok: false, panic: true, refused: 'panic: a test panic' }, bad_request: { ok: false, panic: false },
        no_job: { ok: false, refused: 'no job 987654', panic: false } });

    // 5. the second shadow and core mode on a sample: up to 4 runs of each purpose, in recorded order
    const per_purpose = new Map<string, any[]>();
    for (const run of runs) {
        const kept = per_purpose.get(run.purpose) ?? [];
        if (kept.length < 4) kept.push(run);
        per_purpose.set(run.purpose, kept);
    }
    const sample = [...per_purpose.values()].flat().sort((a, b) => a.seq - b.seq);
    const answerable = sample.filter(run => fallbackReasonOf(seamInputOf(job, run).options) === undefined);
    const madeIn = (run: any, mode: 'shadow' | 'core' | undefined, alterAnswer?: (answer: any) => void, call: typeof core.call = core.call) => {
        let ledger: TickLedgerCount | undefined;
        if (mode !== undefined) installRunBackend({ mode, core: call, log: () => { }, ...(alterAnswer && { alterAnswer }) });
        try {
            const { config, options } = seamInputOf(job, run);
            const make = () => runBuild(config, options);
            const made = withTickLedger(count => { ledger = count; }, () => withTickPurpose(run.purpose, () => run.windows_making ? withTickPurpose('margin_check', make) : make()));
            return { made, ledger: ledger!, counts: runBackendCounts() };
        } finally {
            if (mode !== undefined) installRunBackend(undefined);
        }
    };
    const second: unknown[] = [];
    const core_mode: unknown[] = [];
    let second_equal = 0, core_equal = 0, ledger_equal = 0;
    const live_reads: Record<string, number> = {};
    for (const run of sample) {
        const shadow = madeIn(run, 'shadow');
        const full = shadow.counts!.full;
        const answers = answerable.includes(run);
        if (answers && full.compared === 1 && full.equal === 1) second_equal++;
        else if (answers) second.push({ seq: run.seq, purpose: run.purpose, full });
        // core mode against TypeScript alone: the result whole (deep, the skipped members by name) and the ledger's rows and shadows
        const base = madeIn(run, undefined);
        const cored = madeIn(run, 'core');
        const differences = runDifferences(base.made, cored.made, { trialRunOf, alwaysEnabledByConfig });
        for (const [member, reads] of Object.entries(cored.counts!.core_mode.live_reads)) live_reads[member] = (live_reads[member] ?? 0) + reads;
        const same_ledger = JSON.stringify(base.ledger) === JSON.stringify(cored.ledger);
        if (same_ledger) ledger_equal++;
        if (cored.counts!.core_mode.answered === (answers ? 1 : 0) && differences.length === 0) core_equal++;
        else core_mode.push({ seq: run.seq, purpose: run.purpose, answered: cored.counts!.core_mode.answered, fallback: cored.counts!.core_mode.fallback,
            differences: differences.slice(0, 5), same_ledger });
        if (!same_ledger && core_mode.length < 8) core_mode.push({ seq: run.seq, ledger: [base.ledger, cored.ledger] });
    }
    // the negative control: a history entry moved on the core's side is reported by the second shadow, member final_history
    const with_history = answerable.find(run => run.purpose === 'first_span') ?? answerable[0];
    const negative_full = madeIn(with_history, 'shadow', laterFirstTransfer).counts!.full;
    const planning = runs.find(run => run.purpose === 'planning');
    const planning_core = planning === undefined ? undefined : madeIn(planning, 'core').counts!.core_mode;
    // the second shadow's teeth on two more members: a transitions column and a scalar of the fields, moved on the core's side
    let moved_tick = false, moved_scalar = false;
    const transitions_full = madeIn(with_history, 'shadow', answer => {
        const entity = answer.transitions?.entities?.find((e: any) => Array.isArray(e.tick) && e.tick.length > 0);
        if (entity !== undefined) { entity.tick[0] += 1; moved_tick = true; }
    }).counts!.full;
    const scalar_full = madeIn(with_history, 'shadow', answer => {
        if (typeof answer.fields?.ticks_simulated === 'number') { answer.fields.ticks_simulated += 1; moved_scalar = true; }
    }).counts!.full;
    // core mode where the core fails: a refusal, a panic, a call that throws, and an answer the adapter cannot build; each run
    // goes to TypeScript, counted by its reason, and its result and ledger are TypeScript's own
    const base_of_history = madeIn(with_history, undefined);
    const failing: Record<string, { call?: typeof core.call; alter?: (answer: any) => void }> = {
        refused: { call: { run: () => JSON.stringify({ ok: false, refused: 'a test refusal', panic: false }) } },
        panic: { call: { run: () => JSON.stringify({ ok: false, refused: 'a test panic', panic: true }) } },
        threw: { call: { run: () => { throw new Error('a test throw'); } } },
        adapter: { alter: answer => { answer.transitions = { reasons: [], entities: 5, total_duration_ticks: 0 }; } },
    };
    const failures: Record<string, unknown> = {};
    for (const [name, how] of Object.entries(failing)) {
        const made = madeIn(with_history, 'core', how.alter, how.call ?? core.call);
        const cm = made.counts!.core_mode;
        failures[name] = { answered: cm.answered, fallback: cm.fallback, panics: cm.panics,
            differences: runDifferences(base_of_history.made, made.made, { trialRunOf, alwaysEnabledByConfig }).slice(0, 3),
            same_ledger: JSON.stringify(base_of_history.ledger) === JSON.stringify(made.ledger) };
    }
    report.full = { sample: sample.length, answerable: answerable.length, second_equal, second_differ: second.slice(0, 8), core_equal, ledger_equal,
        core_mode: core_mode.slice(0, 12), live_reads, negative: negative_full, negative_seq: with_history.seq, planning: planning_core ?? null,
        transitions_moved: { moved: moved_tick, full: transitions_full }, scalar_moved: { moved: moved_scalar, full: scalar_full }, failures };
    write();
    expect([moved_tick, moved_scalar]).toEqual([true, true]);
    expect(transitions_full.differ_members.state_transition_history).toBe(1);
    expect(scalar_full.differ_members.ticks_simulated).toBe(1);
    for (const [name, failure] of Object.entries(failures) as [string, any][]) {
        expect({ name, answered: failure.answered, fallbacks: Object.values(failure.fallback).reduce((a: number, b) => a + (b as number), 0),
            panics: failure.panics, differences: failure.differences, same_ledger: failure.same_ledger })
            .toEqual({ name, answered: 0, fallbacks: 1, panics: name === 'panic' ? 1 : 0, differences: [], same_ledger: true });
    }
    expect(Object.keys((failures.refused as any).fallback)).toEqual(['core refused: a test refusal']);
    expect(Object.keys((failures.panic as any).fallback)).toEqual(['core refused: a test panic']);
    expect(Object.keys((failures.threw as any).fallback)[0]).toMatch(/^core refused: /);
    expect(Object.keys((failures.adapter as any).fallback)[0]).toMatch(/^adapter: /);
    expect(live_reads).toEqual({});
    expect(second.slice(0, 1)).toEqual([]);
    expect(second_equal).toBe(answerable.length);
    expect(core_mode.slice(0, 1)).toEqual([]);
    expect(core_equal).toBe(sample.length);
    expect(ledger_equal).toBe(sample.length);
    expect(negative_full.differ_members.final_history).toBe(1);
    if (planning_core !== undefined) expect(planning_core.answered).toBe(0);

    // 5b. runs asked without their final history and transitions (`withMembersUnread`, backend `unread`): on the answerable
    // sample, core mode's result equals TypeScript's on every other member and in the stability check `trialRunOf` gives; the
    // two members are traps (a read throws and is counted); the shadow compares the rest; outside the scope nothing changes
    const unread_report: unknown[] = [];
    let unread_equal = 0, unread_trapped = 0, unread_shadow_equal = 0;
    for (const run of answerable) {
        const base = madeIn(run, undefined);
        const inside = (mode: 'shadow' | 'core') => {
            installRunBackend({ mode, core: core.call, log: () => { }, unread: true });
            try {
                const { config, options } = seamInputOf(job, run);
                const make = () => withMembersUnread(() => runBuild(config, options));
                return { made: withTickPurpose(run.purpose, () => run.windows_making ? withTickPurpose('margin_check', make) : make()), counts: runBackendCounts()! };
            } finally {
                installRunBackend(undefined);
            }
        };
        const cored = inside('core');
        const differences = runDifferences(base.made, cored.made, { trialRunOf, alwaysEnabledByConfig });
        const same_check = JSON.stringify(trialRunOf(base.made).stability_check) === JSON.stringify(trialRunOf(cored.made).stability_check);
        let trapped = false;
        try {
            void (cored.made.final_history as any).size;
        } catch (error) {
            trapped = (error as Error).name === 'CoreModeLiveReadError';
        }
        if (cored.counts.unread.runs === 1 && cored.counts.core_mode.answered === 1 && differences.length === 0 && same_check) unread_equal++;
        if (trapped) unread_trapped++;
        const shadowed = inside('shadow').counts;
        if (shadowed.unread.runs === 1 && shadowed.full.compared === 1 && shadowed.full.equal === 1) unread_shadow_equal++;
        else if (unread_report.length < 4) unread_report.push({ seq: run.seq, shadow: shadowed.full });
        if (unread_report.length < 4 && (differences.length > 0 || !same_check)) unread_report.push({ seq: run.seq, differences: differences.slice(0, 3), same_check });
    }
    report.unread = { answerable: answerable.length, equal: unread_equal, trapped: unread_trapped, shadow_equal: unread_shadow_equal, first: unread_report };
    write();
    expect([unread_equal, unread_trapped, unread_shadow_equal]).toEqual([answerable.length, answerable.length, answerable.length]);

    // 6. the compact stock (`stock_runs`) and a whole-run refusal: up to 4 runs that ask the stock, made as a generation without
    // the log makes them (no on_context: both sides then fill and run alike, READING.md §2)
    const stockRuns = runs.filter(run => seamInputOf(job, run).options.machine_stock === true).slice(0, 4);
    const noReader = (run: any) => {
        const { config, options } = seamInputOf(job, run);
        delete options.on_context;
        return { config, options };
    };
    // `detail`: the run asked with that stock detail in place of its own (both sides)
    const madeWithout = (run: any, mode: 'shadow' | 'core' | undefined, extra: Partial<RunBackend> = {}, detail?: string) => {
        let ledger: TickLedgerCount | undefined;
        if (mode !== undefined) installRunBackend({ mode, core: core.call, log: () => { }, ...extra });
        try {
            const { config, options } = noReader(run);
            if (detail !== undefined) options.stock_detail = detail;
            const made = withTickLedger(count => { ledger = count; }, () => withTickPurpose(run.purpose, () => runBuild(config, options)));
            return { made, ledger: ledger!, counts: runBackendCounts() };
        } finally {
            if (mode !== undefined) installRunBackend(undefined);
        }
    };
    const stock: unknown[] = [];
    let stock_shadow_equal = 0, stock_core_equal = 0, stock_forms_equal = 0, old_bytes = 0, runs_bytes = 0, periods_bytes = 0, stock_periods_equal = 0;
    let periodic_shadow_equal = 0, periodic_core_equal = 0, periodic_check_equal = 0, full_shadow_equal = 0, full_core_equal = 0;
    const full_report: unknown[] = [];
    for (const run of stockRuns) {
        // the same run with the full detail (every series: inputs, fuel, statuses, bars, the item in each hand): the second
        // shadow, and core mode against TypeScript's run
        const full_shadow = madeWithout(run, 'shadow', {}, 'full').counts!.full;
        if (full_shadow.compared === 1 && full_shadow.equal === 1) full_shadow_equal++;
        const full_base = madeWithout(run, undefined, {}, 'full');
        const full_cored = madeWithout(run, 'core', {}, 'full');
        const full_differences = runDifferences(full_base.made, full_cored.made, { trialRunOf, alwaysEnabledByConfig });
        if (full_cored.counts!.core_mode.answered === 1 && full_differences.length === 0
            && JSON.stringify(full_base.ledger) === JSON.stringify(full_cored.ledger)) full_core_equal++;
        full_report.push({ seq: run.seq, shadow: full_shadow, core: { answered: full_cored.counts!.core_mode.answered, fallback: full_cored.counts!.core_mode.fallback,
            differences: full_differences.slice(0, 3) } });
        const { config, options } = noReader(run);
        expect(fallbackReasonOf(options)).toBeUndefined();
        const shadow = madeWithout(run, 'shadow').counts!.full;
        if (shadow.compared === 1 && shadow.equal === 1) stock_shadow_equal++;
        const base = madeWithout(run, undefined);
        const cored = madeWithout(run, 'core');
        const differences = runDifferences(base.made, cored.made, { trialRunOf, alwaysEnabledByConfig });
        const same_ledger = JSON.stringify(base.ledger) === JSON.stringify(cored.ledger);
        if (cored.counts!.core_mode.answered === 1 && differences.length === 0 && same_ledger) stock_core_equal++;
        // the periodic form asked (setStockForm): the second shadow, its check of both forms, and core mode the same way
        setStockForm('periods');
        try {
            const periodic_shadow = madeWithout(run, 'shadow', { checkStockForms: true }).counts!;
            if (periodic_shadow.full.compared === 1 && periodic_shadow.full.equal === 1) periodic_shadow_equal++;
            if (periodic_shadow.stock_forms.compared === 1 && periodic_shadow.stock_forms.equal === 1) periodic_check_equal++;
            const periodic_core = madeWithout(run, 'core');
            if (periodic_core.counts!.core_mode.answered === 1 && runDifferences(base.made, periodic_core.made, { trialRunOf, alwaysEnabledByConfig }).length === 0
                && JSON.stringify(base.ledger) === JSON.stringify(periodic_core.ledger)) periodic_core_equal++;
        } finally {
            setStockForm('runs');
        }
        // the forms of one answer: the old one decoded whole, each compact one by stockOf
        const old_text = core.call.run(requestOf(config, options, { stock: true }).text);
        const runs_text = core.call.run(requestOf(config, options, { stock: true, stock_runs: true }).text);
        const periods_text = core.call.run(requestOf(config, options, { stock: true, stock_periods: true }).text);
        old_bytes += old_text.length;
        runs_bytes += runs_text.length;
        periods_bytes += periods_text.length;
        const old_stock = decodeCorpus(JSON.stringify(JSON.parse(old_text).stock));
        const forms = valueDifferences(old_stock, stockOf(JSON.parse(runs_text).stock), 'stock');
        if (forms.length === 0) stock_forms_equal++;
        const periodic = valueDifferences(old_stock, stockOf(JSON.parse(periods_text).stock), 'stock');
        if (periodic.length === 0) stock_periods_equal++;
        stock.push({ seq: run.seq, detail: options.stock_detail, shadow, core: { answered: cored.counts!.core_mode.answered, fallback: cored.counts!.core_mode.fallback,
            differences: differences.slice(0, 3), same_ledger }, forms: forms.slice(0, 3), periodic: periodic.slice(0, 3) });
    }
    // the periodic form's controls on the first run's answer: a repeat one more, a step moved, a code moved, each reported
    const firstSeries = (stock: any, test: (series: any[]) => boolean): any[] | undefined => {
        for (const entity of [...(stock?.machines ?? []), ...(stock?.inserters ?? [])]) {
            for (const [key, member] of Object.entries(entity)) {
                if (Array.isArray(member) && member.length === 5 && test(member)) return member;
                if (member !== null && typeof member === 'object' && !Array.isArray(member) && key !== 'held_item') {
                    for (const series of Object.values(member as object)) if (Array.isArray(series) && series.length === 5 && test(series)) return series;
                }
            }
        }
        return undefined;
    };
    const periodic_controls: Record<string, unknown> = {};
    if (stockRuns.length > 0) {
        const { config, options } = noReader(stockRuns[0]);
        const old_stock = decodeCorpus(JSON.stringify(JSON.parse(core.call.run(requestOf(config, options, { stock: true }).text)).stock));
        const text = core.call.run(requestOf(config, options, { stock: true, stock_periods: true }).text);
        for (const [name, change] of Object.entries({
            repeat: (s: any) => { const x = firstSeries(s, it => it[2] > 0); if (x) { x[2] += 1; x[4] = [...x[4]]; return true; } return false; },
            prelude: (s: any) => { const x = firstSeries(s, it => it[0].length >= 2 && typeof it[0][0] === 'number'); if (x) { x[0][0] += 1; return true; } return false; },
            code: (s: any) => { const x = s.inserters?.find((it: any) => Array.isArray(it.factorio_state) && it.factorio_state.length === 5 && it.factorio_state[0].length >= 2)?.factorio_state;
                if (x && s.names.length > 1) { x[0][0] = (x[0][0] + 1) % s.names.length; return true; } return false; },
        } as Record<string, (s: any) => boolean>)) {
            const stock = JSON.parse(text).stock;
            const moved = change(stock);
            let found: unknown;
            try {
                found = valueDifferences(old_stock, stockOf(stock), 'stock').length;
            } catch (error) {
                found = `threw: ${error instanceof Error ? error.message : String(error)}`;
            }
            periodic_controls[name] = { moved, differences: found };
        }
    }
    // the controls: a run list's first count one more, and its first value changed, on the core's side: the second shadow
    // reports machine_stock; a run list of odd length cannot be built (the adapter's error, a fallback)
    const firstList = (answer: any): any[] | undefined => {
        for (const entity of [...(answer.stock?.machines ?? []), ...(answer.stock?.inserters ?? [])]) {
            for (const member of Object.values(entity)) {
                if (Array.isArray(member) && member.length >= 2) return member;
                if (member !== null && typeof member === 'object') {
                    for (const series of Object.values(member as object)) if (Array.isArray(series) && series.length >= 2) return series;
                }
            }
        }
        return undefined;
    };
    let count_moved = false, value_moved = false;
    const stock_controls = stockRuns.length === 0 ? null : {
        count: madeWithout(stockRuns[0], 'shadow', { alterAnswer: answer => { const list = firstList(answer); if (list !== undefined) { list[1] += 1; count_moved = true; } } }).counts!.full,
        value: madeWithout(stockRuns[0], 'shadow', { alterAnswer: answer => {
            const list = firstList(answer);
            if (list !== undefined) { list[0] = typeof list[0] === 'number' ? list[0] + 1 : typeof list[0] === 'boolean' ? !list[0] : `${list[0]}x`; value_moved = true; }
        } }).counts!.full,
        odd: madeWithout(stockRuns[0], 'core', { alterAnswer: answer => { firstList(answer)?.push(1); } }).counts!.core_mode,
        // a stock the core refuses before the run (a detail it does not know): the whole run is refused, TypeScript makes it
        refused_before: (() => {
            const base = madeWithout(stockRuns[0], undefined);
            const cored = madeWithout(stockRuns[0], 'core', { alter: request => {
                const parsed = JSON.parse(request);
                return JSON.stringify({ ...parsed, options: JSON.stringify({ ...JSON.parse(parsed.options), stock_detail: 'no-such-detail' }) });
            } });
            return { core_mode: cored.counts!.core_mode, refused: cored.counts!.refused,
                differences: runDifferences(base.made, cored.made, { trialRunOf, alwaysEnabledByConfig }).slice(0, 3),
                same_ledger: JSON.stringify(base.ledger) === JSON.stringify(cored.ledger) };
        })(),
    };
    report.stock = { count: stockRuns.length, seqs: stockRuns.map(run => run.seq), shadow_equal: stock_shadow_equal, core_equal: stock_core_equal,
        forms_equal: stock_forms_equal, periods_equal: stock_periods_equal, periodic_shadow_equal, periodic_check_equal, periodic_core_equal,
        old_bytes, runs_bytes, periods_bytes, runs: stock, controls: stock_controls, periodic_controls, count_moved, value_moved,
        full: { shadow_equal: full_shadow_equal, core_equal: full_core_equal, runs: full_report } };
    write();
    expect(stockRuns.length).toBeGreaterThan(0);
    expect([full_shadow_equal, full_core_equal]).toEqual([stockRuns.length, stockRuns.length]);
    expect(stock_forms_equal).toBe(stockRuns.length);
    expect(stock_periods_equal).toBe(stockRuns.length);
    expect([periodic_shadow_equal, periodic_check_equal, periodic_core_equal]).toEqual([stockRuns.length, stockRuns.length, stockRuns.length]);
    for (const [name, control] of Object.entries(periodic_controls) as [string, any][]) {
        if (control.moved) expect({ name, found: control.differences !== 0 }).toEqual({ name, found: true });
    }
    expect((periodic_controls.repeat as any)?.moved).toBe(true);
    expect(stock_shadow_equal).toBe(stockRuns.length);
    expect(stock_core_equal).toBe(stockRuns.length);
    expect([count_moved, value_moved]).toEqual([true, true]);
    expect(stock_controls!.count.differ_members.machine_stock).toBe(1);
    expect(stock_controls!.value.differ_members.machine_stock).toBe(1);
    expect(stock_controls!.odd.answered).toBe(0);
    expect(Object.keys(stock_controls!.odd.fallback)[0]).toMatch(/^adapter: the core's stock: /);
    expect(stock_controls!.refused_before.core_mode.answered).toBe(0);
    expect(stock_controls!.refused_before.core_mode.fallback).toEqual({ 'core refused: the stock detail no-such-detail': 1 });
    expect(stock_controls!.refused_before.differences).toEqual([]);
    expect(stock_controls!.refused_before.same_ledger).toBe(true);
    core.close();
});
