// scripts/blast/shard.py: the blast's jobs dealt out to the record check's CI shards by measured seconds, and the shards' job files
// joined again into the folder `record check` reads (the whole check sharded passes, and a changed record fails it with the table).
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createHash } from 'crypto';
import { spawnSync } from 'child_process';
import { afterAll, describe, expect, it } from 'vitest';
import { moduleSha256 as checksSha256 } from '../game/builds/record-job-checks';

const shard_py = path.resolve(__dirname, '../../scripts/blast/shard.py');
const record_py = path.resolve(__dirname, '../../scripts/blast/record.py');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'blast-shard-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const sha = (c: string) => c.repeat(64);
const py = (script: string, ...args: string[]) => spawnSync('python3', [script, ...args], { encoding: 'utf8' });
const shard = (...args: string[]) => py(shard_py, ...args);

let count = 0;
const fresh = (kind: string) => path.join(tmp, `${kind}${count++}`);

/** Job names and their seconds on a CI runner; group is `config` for all but the ones named in `others` */
const SECONDS: Record<string, number> = { HUGE: 900, BIG: 400, MID1: 120, MID2: 110, S1: 30, S2: 25, S3: 20, S4: 15, S5: 10, S6: 5 };
const key = (name: string) => `${name === 'S6' ? 'variants' : 'config'}-${name}`;

/** The hash of a job list, as the blast writes it */
const listSha256 = (format: string, list: object[]) => createHash('sha256').update(JSON.stringify({ format, list })).digest('hex');
const listFile = (names = Object.keys(SECONDS)) => {
    const file = fresh('jobs') + '.json';
    const jobs = names.map(name => ({ key: key(name), group: key(name).split('-')[0], name, config_sha256: sha('c') }));
    fs.writeFileSync(file, JSON.stringify({ format: 't1-blast-3', jobs_sha256: listSha256('t1-blast-3', jobs), jobs }));
    return file;
};
const durationsFile = (seconds: Record<string, number> = SECONDS) => {
    const file = fresh('durations') + '.json';
    fs.writeFileSync(file, JSON.stringify(Object.fromEntries(Object.entries(seconds).map(([name, s]) => [key(name), s]))));
    return file;
};

const select = (jobs: string, durations: string, index: number, count: number, write?: string) =>
    shard('select', jobs, durations, `${index}/${count}`, ...(write ? ['--write', write] : []));

describe('shard.py select: the split', () => {
    it('gives every job to one shard and no job to two, whatever the order of the job list', () => {
        const durations = durationsFile();
        const names = Object.keys(SECONDS);
        for (const jobs of [listFile(names), listFile([...names].reverse())]) {
            const dealt = [1, 2, 3].flatMap(i => select(jobs, durations, i, 3).stdout.trim().split(','));
            expect(dealt.sort()).toEqual([...names].sort());
        }
        const a = [1, 2, 3].map(i => select(listFile(names), durations, i, 3).stdout);
        const b = [1, 2, 3].map(i => select(listFile([...names].reverse()), durations, i, 3).stdout);
        expect(a).toEqual(b);
    });

    it('gives the longest jobs a shard each, so that the shards finish together', () => {
        const plan = shard('plan', listFile(), durationsFile(), '3');
        expect(plan.status, plan.stderr).toBe(0);
        const lines = plan.stdout.trim().split('\n');
        expect(lines[0]).toContain('HUGE');
        // the slowest shard is the longest job alone on its runner, and no other shard is slower
        expect(lines.at(-1)).toContain('slowest shard about 900.0 s');
        expect(lines.at(-1)).toContain('1635.0 job-s in all');
        const picked = select(listFile(), durationsFile(), 1, 3).stdout.trim().split(',');
        expect(picked).toContain('HUGE');
    });

    it('counts a job that is not in the durations as the median job, and still runs it', () => {
        const names = [...Object.keys(SECONDS), 'NEW'];
        const dealt = [1, 2, 3].flatMap(i => select(listFile(names), durationsFile(), i, 3).stdout.trim().split(','));
        expect(dealt.sort()).toEqual([...names].sort());
    });

    it('selects by name, as BLAST_ONLY takes it, and refuses a name two groups share', () => {
        const file = listFile();
        const twice = JSON.parse(fs.readFileSync(file, 'utf8'));
        twice.jobs.push({ key: 'pickup-S1', group: 'pickup', name: 'S1', config_sha256: sha('c') });
        fs.writeFileSync(file, JSON.stringify(twice));
        const done = select(file, durationsFile(), 1, 3);
        expect(done.status).toBe(1);
        expect(done.stderr).toContain('the name S1 is in two groups');
    });

    it('refuses a shard outside 1..count', () => {
        for (const bad of ['0/3', '4/3', 'x']) expect(shard('select', listFile(), durationsFile(), bad).status).toBe(1);
    });
});

