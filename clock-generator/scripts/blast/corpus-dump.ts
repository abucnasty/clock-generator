// The reader of a corpus dump: one folder a job with every run's input and result in the run codec
// (src/crafting/plan/run-corpus.ts), recorded once by TypeScript. The run backend's offline
// tests (core-adapter.test.ts, core-copies.test.ts) read the runs from it and ask the core for each.
//
// Per job folder: configs.jsonl (each distinct config text once, by sha256), requests.jsonl, copies.jsonl (the runs of the
// copies, with their layout), runs.jsonl (each run at the run seam), done.json.
import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import { OpenRange } from '../../src/data-types';

export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
export const quiet = { log() { }, info() { }, warn() { }, error() { }, debug() { } } as any;

export type CorpusKind = 'configs' | 'requests' | 'copies' | 'runs';

/** Windows from their [entity, [[start, end], ...]] pairs in Map order */
export const windowsOf = (plain: unknown): Map<string, OpenRange[]> =>
    new Map((plain as [string, [number, number][]][]).map(([entity, ranges]) => [entity, ranges.map(([start, end]) => OpenRange.from(start, end))]));

/** Each line of a file, read in pieces (a configs file can be larger than a string may be) */
export function* linesOf(file: string): Generator<string> {
    const fd = fs.openSync(file, 'r');
    const chunk = Buffer.alloc(1 << 22);
    let rest = Buffer.alloc(0);
    try {
        for (;;) {
            const read = fs.readSync(fd, chunk, 0, chunk.length, null);
            if (read === 0) break;
            let data = Buffer.concat([rest, chunk.subarray(0, read)]);
            let at: number;
            while ((at = data.indexOf(10)) >= 0) {
                yield data.subarray(0, at).toString('utf8');
                data = data.subarray(at + 1);
            }
            rest = Buffer.from(data);
        }
        if (rest.length > 0) yield rest.toString('utf8');
    } finally {
        fs.closeSync(fd);
    }
}

export interface CorpusJob {
    job: string;
    configs: Map<string, string>;
    requests: Map<number, any>;
    copies: Map<number, any>;
    runs: any[];
    done: any;
}

/** A corpus job from its lines */
export function corpusJobOf(job: string, lines: Record<CorpusKind, Iterable<string>>, done: any = null): CorpusJob {
    const configs = new Map<string, string>();
    for (const line of lines.configs) { const record = JSON.parse(line); configs.set(record.sha256, record.text); }
    const requests = new Map<number, any>();
    for (const line of lines.requests) { const record = JSON.parse(line); requests.set(record.id, record); }
    const copies = new Map<number, any>();
    for (const line of lines.copies) { const record = JSON.parse(line); copies.set(record.id, record); }
    const runs = [...lines.runs].map(line => JSON.parse(line));
    return { job, configs, requests, copies, runs, done };
}

/** A corpus job from its folder */
export function readCorpusJob(folder: string): CorpusJob {
    const done = fs.existsSync(path.join(folder, 'done.json')) ? JSON.parse(fs.readFileSync(path.join(folder, 'done.json'), 'utf8')) : null;
    const of = (kind: CorpusKind) => linesOf(path.join(folder, `${kind}.jsonl`));
    return corpusJobOf(path.basename(folder), { configs: of('configs'), requests: of('requests'), copies: of('copies'), runs: of('runs') }, done);
}
