// scripts/preflight/compare.py plans: the preflight's obligations against Watson's plans.json. A `supported` requirement is
// counted by its class (the keys are `class:code`) and fails the control, and a job on one side only fails the comparison.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { afterAll, describe, expect, it } from 'vitest';

const compare = path.resolve(__dirname, '../../scripts/preflight/compare.py');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-compare-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const item = { name: 'iron-plate', quality: 'normal' };
/** One job's preflight with one obligation on lane 1/1, of the given requirements */
const preflightOf = (requirements: { class: string; code: string }[]) => ({
    status: 'defer_to_judge', copies: 1, scopes: [], terminals: [],
    obligations: [{ belt_id: 1, lane: 1, role: 'input', item, requirements, structural_gap: false, droppers: [] }],
});
/** Watson's plans.json row of the same job */
const planOf = (key: string, method: string) => ({
    key, status: 'defer_to_judge', copies: 1, graph: [], scopes: [],
    obligations: [{ k: '1/1', role: 'input', item, method, droppers: [], members: [] }],
});

let count = 0;
function run(ours: Record<string, { class: string; code: string }[]>, theirs: Record<string, string>) {
    const dir = path.join(tmp, `case${count++}`);
    const scan = path.join(dir, 'scan');
    fs.mkdirSync(scan, { recursive: true });
    for (const [key, requirements] of Object.entries(ours)) {
        fs.writeFileSync(path.join(scan, `${key}.json`), JSON.stringify({ key, preflight: preflightOf(requirements) }));
    }
    const plans = path.join(dir, 'plans.json');
    fs.writeFileSync(plans, JSON.stringify({ result: Object.entries(theirs).map(([key, method]) => planOf(key, method)) }));
    const out = path.join(dir, 'out.json');
    const result = spawnSync('python3', ['-I', compare, 'plans', scan, plans, '--json', out], { encoding: 'utf8' });
    return { status: result.status, stderr: result.stderr, summary: JSON.parse(fs.readFileSync(out, 'utf8')).summary };
}

describe('compare.py plans', () => {
    it('the same jobs and rows: no difference, exit 0', () => {
        const { status, summary } = run({ 'config-A': [{ class: 'unknown', code: 'awaiting_judgement' }] }, { 'config-A': 'awaiting_judgement' });
        expect(summary).toMatchObject({ jobs: 1, missing_jobs: [], differences: 0, supported: 0 });
        expect(status).toBe(0);
    });

    it('counts supported requirements by their class and fails on any', () => {
        const { status, summary } = run({ 'config-A': [{ class: 'supported', code: 'shared_pickup' }] }, { 'config-A': 'shared_pickup' });
        expect(summary.requirements).toEqual({ 'supported:shared_pickup': 1 });
        expect(summary.supported).toBe(1);
        expect(summary.differences).toBe(0);
        expect(status).toBe(1);
    });

    it('a job on one side only fails, though every joined row agrees', () => {
        const { status, summary } = run({ 'config-A': [{ class: 'unknown', code: 'awaiting_judgement' }] },
            { 'config-A': 'awaiting_judgement', 'config-B': 'awaiting_judgement' });
        expect(summary).toMatchObject({ jobs: 1, missing_jobs: ['config-B'], differences: 0 });
        expect(status).toBe(1);
    });
});

/** A published job file (preflight-scan.sh published) with the given native Find events and ticks */
const publishedJob = (key: string, find_events: object[], ticks = 1000) => ({
    key, config_sha256: 'c', selected_index: 0, why_not_stable: null, ticks, find_events,
    alternatives: [{ id: 'even-hands', holds: true, clock_sha256: 'a', windows_sha256: 'w', checked_lanes_sha256: 'n', checked_lanes: null }],
});
function published(base: object[], branch: object[]) {
    const dir = path.join(tmp, `case${count++}`);
    for (const [side, jobs] of [['base', base], ['branch', branch]] as const) {
        fs.mkdirSync(path.join(dir, side), { recursive: true });
        for (const job of jobs as { key: string }[]) fs.writeFileSync(path.join(dir, side, `${job.key}.json`), JSON.stringify(job));
    }
    const out = path.join(dir, 'out.json');
    const result = spawnSync('python3', ['-I', compare, 'published', path.join(dir, 'base'), path.join(dir, 'branch'), '--json', out], { encoding: 'utf8' });
    return { status: result.status, ...JSON.parse(fs.readFileSync(out, 'utf8')) as { summary: any; differences: any[] } };
}

describe('compare.py published: native Find', () => {
    const examined = (id: string, qualifies: boolean) => ({ event: 'find_examined', id, qualifies });
    const confirmed = (clock: string, ticks: number) => ({ event: 'find_confirmed', clock, windows: '[]', ticks });
    const confirming = publishedJob('config-A', [examined('x', false), examined('y', true), confirmed('y', 700)]);
    const exhausting = publishedJob('config-B', [examined('x', false), examined('y', false)]);

    it('each job\'s first confirmation or exhaustion, its Find ticks and the event counts, equal on both sides', () => {
        const { status, summary } = published([confirming, exhausting], [confirming, exhausting]);
        expect(summary.find).toEqual({
            base: { find_examined: 4, find_confirmed: 1, jobs_examined: 2, confirmed_jobs: 1, exhausted_jobs: 1, find_ticks: 700 },
            branch: { find_examined: 4, find_confirmed: 1, jobs_examined: 2, confirmed_jobs: 1, exhausted_jobs: 1, find_ticks: 700 },
        });
        expect(summary.differences).toBe(0);
        expect(status).toBe(0);
    });

    it('a different first confirmation, or its ticks, is a difference of its own', () => {
        const later = publishedJob('config-A', [examined('x', false), examined('y', true), confirmed('y', 701)]);
        const { status, differences } = published([confirming], [later]);
        expect(differences.map(d => d.field)).toEqual(['find_events', 'find_first']);
        expect(differences[1]).toMatchObject({ base: { outcome: 'confirmed', clock: 'y', examined: 2, ticks: 700 }, branch: { ticks: 701 } });
        expect(status).toBe(1);
    });
});