describe('the committed split', () => {
    it('leaves one build of the record to the check after the merge, and no other', () => {
        // A build added here is no longer checked before a merge. That is a decision, not a repair of a slow check
        const left = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../ci/after-merge-builds.json'), 'utf8'));
        expect(left).toEqual(['variants-SUPERCAPACITOR_960_11_WITNESS']);
        expect(fs.existsSync(path.resolve(__dirname, `../../record/${left[0]}.json`))).toBe(true);
    });

    it('deals every job of the committed record to a shard, with the committed durations', () => {
        const record = path.resolve(__dirname, '../../record');
        const jobs = fs.readdirSync(record).filter(f => f.endsWith('.json')).map(f => JSON.parse(fs.readFileSync(path.join(record, f), 'utf8')));
        const file = fresh('jobs') + '.json';
        fs.writeFileSync(file, JSON.stringify({ jobs: jobs.map(j => ({ key: j.job, group: j.group, name: j.name })) }));
        const durations = path.resolve(__dirname, '../../ci/record-durations.json');
        const dealt = [1, 2, 3, 4, 5, 6, 7, 8].flatMap(i => {
            const done = select(file, durations, i, 8);
            expect(done.status, done.stderr).toBe(0);
            return done.stdout.trim().split(',');
        });
        expect(dealt.sort()).toEqual(jobs.map(j => j.name).sort());
        // the two shards of a pull request into master hold every job but the one, and the job of a push that one
        const part = (builds: string, count: number) => Array.from({ length: count }, (_, i) => {
            const done = shard('select', file, durations, `${i + 1}/${count}`, '--builds', builds);
            expect(done.status, done.stderr).toBe(0);
            return done.stdout.trim().split(',');
        }).flat();
        expect(part('after-merge', 1)).toEqual(['SUPERCAPACITOR_960_11_WITNESS']);
        expect(part('pull-request', 2).sort()).toEqual(jobs.map(j => j.name).filter(name => name !== 'SUPERCAPACITOR_960_11_WITNESS').sort());
        expect(part('all', 2).sort()).toEqual(jobs.map(j => j.name).sort());
    });
});

/** A job file as the blast writes it, with the record's fields; `rate` is what a test changes */
const alternative = (rate = 640) => ({
    id: 'even-hands', verdict: 'stable', holds: true, rate, supply: null, window_cycle_ticks: 972, wake_ups: 889.07, clock_sha256: sha('a'), text_sha256: sha('2'),
    descriptions_cut: 0, windows_sha256: sha('7'), windows: { 'inserter:1': [{ start: 0, end: 10 }] }, results_sha256: sha('3'), results: {},
});
const jobFile = (name: string, rate?: number) => ({
    group: key(name).split('-')[0], name, selected_index: 0, results_sha256: sha('4'), job_results: { results_sha256: sha('5'), results: {} },
    selected: alternative(rate), alternatives: [alternative(rate)], seconds: SECONDS[name],
    properties: { module_sha256: spawnSync('sha256sum', [path.resolve(__dirname, '../game/builds/record-properties.ts')], { encoding: 'utf8' }).stdout.split(' ')[0], seconds: 0.1, problems: [], checked: { 'entity-routes-total': 1 } },
    checks: { module_sha256: checksSha256(), seconds: 0.1, ran: [], failures: [] },
});

