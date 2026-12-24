// scripts/blast/compare.py with --map: the before side's jobs renamed through a map before the join, and the renamed jobs'
// config hashes compared.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { afterAll, describe, expect, it } from 'vitest';
import { digestAlternative, digestJob, shaOf } from '../../scripts/blast/blast.digest';

const compare = path.resolve(__dirname, '../../scripts/blast/compare.py');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'blast-compare-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const sha = (c: string) => c.repeat(64);
/** A job file with one alternative, the fields compare.py reads */
const jobFile = (name: string, clock = sha('a'), text = sha('2')) => {
    const results = { label: sha('1') };
    const alt = { id: 'even-hands', verdict: 'stable', holds: true, rate: 640, supply: null, window_cycle_ticks: 972, wake_ups: 10, clock_sha256: clock, text_sha256: text, descriptions_cut: 0, results_sha256: sha('3'), results };
    return {
        group: 'config', name, selected_index: 0, results_sha256: sha('4'), job_results: { results_sha256: sha('5'), results },
        selected: alt, alternatives: [alt], seconds: 1,
    };
};

let count = 0;
/** A folder of job files named by name, with a _jobs.json listing config hashes (hashes[name]; a name without one has none) */
const side = (hashes: Record<string, string | null>, with_list = true, text = sha('2')) => {
    const dir = path.join(tmp, `side${count++}`);
    fs.mkdirSync(dir);
    for (const name of Object.keys(hashes)) fs.writeFileSync(path.join(dir, `config-${name}.json`), JSON.stringify(jobFile(name, sha('a'), text)));
    if (with_list) {
        const jobs = Object.entries(hashes).map(([name, h]) => ({ key: `config-${name}`, group: 'config', name, ...(h ? { config_sha256: h } : {}) }));
        fs.writeFileSync(path.join(dir, '_jobs.json'), JSON.stringify({ format: 't1-blast-3', groups: ['config'], count: jobs.length, jobs }));
    }
    return dir;
};
const mapFile = (text: string) => {
    const f = path.join(tmp, `map${count++}.txt`);
    fs.writeFileSync(f, text);
    return f;
};
const run = (...args: string[]) => spawnSync('python3', ['-I', compare, ...args], { encoding: 'utf8' });

it('reports the earliest completed holding clock on each side of a logged blast', () => {
    const logged = (clocks: { id: string; holds: boolean; seconds: number }[]) => {
        const dir = side({ CHAIN: sha('c') });
        const logs = path.join(dir, 'maker-log');
        fs.mkdirSync(logs);
        fs.writeFileSync(path.join(logs, 'config-CHAIN.jsonl'), JSON.stringify({ event: 'seconds', clocks }) + '\n');
        return dir;
    };
    const before = logged([{ id: 'full', holds: true, seconds: 2 }]);
    const after = logged([
        { id: 'full', holds: true, seconds: 2.25 },
        { id: 'unstable', holds: false, seconds: 0.25 },
        { id: 'short', holds: true, seconds: 1 },
    ]);
    const out = path.join(after, 'compare.json');
    const done = run(before, after, '--json', out);
    expect(done.status).toBe(0);
    expect(JSON.parse(fs.readFileSync(out, 'utf8'))[0].first_holding_clock).toEqual([
        { id: 'full', seconds: 2 }, { id: 'short', seconds: 1 },
    ]);
    expect(done.stdout).toContain('config:CHAIN | full | 2 | short | 1');
});

it.each(['native', 'as_built'] as const)('reports a change to the %s fluid verdict with the same clock, selection and holds', judge => {
    const makeSide = (native: string, as_built: string) => {
        const job = jobFile('iron-recording');
        const alternative = {
            ...job.selected,
            ...digestAlternative({ ...job.selected, result: {
                stability_check: { holds: true, fluid_balance: { verdict: native }, as_built: { holds: true, fluid_balance: { verdict: as_built } } },
            } }, undefined),
        };
        const job_results = digestJob({ selected_index: 0, alternatives: [alternative] });
        const dir = path.join(tmp, `side${count++}`);
        fs.mkdirSync(dir);
        fs.writeFileSync(path.join(dir, 'fluid-iron-recording.json'), JSON.stringify({
            ...job, group: 'fluid', selected: alternative, alternatives: [alternative], job_results,
            results_sha256: shaOf([job_results.results_sha256, alternative.results_sha256]).sha,
        }));
        return dir;
    };
    const done = run(makeSide('Steady', 'Steady'), judge === 'native' ? makeSide('Constrained', 'Steady') : makeSide('Steady', 'Constrained'));
    expect(done.status).toBe(0);
    expect(done.stdout).toContain('selected clock hash changed: 0; selection fields changed without a hash change: 0');
    expect(done.stdout).toContain('results digest changed: 1');
    expect(done.stdout).toContain(`fluid:iron-recording: even-hands ${judge} fluid verdict Steady -> Constrained`);
});

