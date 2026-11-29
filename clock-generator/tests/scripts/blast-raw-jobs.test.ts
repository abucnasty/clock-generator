import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { afterAll, describe, expect, it } from 'vitest';

const scripts = path.resolve(__dirname, '../../scripts/blast');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'blast-raw-jobs-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
let count = 0;
const folder = () => fs.mkdtempSync(path.join(tmp, `side-${count++}-`));
const write = (dir: string, name: string, value: unknown) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
const harness = `
import builtins, glob, importlib.util, json, os, sys
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('raw_jobs', sys.argv[1])
module = importlib.util.module_from_spec(spec)
if sys.argv[2] == 'import':
    def unexpected(*args, **kwargs):
        raise AssertionError('import performed a file read or glob')
    builtins.open = unexpected
    glob.glob = unexpected
spec.loader.exec_module(module)
if sys.argv[2] == 'import':
    print('imported')
else:
    if len(sys.argv) > 4:
        module.glob.glob = lambda pattern: json.loads(sys.argv[4])
    print(json.dumps(list(module.load(sys.argv[3]).items())))
`;
const python = (...args: string[]) => spawnSync('python3', ['-I', ...args], { cwd: tmp, encoding: 'utf8', timeout: 10000 });
const load = (dir: string, order?: string[]) => python('-c', harness, path.join(scripts, 'raw_jobs.py'), 'load', dir, ...(order ? [JSON.stringify(order)] : []));
const rows = (dir: string, order?: string[]) => {
    const done = load(dir, order);
    expect(done.status, done.stderr).toBe(0);
    return JSON.parse(done.stdout);
};

describe('raw blast jobs', () => {
    it('imports without reading jobs, parsing argv or writing files', () => {
        const copy = folder();
        fs.copyFileSync(path.join(scripts, 'raw_jobs.py'), path.join(copy, 'raw_jobs.py'));
        const before = fs.readdirSync(copy, { recursive: true, encoding: 'utf8' });
        const done = python('-c', harness, path.join(copy, 'raw_jobs.py'), 'import', '--invalid-cli-argument');
        expect(done.status, done.stderr).toBe(0);
        expect(done.stdout).toBe('imported\n');
        expect(fs.readdirSync(copy, { recursive: true, encoding: 'utf8' })).toEqual(before);
    });

    it('keeps all fields, raw keys, error/refusal jobs and nonrecursive underscore exclusion', () => {
        const dir = folder();
        const error = { group: 'g-roup', name: 'n:ame', error: 'failed', extra: { raw: [1, false, null] } };
        const refusal = { group: 0, name: false, refused: true, errors: ['expected'] };
        write(dir, 'error.json', error); write(dir, 'refusal.json', refusal);
        fs.writeFileSync(path.join(dir, '_ignored.json'), '{');
        fs.mkdirSync(path.join(dir, 'nested')); write(path.join(dir, 'nested'), 'invalid.json', {});
        expect(rows(dir)).toEqual(expect.arrayContaining([['g-roup:n:ame', error], ['0:False', refusal]]));
        expect(rows(dir)).toHaveLength(2);
    });

    it('uses manifest existence without parsing it and also accepts jobs/ directly', () => {
        const cache = folder(), jobs = path.join(cache, 'jobs'); fs.mkdirSync(jobs);
        fs.writeFileSync(path.join(cache, 'MANIFEST.json'), '{');
        write(cache, 'invalid.json', {});
        const job = { group: 'config', name: 'A', seconds: 1 }; write(jobs, 'job.json', job);
        expect(rows(cache)).toEqual([['config:A', job]]);
        expect(rows(jobs)).toEqual(rows(cache));
    });

    it('returns empty mappings for empty/missing folders and a manifest without jobs/', () => {
        const empty = folder(), cache = folder(); write(cache, 'MANIFEST.json', {});
        expect(rows(empty)).toEqual([]);
        expect(rows(path.join(empty, 'absent'))).toEqual([]);
        expect(rows(cache)).toEqual([]);
    });

    it('follows glob order: last duplicate wins while its first insertion position stays', () => {
        const dir = folder();
        const first = { group: 'g', name: 'duplicate', value: 'first' };
        const last = { group: 'g', name: 'duplicate', value: 'last' };
        const other = { group: 'g', name: 'other' };
        write(dir, 'z.json', first); write(dir, 'a.json', last); write(dir, 'm.json', other);
        expect(rows(dir, ['z.json', 'm.json', 'a.json'].map(f => path.join(dir, f)))).toEqual([['g:duplicate', last], ['g:other', other]]);
        expect(rows(dir, ['a.json', 'm.json', 'z.json'].map(f => path.join(dir, f)))).toEqual([['g:duplicate', first], ['g:other', other]]);
    });

    it.each([
        ['{', 'json.decoder.JSONDecodeError: Expecting property name enclosed in double quotes: line 1 column 2 (char 1)'],
        ['{"name":"A"}', "KeyError: 'group'"],
        ['{"group":"g"}', "KeyError: 'name'"],
    ])('propagates malformed/missing-key errors for %s', (content, diagnostic) => {
        const dir = folder(); fs.writeFileSync(path.join(dir, 'bad.json'), content);
        const done = load(dir);
        expect(done.status).toBe(1);
        expect(done.stderr.trim().split('\n').at(-1)).toBe(diagnostic);
    });

    it('propagates read errors', () => {
        const dir = folder(); fs.mkdirSync(path.join(dir, 'unreadable.json'));
        const done = load(dir);
        expect(done.status).toBe(1); expect(done.stderr).toContain('IsADirectoryError:');
    });
});

describe.each(['compare', 'slowed'])('%s.py consumer', cli => {
    const script = path.join(scripts, `${cli}.py`);
    it('runs from an unrelated cwd and leaves a fresh writable script copy unchanged', () => {
        const copy = folder(), before = folder(), after = folder();
        for (const file of [`${cli}.py`, 'raw_jobs.py']) fs.copyFileSync(path.join(scripts, file), path.join(copy, file));
        for (const dir of [before, after]) write(dir, 'job.json', { group: 'config', name: 'A', error: 'same error', seconds: 1 });
        const snapshot = () => fs.readdirSync(copy, { recursive: true, encoding: 'utf8' }).sort().map(file => [file, fs.readFileSync(path.join(copy, file), 'base64')]);
        const initial = snapshot();
        const done = python(path.join(copy, `${cli}.py`), before, after);
        expect(done.status, done.stderr).toBe(0);
        expect(done.stderr).toBe('');
        expect(done.stdout).toContain(cli === 'compare' ? "errors/missing: [('config:A', 'error', True)]" : 'sum over 1 shared jobs: old 1.000 s, new 1.000 s, added +0.000 s, ratio 1.00x');
        expect(snapshot()).toEqual(initial);
    });

    it('fails with the named empty side and writes no requested comparison report', () => {
        const before = folder(), after = folder(), report = path.join(tmp, `report-${count++}.json`);
        const done = python(script, before, after, ...(cli === 'compare' ? ['--json', report] : []));
        expect(done.status).toBe(1); expect(done.stdout).toBe('');
        expect(done.stderr).toBe(`${cli}.py: no jobs in the before (${before}) or the after (${after}): not a folder of job files or a cache entry\n`);
        expect(fs.existsSync(report)).toBe(false);
    });
});