/** What `blast.sh run --shard i/count` leaves in a folder: the shard's job files, its job list and its record of the split */
const runShards = (count: number, rate: (name: string) => number | undefined = () => undefined) => {
    const jobs = listFile();
    const durations = durationsFile();
    return Array.from({ length: count }, (_, i) => {
        const dir = fresh('shard');
        fs.mkdirSync(dir);
        const names = select(jobs, durations, i + 1, count, path.join(dir, '_shard.json')).stdout.trim().split(',');
        for (const name of names) fs.writeFileSync(path.join(dir, `${key(name)}.json`), JSON.stringify(jobFile(name, rate(name))));
        fs.writeFileSync(path.join(dir, '_jobs.json'), JSON.stringify({
            format: 't1-blast-3', only: names, count: names.length, jobs: names.map(name => ({ key: key(name), group: key(name).split('-')[0], name, config_sha256: sha('c') })),
        }));
        return dir;
    });
};
const merge = (out: string, dirs: string[]) => shard('merge', out, ...dirs);

describe('shard.py merge and the record check on the joined shards', () => {
    it('joins the shards into one folder of every job file and one job list', () => {
        const out = fresh('whole');
        const done = merge(out, runShards(3));
        expect(done.status, done.stderr).toBe(0);
        expect(done.stdout).toContain('joined 3 shards, 10 jobs');
        expect(done.stdout).toMatch(/shard 1\/3: {2}1 jobs, {3}900\.0 job-s; longest config-HUGE/);
        expect(fs.readdirSync(out).filter(f => !f.startsWith('_')).sort()).toEqual(Object.keys(SECONDS).map(n => `${key(n)}.json`).sort());
        const list = JSON.parse(fs.readFileSync(path.join(out, '_jobs.json'), 'utf8'));
        expect(list.jobs.map((j: { key: string }) => j.key)).toEqual(Object.keys(SECONDS).map(key).sort());
        expect(list.count).toBe(10);
    });

    it('passes the record check with zero differences on the record written from the same jobs, and fails a changed record with the table', () => {
        const whole = fresh('whole');
        expect(merge(whole, runShards(3)).status).toBe(0);
        const record = fresh('record');
        expect(py(record_py, 'write', '--dir', record, whole).status).toBe(0);
        const same = py(record_py, 'check', '--dir', record, whole);
        expect(same.status, same.stdout).toBe(0);
        expect(same.stdout).toContain('10 jobs, 10 alternatives: no difference');
        expect(same.stdout).toContain('properties checked on 10 jobs');
        // the same jobs sharded the other way make the same record
        const other = fresh('whole');
        expect(merge(other, runShards(4)).status).toBe(0);
        expect(py(record_py, 'check', '--dir', record, other).status).toBe(0);
        // a record that is not what the shards made
        const file = path.join(record, 'config-MID1.json');
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"rate": 640', '"rate": 641'));
        const changed = py(record_py, 'check', '--dir', record, whole);
        expect(changed.status).toBe(1);
        const row = changed.stdout.split('\n').find(line => line.startsWith('config-MID1'))!;
        expect(row.split(/\s{2,}/)).toEqual(['config-MID1', 'alternatives[even-hands].rate', '641', '640']);
    });

    it('refuses a shard that is missing, one twice and a shard without the job file of one of its jobs', () => {
        const dirs = runShards(3);
        const missing = merge(fresh('whole'), dirs.slice(0, 2));
        expect(missing.status).toBe(1);
        expect(missing.stderr).toContain('shard 3 of 3 is missing');
        const twice = merge(fresh('whole'), [...dirs, dirs[0]]);
        expect(twice.status).toBe(1);
        expect(twice.stderr).toContain('shard 1 is in');
        const lost = fs.readdirSync(dirs[1]).find(f => !f.startsWith('_'))!;
        fs.rmSync(path.join(dirs[1], lost));
        const gone = merge(fresh('whole'), dirs);
        expect(gone.status).toBe(1);
        expect(gone.stderr).toContain(`has no result for ${lost.replace(/\.json$/, '')}`);
    });

    it('refuses shards of different splits, of different job lists, and a job file that is not its shard\'s', () => {
        const three = runShards(3);
        const four = runShards(4);
        expect(merge(fresh('whole'), [three[0], three[1], four[2]]).stderr).toContain('different sizes');
        const other = runShards(3);
        const record = JSON.parse(fs.readFileSync(path.join(other[0], '_shard.json'), 'utf8'));
        record.all = record.all.slice(1);
        fs.writeFileSync(path.join(other[0], '_shard.json'), JSON.stringify(record));
        expect(merge(fresh('whole'), other).stderr).toContain('different job lists');
        const stray = runShards(3);
        fs.writeFileSync(path.join(stray[0], 'config-ELSE.json'), '{}');
        expect(merge(fresh('whole'), stray).stderr).toContain('which is not its job');
    });
});

