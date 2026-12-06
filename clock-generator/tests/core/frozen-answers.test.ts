// The frozen answers (tests/core/frozen/, README.md): the core asked again for each frozen request, its answer compared with the
// frozen one by value (the run codec's values: run-corpus.ts `decodeCorpus`, `sameCodecValue`). It says whether a change moved an
// answer; it does not say whether an answer is right (the replays of the game recordings do).
//
//   CLOCK_FROZEN_LINES=<a new folder>  also writes frozen.txt and now.txt there, a line a run (job TAB seq TAB answer text), for
//                                      `python3 -I clock-generator-core/scripts/answers_equal.py --lines frozen.txt now.txt`
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { expect, test } from 'vitest';
import { loadCore, openCoreJob } from '../../src/core-node';
import { decodeCorpus } from '../../src/crafting/plan/run-corpus';
import { coreAddonFile, coreMissing } from './core-backend';

const FROZEN = path.join(__dirname, 'frozen');
const RADIUS = path.resolve(__dirname, '../../../clock-generator-core/data/pickup-radius.json');

const unpacked = (file: string): string => zlib.zstdDecompressSync(fs.readFileSync(path.join(FROZEN, file))).toString('utf8');
const linesOf = (text: string): string[] => text.split('\n').filter(line => line.length > 0);

/** The first difference of two decoded values by its path, or undefined where they are the same value (`sameCodecValue`'s rule) */
export function firstDifference(a: unknown, b: unknown, at = '$'): string | undefined {
    if (Object.is(a, b) || (typeof a === 'function' && typeof b === 'function')) return undefined;
    const shown = (x: unknown) => (typeof x === 'number' || x === undefined ? String(x) : JSON.stringify(x)?.slice(0, 80));
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return `${at}: ${shown(a)} against ${shown(b)}`;
    if (Array.isArray(a) || Array.isArray(b)) {
        if (!Array.isArray(a) || !Array.isArray(b)) return `${at}: an array against no array`;
        for (let index = 0; index < Math.min(a.length, b.length); index++) {
            const found = firstDifference(a[index], b[index], `${at}[${index}]`);
            if (found !== undefined) return found;
        }
        return a.length === b.length ? undefined : `${at}: length ${a.length} against ${b.length}`;
    }
    if (a instanceof Map || b instanceof Map || a instanceof Set || b instanceof Set) {
        if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return `${at}: ${a.constructor.name} against ${b.constructor.name}`;
        return firstDifference([...(a as Map<unknown, unknown>).entries()], [...(b as Map<unknown, unknown>).entries()], `${at}<${a.constructor.name}>`);
    }
    const x = a as Record<string, unknown>, y = b as Record<string, unknown>;
    for (const key of Object.keys(x)) if (!Object.prototype.hasOwnProperty.call(y, key)) return `${at}.${key}: only in the frozen answer`;
    for (const key of Object.keys(y)) if (!Object.prototype.hasOwnProperty.call(x, key)) return `${at}.${key}: only in the answer now`;
    for (const key of Object.keys(x)) {
        const found = firstDifference(x[key], y[key], `${at}.${key}`);
        if (found !== undefined) return found;
    }
    return undefined;
}

test.skipIf(coreMissing() !== undefined)('the core gives every frozen answer again, the same by value', () => {
    const configs = new Map<string, string>();
    const requests: { job: string; seq: number; config: string; options: string }[] = [];
    for (const line of linesOf(unpacked('requests.jsonl.zst'))) {
        const record = JSON.parse(line);
        if (record.sha256 !== undefined) configs.set(record.sha256, record.text);
        else requests.push(record);
    }
    const frozen = linesOf(unpacked('answers.txt.zst'));
    const requestKeys = requests.map(row => `${row.job}\t${row.seq}`);
    const frozenKeys = frozen.map(line => line.split('\t', 2).join('\t'));
    expect(requestKeys).toHaveLength(597);
    expect(frozenKeys).toHaveLength(597);
    expect(new Set(requestKeys).size).toBe(597);
    expect(new Set(frozenKeys)).toEqual(new Set(requestKeys));
    const core = openCoreJob(loadCore(coreAddonFile()), RADIUS);
    const lines_dir = process.env.CLOCK_FROZEN_LINES;
    if (lines_dir !== undefined) fs.mkdirSync(lines_dir);
    const now_lines: string[] = [];
    const differ: string[] = [];
    try {
        requests.forEach((request, index) => {
            const [job, seq, frozen_text] = frozen[index].split('\t');
            expect(`${job}\t${seq}`).toBe(`${request.job}\t${request.seq}`);
            const text = core.call.run(JSON.stringify({ config: configs.get(request.config)!, options: request.options }));
            now_lines.push(`${job}\t${seq}\t${text}`);
            const found = firstDifference(decodeCorpus(frozen_text), decodeCorpus(text));
            if (found !== undefined) differ.push(`${job} seq ${seq}: ${found}`);
        });
    } finally {
        core.close();
    }
    if (lines_dir !== undefined) {
        fs.writeFileSync(path.join(lines_dir, 'frozen.txt'), frozen.join('\n') + '\n');
        fs.writeFileSync(path.join(lines_dir, 'now.txt'), now_lines.join('\n') + '\n');
    }
    expect(differ.slice(0, 5)).toEqual([]);
    expect(requests.length).toBeGreaterThan(0);
});
