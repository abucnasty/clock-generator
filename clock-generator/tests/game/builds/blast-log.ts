// The maker log of a blast job, written beside the blast's output (scripts/blast/MAKER-LOG.md): one JSON line an event, one file
// a job, `<out>/maker-log/<job>.jsonl`. Off unless BLAST_LOG=1 (`blast.sh run --log`); its repeat check off unless BLAST_REPEAT_CHECK=1 too. Used by scripts/blast/blast.blastrun.ts, which
// finds this file beside the builds' tests, and by the tests of the log. The record does not compare the job's loop ledger.
import fs from 'fs'; import path from 'path';
import { MAKER_LOG_EVENTS, shadowEventOf, ticksEventOf, type MakerLogEvent, type MakerLogSink } from '../../../src/crafting/run-log/maker-log';
import { withTickLedger, withTickPurpose, type CutReasons, type TickLedgerRow } from '../../../src/crafting/run-log/tick-ledger';

export interface JobLoopLedger {
    stepped: number;
    left_out: number;
    cut_left_out: number;
    cut_reasons: CutReasons;
}

function jobWork(rows: readonly TickLedgerRow[], cut_reasons: CutReasons): JobLoopLedger {
    const work: JobLoopLedger = { stepped: 0, left_out: 0, cut_left_out: 0, cut_reasons };
    for (const row of rows) {
        if (row.purpose === 'repeat_check') continue;
        work.stepped += row.ticks;
        work.left_out += row.left_out ?? 0;
        if (row.loop === 'loss_trials') work.cut_left_out += row.left_out ?? 0;
    }
    return work;
}

/** Whether the blast writes the maker log: the switch of `blast.sh run --log` */
export function makerLogSwitchedOn(env: Record<string, string | undefined>): boolean {
    return env.BLAST_LOG === '1';
}

/** Whether the maker log also holds the repeat check of each listed clock: the switch of `blast.sh run --repeat-check`, with the log on */
export function repeatCheckSwitchedOn(env: Record<string, string | undefined>): boolean {
    return makerLogSwitchedOn(env) && env.BLAST_REPEAT_CHECK === '1';
}

/** The folder of the logs in a blast's output */
export function makerLogFolder(out: string): string {
    return path.join(out, 'maker-log');
}

/**
 * The blast's checks of a job's result after its generation returns (its properties and job checks): their runs are counted to
 * the purpose `job_check`, all of them, with no maker. Only the ledger reads the purpose: the checks run as they run without it.
 */
export function jobChecked<T>(work: () => T): T {
    return withTickPurpose('job_check', work, { claim: true });
}

/**
 * Runs a job's generation with a sink for the maker log and writes the job's log when it returns; where the switch is off the generation
 * is given no sink and nothing is written, not even the folder. A generation that throws writes no log. `repeat_check` says whether
 * the generation is asked for the repeat check (`repeatCheckSwitchedOn`). `generate` runs its checks after the generation in
 * `jobChecked`, given as its third argument.
 */
export function generatedWithMakerLog<T>(env: Record<string, string | undefined>, out: string, job: { key: string; group: string; name: string },
    generate: (sink: MakerLogSink | undefined, repeat_check: boolean, checked: typeof jobChecked) => T, onWork?: (work: JobLoopLedger) => void): T {
    if (!makerLogSwitchedOn(env)) {
        return withTickLedger(onWork === undefined ? undefined : count => onWork(jobWork(count.rows, count.cut_reasons)),
            () => generate(undefined, false, jobChecked), { read_shadows: false });
    }
    // the ledger counts the whole job, as with the log off: the log's own ledger (`withMakerLog`) opens inside this one and
    // counts to it, and its `ticks` and `shadow` events are this one's
    const events: MakerLogEvent[] = [];
    const generated = withTickLedger(count => {
        events.push(ticksEventOf(count), shadowEventOf(count));
        onWork?.(jobWork(count.rows, count.cut_reasons));
    }, () => generate(event => { events.push(event); }, repeatCheckSwitchedOn(env), jobChecked));
    writeMakerLog(out, job, events);
    return generated;
}

/**
 * The lines of a job's log: the events in the order of their kinds (`MAKER_LOG_EVENTS`), those of one kind in the order they were made, each
 * with the job's key first. The `job` event also names the job's group and name. The seconds are the last line, so that two logs of one job
 * are the same without it.
 */
export function makerLogLines(job: { key: string; group: string; name: string }, events: readonly MakerLogEvent[]): string[] {
    const rank = (event: MakerLogEvent) => MAKER_LOG_EVENTS.indexOf(event.event as (typeof MAKER_LOG_EVENTS)[number]);
    return events.map((event, index) => ({ event, index }))
        .sort((a, b) => rank(a.event) - rank(b.event) || a.index - b.index)
        .map(({ event }) => JSON.stringify({ job: job.key, ...(event.event === 'job' && { group: job.group, name: job.name }), ...event }));
}

/** Writes a job's log whole, through a temporary file and a rename, so that a job claimed again never leaves lines twice. Returns the file */
export function writeMakerLog(out: string, job: { key: string; group: string; name: string }, events: readonly MakerLogEvent[]): string {
    const folder = makerLogFolder(out);
    fs.mkdirSync(folder, { recursive: true });
    const file = path.join(folder, `${job.key}.jsonl`);
    const tmp = path.join(folder, `.${job.key}.jsonl.${process.pid}.tmp`);
    fs.writeFileSync(tmp, makerLogLines(job, events).join('\n') + '\n');
    fs.renameSync(tmp, file);
    return file;
}