describe('the builds that are checked after the merge', () => {
    /** A file that names these jobs as ci/after-merge-builds.json does */
    const leaves = (...names: string[]) => {
        const file = fresh('after-merge') + '.json';
        fs.writeFileSync(file, JSON.stringify(names.map(key)));
        return ['--after-merge-file', file];
    };
    /** The folders of a run in `count` shards of these builds */
    const runBuilds = (builds: string, file: string[], count: number, list = listFile()) => Array.from({ length: count }, (_, i) => {
        const dir = fresh('shard');
        fs.mkdirSync(dir);
        const done = shard('select', list, durationsFile(), `${i + 1}/${count}`, '--builds', builds, ...file, '--write', path.join(dir, '_shard.json'), '--list', path.join(dir, '_jobs.json'));
        expect(done.status, done.stderr).toBe(0);
        for (const name of done.stdout.trim().split(',')) fs.writeFileSync(path.join(dir, `${key(name)}.json`), JSON.stringify(jobFile(name)));
        return dir;
    });
    const mergeBuilds = (out: string, dirs: string[], builds: string, file: string[]) => shard('merge', '--builds', builds, ...file, out, ...dirs);
    const written = () => {
        const whole = fresh('whole');
        const record = fresh('record');
        expect(merge(whole, runShards(2)).status).toBe(0);
        expect(py(record_py, 'write', '--dir', record, whole).status).toBe(0);
        return record;
    };
    const change = (record: string, name: string) => {
        const file = path.join(record, `${key(name)}.json`);
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"rate": 640', '"rate": 641'));
    };

    it('joins and checks a run without the build, and names it', () => {
        const file = leaves('HUGE');
        const whole = fresh('whole');
        const joined = mergeBuilds(whole, runBuilds('pull-request', file, 2), 'pull-request', file);
        expect(joined.status, joined.stderr).toBe(0);
        expect(joined.stdout).toContain('joined 2 shards, 9 jobs');
        expect(joined.stdout).toContain('checked on master after the merge: config-HUGE');
        const record = written();
        const summary = fresh('summary');
        const check = (...args: string[]) => py(record_py, 'check', '--dir', record, ...args, whole);
        const done = check('--builds', 'pull-request', ...file, '--summary', summary);
        expect(done.status, done.stdout + done.stderr).toBe(0);
        expect(fs.readFileSync(summary, 'utf8')).toContain('checked on master after the merge: config-HUGE');
        // a check that was not told to leave it out, or another build, does not accept that it is missing
        expect(check().stdout).toMatch(/config-HUGE +\(job\) +in the record +\(absent\) in the run/);
        expect(check().status).toBe(1);
        const other = check('--builds', 'pull-request', ...leaves('BIG'));
        expect(other.status).toBe(1);
        expect(other.stderr).toContain('the run left out config-HUGE, and --builds pull-request leaves out config-BIG');
        // the other builds are compared as before
        change(record, 'BIG');
        expect(check('--builds', 'pull-request', ...file).status).toBe(1);
        // and the record of the build is not deleted by a run that does not hold it
        const write = py(record_py, 'write', '--dir', record, whole);
        expect(write.status).toBe(1);
        expect(write.stderr).toContain('left out 1 jobs');
        expect(fs.existsSync(path.join(record, 'config-HUGE.json'))).toBe(true);
    });

    /** A pull-request run in two shards and the run of the build it left out */
    const twoRuns = (name = 'HUGE') => [...runBuilds('pull-request', leaves(name), 2), ...runBuilds('after-merge', leaves(name), 1)];
    const changeJson = (file: string, edit: (json: any) => void) => {
        const json = JSON.parse(fs.readFileSync(file, 'utf8'));
        edit(json);
        fs.writeFileSync(file, JSON.stringify(json));
    };

    it('joins a pull-request run and the build it left out into the folder of a whole run, which the record is written from and checked against', () => {
        const dirs = twoRuns();
        const joined = fresh('whole');
        const done = merge(joined, dirs);
        expect(done.status, done.stderr).toBe(0);
        expect(done.stdout).toContain('joined 3 shards of 2 runs, 10 jobs');
        expect(done.stdout).toContain(`no .engine-state in ${dirs.join(', ')}`);
        // what one run of every job leaves, the job list included
        const whole = fresh('whole');
        expect(merge(whole, runBuilds('all', leaves('HUGE'), 2)).status).toBe(0);
        expect(fs.readdirSync(joined).sort()).toEqual(fs.readdirSync(whole).sort());
        for (const file of fs.readdirSync(whole)) expect(fs.readFileSync(path.join(joined, file), 'utf8'), file).toBe(fs.readFileSync(path.join(whole, file), 'utf8'));
        const record = fresh('record');
        const write = py(record_py, 'write', '--dir', record, joined);
        expect(write.status, write.stderr).toBe(0);
        const check = py(record_py, 'check', '--dir', record, joined);
        expect(check.status, check.stdout + check.stderr).toBe(0);
        expect(check.stdout).toContain('10 jobs, 10 alternatives: no difference');
    });

    it('refuses two runs that miss a build, hold one twice or hold one that is not of the list, and makes no folder', () => {
        const refused = (dirs: string[], says: string) => {
            const out = fresh('whole');
            const done = merge(out, dirs);
            expect(done.status).toBe(1);
            expect(done.stderr).toContain(says);
            expect(fs.existsSync(out)).toBe(false);
        };
        const [one, two, rest] = twoRuns();
        refused([one, two], 'left out config-HUGE, and --builds all leaves out no job');
        refused([one, rest], 'shard 2 of 2 is missing');
        refused([one, two, rest, rest], 'shard 1 is in');
        // the second run is not what the first left out: another build, one more, and every build
        refused([one, two, ...runBuilds('after-merge', leaves('BIG'), 1)], 'missed: config-HUGE; twice: config-BIG;');
        refused([one, two, ...runBuilds('after-merge', leaves('HUGE', 'BIG'), 1)], 'missed: none; twice: config-BIG;');
        refused([rest, ...runBuilds('all', leaves('HUGE'), 2)], 'missed: none; twice: config-HUGE;');
        const [stray] = runBuilds('after-merge', leaves('HUGE'), 1);
        changeJson(path.join(stray, '_shard.json'), json => { json.jobs.push('config-ELSE'); });
        refused([one, two, stray], 'twice: none; not of the list: config-ELSE)');
        // a job list that names the build twice, the second time with another input
        const [doubled] = runBuilds('after-merge', leaves('HUGE'), 1);
        changeJson(path.join(doubled, '_jobs.json'), json => { json.jobs.push({ ...json.jobs[0], config_sha256: sha('d') }); });
        refused([one, two, doubled], "its job list (2 jobs) is not the shard's 1 jobs");
        // a job list that says another build was left out than the shard record does
        const [says] = runBuilds('after-merge', leaves('HUGE'), 1);
        changeJson(path.join(says, '_jobs.json'), json => { json.left_out = ['config-HUGE']; });
        refused([one, two, says], 'its job list says that the run left out config-HUGE, and its shard record config-BIG');
        // the result of another build under the name of this one
        const [other] = runBuilds('after-merge', leaves('HUGE'), 1);
        fs.writeFileSync(path.join(other, 'config-HUGE.json'), JSON.stringify(jobFile('BIG')));
        refused([one, two, other], 'config-HUGE.json holds the result of config-BIG, not of config-HUGE');
        // the job file of the build is not there, or another is
        fs.renameSync(path.join(rest, 'config-HUGE.json'), path.join(rest, 'config-ELSE.json'));
        refused([one, two, rest], 'has no result for config-HUGE and holds config-ELSE, which is not its job');
    });

    it('refuses two runs of different engine states', () => {
        const refused = (edit: (rest: string, dirs: string[]) => void, says: string) => {
            const dirs = twoRuns();
            edit(dirs[2], dirs);
            const done = merge(fresh('whole'), dirs);
            expect(done.status).toBe(1);
            expect(done.stderr).toContain(says);
        };
        refused(rest => changeJson(path.join(rest, '_shard.json'), json => { json.jobs_sha256 = sha('b'); }), 'different job lists');
        for (const part of ['properties', 'checks']) {
            refused(rest => changeJson(path.join(rest, 'config-HUGE.json'), json => { json[part].module_sha256 = sha('b'); }), `different engine states: the module version of \`${part}\` is`);
        }
        // the modes of the generation, which only the job file shows when CI made the other part
        const staged = { stages: 'full', coverage: 'exhaustive', policy: 'fio-1', manifest: [], ledger: {} };
        const edited = (edit: (json: any) => void) => (rest: string) => changeJson(path.join(rest, 'config-HUGE.json'), edit);
        refused(edited(json => { json.staged = staged; }), 'the staged generation is off and stages=full coverage=exhaustive policy=fio-1');
        refused(edited(json => { json.explored = { alternatives: [] }; }), 'the explore mode is off and on');
        for (const field of ['stages', 'coverage', 'policy']) {
            refused((_, dirs) => dirs.forEach((dir, i) => fs.readdirSync(dir).filter(file => file.startsWith('config-') || file.startsWith('variants-'))
                .forEach(file => changeJson(path.join(dir, file), json => { json.staged = i === 2 ? { ...staged, [field]: 'other' } : staged; }))), `${field}=other`);
        }
        const stamp = (dir: string, state: string) => fs.writeFileSync(path.join(dir, '.engine-state'), `${state}\n`);
        refused((rest, dirs) => { dirs.forEach(dir => stamp(dir, sha('a'))); stamp(rest, sha('b')); }, 'different engine states: .engine-state is aaaaaaaaaaaa and bbbbbbbbbbbb');
        const dirs = twoRuns();
        dirs.forEach(dir => stamp(dir, sha('a')));
        const same = merge(fresh('whole'), dirs);
        expect(same.status, same.stderr).toBe(0);
        expect(same.stdout).not.toContain('.engine-state');
        // a job that failed shows no mode
        const failed = twoRuns();
        fs.writeFileSync(path.join(failed[2], 'config-HUGE.json'), JSON.stringify({ group: 'config', name: 'HUGE', error: 'no clock' }));
        failed.slice(0, 2).forEach(dir => fs.readdirSync(dir).filter(file => !file.startsWith('_')).forEach(file => changeJson(path.join(dir, file), json => { json.staged = staged; })));
        const joined = merge(fresh('whole'), failed);
        expect(joined.status, joined.stderr).toBe(0);
    });

    it('refuses two runs when a job list has the right builds and another input or format than the list they were dealt from', () => {
        const refused = (says: string, edit: (list: any) => void) => {
            const dirs = twoRuns();
            changeJson(path.join(dirs[2], '_jobs.json'), list => {
                edit(list);
                list.jobs_sha256 = listSha256(list.format, list.jobs);
            });
            const out = fresh('whole');
            const done = merge(out, dirs);
            expect(done.status).toBe(1);
            expect(done.stderr).toContain(says);
            expect(fs.existsSync(out)).toBe(false);
        };
        refused('do not make the list they were dealt from', list => { list.jobs[0].config_sha256 = sha('d'); });
        refused('different formats: t1-blast-3 in', list => { list.format = 't1-blast-2'; });
    });

    it('joins two runs of a list that is not in the order of its keys', () => {
        const list = listFile(Object.keys(SECONDS).reverse());
        const file = leaves('HUGE');
        const dirs = [...runBuilds('pull-request', file, 2, list), ...runBuilds('after-merge', file, 1, list)];
        const done = merge(fresh('whole'), dirs);
        expect(done.status, done.stderr).toBe(0);
    });

    it('refuses a target that exists, and leaves it as it was', () => {
        const out = fresh('whole');
        fs.mkdirSync(out);
        const done = merge(out, twoRuns());
        expect(done.status).toBe(1);
        expect(done.stderr).toContain(`${out} exists`);
        expect(fs.readdirSync(out)).toEqual([]);
    });

    it('refuses to join a job that is missing and not named, a shard that left out more, and a run that was to leave out nothing', () => {
        const file = leaves('HUGE');
        const dirs = runBuilds('pull-request', file, 2);
        expect(mergeBuilds(fresh('whole'), dirs, 'all', file).stderr).toContain('--builds all leaves out no job');
        expect(mergeBuilds(fresh('whole'), dirs, 'pull-request', leaves('HUGE', 'BIG')).stderr).toContain('leaves out config-BIG, config-HUGE');
        expect(mergeBuilds(fresh('whole'), runBuilds('all', file, 2), 'pull-request', file).stderr).toContain('left out no job');
        // a shard whose list lacks a job that no file names
        const holds = dirs.find(dir => fs.existsSync(path.join(dir, 'config-S1.json')))!;
        fs.rmSync(path.join(holds, 'config-S1.json'));
        expect(mergeBuilds(fresh('whole'), dirs, 'pull-request', file).stderr).toContain('has no result for config-S1');
        for (const name of ['_shard.json', '_jobs.json']) {
            const list = JSON.parse(fs.readFileSync(path.join(holds, name), 'utf8'));
            list.jobs = list.jobs.filter((job: string | { key: string }) => (typeof job === 'string' ? job : job.key) !== 'config-S1');
            fs.writeFileSync(path.join(holds, name), JSON.stringify(list));
        }
        const lost = mergeBuilds(fresh('whole'), dirs, 'pull-request', file);
        expect(lost.status).toBe(1);
        expect(lost.stderr).toContain('the shards hold 8 jobs');
    });

    it('checks the build alone after the merge, and fails on a changed field, a problem of a property and a failed job check', () => {
        const file = leaves('HUGE');
        const [dir] = runBuilds('after-merge', file, 1);
        expect(fs.readdirSync(dir).filter(name => !name.startsWith('_'))).toEqual(['config-HUGE.json']);
        const record = written();
        const check = () => py(record_py, 'check', '--dir', record, '--builds', 'after-merge', ...file, dir);
        // a record of another build is not its business
        change(record, 'BIG');
        const same = check();
        expect(same.status, same.stdout + same.stderr).toBe(0);
        expect(same.stdout).toContain('1 jobs, 1 alternatives: no difference');
        expect(same.stdout).toContain('properties checked on 1 jobs');
        expect(same.stdout).toContain('checks on 1 jobs');
        for (const part of ['properties', 'checks'] as const) {
            const job = jobFile('HUGE');
            const broken = part === 'properties'
                ? { ...job, properties: { ...job.properties, problems: [{ property: 'fuel-never-dry', alternative: 'even-hands', message: 'ran dry' }] } }
                : { ...job, checks: { ...job.checks, failures: [{ check: 'says it', message: 'does not' }] } };
            fs.writeFileSync(path.join(dir, 'config-HUGE.json'), JSON.stringify(broken));
            expect(check().status, part).toBe(1);
            fs.writeFileSync(path.join(dir, 'config-HUGE.json'), JSON.stringify(job));
        }
        change(record, 'HUGE');
        const changed = check();
        expect(changed.status).toBe(1);
        expect(changed.stdout.split('\n').find(line => line.startsWith('config-HUGE'))!.split(/\s{2,}/)).toEqual(['config-HUGE', 'alternatives[even-hands].rate', '641', '640']);
        // a run without the build does not pass for one with it
        fs.rmSync(path.join(record, 'config-HUGE.json'));
        expect(check().stderr).toContain('config-HUGE, which is no job');
    });

    it('refuses a name that is no job, a list that is not one, unknown builds and a shard with no job', () => {
        const selects = (builds: string, file: string[], part = '1/2') => shard('select', listFile(), durationsFile(), part, '--builds', builds, ...file);
        expect(selects('pull-request', leaves('GONE')).stderr).toContain('names config-GONE, which is no job');
        for (const bad of [leaves(), leaves('BIG', 'BIG')]) expect(selects('pull-request', bad).stderr).toContain('is not a list of different job keys');
        expect(selects('', leaves('HUGE')).stderr).toContain("--builds takes all, pull-request, after-merge, not ''");
        const empty = selects('after-merge', leaves('HUGE'), '2/2');
        expect(empty.status).toBe(1);
        expect(empty.stderr).toContain('has no job');
    });
});