describe('compare.py --map', () => {
    const before = () => side({ OLD: sha('c'), SAME: sha('d') });
    const after = (hash = sha('c')) => side({ NEW: hash, SAME: sha('d') });

    it('without a map a renamed job is missing after and only in after', () => {
        const done = run(before(), after());
        expect(done.status).toBe(0);
        expect(done.stdout).toContain("('config:OLD', 'missing after', None)");
        expect(done.stdout).toContain("only in after: ['config:NEW']");
        expect(done.stdout).not.toContain('renamed through the map');
    });

    it('with a map the renamed job compares equal and the config hashes are equal', () => {
        const done = run('--map', mapFile('# a rename\n\nconfig-OLD   config-NEW  # trailing\n'), before(), after());
        expect(done.status).toBe(0);
        expect(done.stdout).toContain('jobs 2;');
        expect(done.stdout).toContain('selected clock hash changed: 0');
        expect(done.stdout).toContain('renamed through the map: 1 jobs');
        expect(done.stdout).toContain('config hashes of renamed jobs: 1 of 1 equal');
        expect(done.stdout).toContain('errors/missing: []');
        expect(done.stdout).not.toContain('only in after');
    });

    it('takes --map after the folders and --json along with it', () => {
        const out = path.join(tmp, 'rows.json');
        const done = run(before(), after(), '--json', out, '--map', mapFile('config-OLD config-NEW\n'));
        expect(done.status).toBe(0);
        expect(done.stdout).toContain('renamed through the map: 1 jobs');
        expect(JSON.parse(fs.readFileSync(out, 'utf8')).map((r: any) => r.key)).toEqual(['config:NEW', 'config:SAME']);
    });

    it('lists a renamed job whose config hash differs or is missing', () => {
        const differs = run('--map', mapFile('config-OLD config-NEW\n'), before(), after(sha('e')));
        expect(differs.status).toBe(0);
        expect(differs.stdout).toContain('config hashes of renamed jobs: 0 of 1 equal');
        expect(differs.stdout).toContain('config-OLD -> config-NEW: config hash differs');
        const lacks = run('--map', mapFile('config-OLD config-NEW\n'), before(), side({ NEW: null, SAME: sha('d') }));
        expect(lacks.stdout).toContain('config-OLD -> config-NEW: no config hash (after)');
        const no_list = run('--map', mapFile('config-OLD config-NEW\n'), before(), side({ NEW: sha('c'), SAME: sha('d') }, false));
        expect(no_list.stdout).toContain('config hashes of renamed jobs not compared');
    });

    it('names a map entry that is not in before and does not fail', () => {
        const done = run('--map', mapFile('config-OLD config-NEW\nconfig-GONE config-ELSE\n'), before(), after());
        expect(done.status).toBe(0);
        expect(done.stdout).toContain("map entries not in before: ['config-GONE']");
        expect(done.stdout).toContain('renamed through the map: 1 jobs');
    });

    it('fails on a malformed map line, naming it', () => {
        const done = run('--map', mapFile('config-OLD config-NEW\nconfig-ONLY_ONE\n'), before(), after());
        expect(done.status).toBe(1);
        expect(done.stderr).toContain('line 2');
        const three = run('--map', mapFile('a b c\n'), before(), after());
        expect(three.status).toBe(1);
    });

    it('fails on two old names mapping to one new name', () => {
        const done = run('--map', mapFile('config-OLD config-NEW\nconfig-SAME config-NEW\n'), before(), after());
        expect(done.status).toBe(1);
        expect(done.stderr).toContain('both map to config-NEW');
    });

    it('fails when a renamed job lands on a name the before side already has', () => {
        const done = run('--map', mapFile('config-OLD config-SAME\n'), before(), after());
        expect(done.status).toBe(1);
        expect(done.stderr).toContain('config:SAME');
    });
});

describe('compare.py and the text of a clock', () => {
    it('counts the clocks whose text alone changed apart: the job files hold text_sha256 although the record does not', () => {
        const done = run(side({ A: sha('c') }), side({ A: sha('c') }, true, sha('9')));
        expect(done.status).toBe(0);
        expect(done.stdout).toContain('selected clock hash changed: 0');
        expect(done.stdout).toContain('alternatives whose text alone changed: 1');
    });

    it('counts none when the text is the same', () => {
        expect(run(side({ A: sha('c') }), side({ A: sha('c') })).stdout).toContain('alternatives whose text alone changed: 0');
    });
});

it('runs from an unrelated cwd and leaves a fresh writable script copy unchanged', () => {
    const [copy, ...sides] = ['copy', 'one', 'two'].map(name => fs.mkdtempSync(path.join(tmp, name)));
    fs.copyFileSync(compare, path.join(copy, 'compare.py'));
    for (const dir of sides) fs.writeFileSync(path.join(dir, 'job.json'), JSON.stringify({ group: 'config', name: 'A', error: 'same error', seconds: 1 }));
    const done = spawnSync('python3', ['-I', path.join(copy, 'compare.py'), ...sides], { cwd: tmp, encoding: 'utf8' });
    expect([done.status, done.stderr]).toEqual([0, '']);
    expect(done.stdout).toContain("errors/missing: [('config:A', 'error', True)]");
    expect(fs.readdirSync(copy).map(file => fs.readFileSync(path.join(copy, file), 'utf8'))).toEqual([fs.readFileSync(compare, 'utf8')]);
});

it('fails with the named empty side and writes no requested comparison report', () => {
    const [before, after] = ['before', 'after'].map(name => fs.mkdtempSync(path.join(tmp, name))), report = path.join(before, '_report.json');
    const done = run(before, after, '--json', report);
    expect([done.status, done.stdout, done.stderr, fs.existsSync(report)]).toEqual([1, '', `compare.py: no jobs in the before (${before}) or the after (${after}): not a folder of job files\n`, false]);
});
