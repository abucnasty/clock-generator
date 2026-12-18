import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const workflow = readFileSync(path.resolve(__dirname, '../../../.github/workflows/test.yml'), 'utf8');

// Read the workflow's plain keys and one-line values, as in release-workflow.test.ts.
function section(text: string, indent: number, key: string): string {
    const lines = text.split('\n');
    const start = lines.indexOf(`${' '.repeat(indent)}${key}:`);
    if (start === -1) return '';
    const end = lines.findIndex((line, index) => index > start && /^\s*\w/.test(line) && line.search(/\S/) <= indent);
    return lines.slice(start + 1, end === -1 ? undefined : end).join('\n');
}

function field(text: string, indent: number, key: string): string {
    const prefix = `${' '.repeat(indent)}${key}: `;
    return text.split('\n').find(line => line.startsWith(prefix))?.slice(prefix.length) ?? '';
}

const job = (id: string) => section(section(workflow, 0, 'jobs'), 2, id);
const push_trigger = section(section(workflow, 0, 'on'), 2, 'push').trim();

type Context = Record<string, string | boolean>;
const push = {
    'github.event_name': 'push',
    'github.ref': 'refs/heads/master',
    'github.workflow': field(workflow, 0, 'name'),
    'github.run_id': '101',
    'github.base_ref': '',
    'github.event.pull_request.draft': false,
    'inputs.generation': false,
};
const release = { ...push, 'github.workflow': 'Release', 'github.run_id': '103', 'inputs.generation': true };
const manual = { ...push, 'github.event_name': 'workflow_dispatch', 'github.run_id': '104', 'inputs.generation': true };
const pr = { ...push, 'github.event_name': 'pull_request', 'github.ref': 'refs/pull/42/merge', 'github.base_ref': 'master' };

// Evaluate the subset of Actions expressions these fields use. An unknown term fails the test.
function evaluate(expression: string, context: Context): string | boolean {
    const read = (term: string): string | boolean => {
        if (term === 'true' || term === 'false') return term === 'true';
        if (/^'[^']*'$/.test(term)) return term.slice(1, -1);
        if (Object.prototype.hasOwnProperty.call(context, term)) return context[term];
        throw new Error(`Unknown workflow term: ${term}`);
    };
    const evaluateTerm = (term: string) => {
        const match = /^(\S+) (==|!=) (.+)$/.exec(term);
        if (!match) return read(term);
        const equal = read(match[1]) === read(match[3]);
        return match[2] === '==' ? equal : !equal;
    };
    const evaluateGroup = (group: string) => group.split(' || ')
        .map(and => and.trim().split(' && ').map(evaluateTerm).reduce((left, right) => left && right))
        .reduce((left, right) => left || right);

    let condition = expression.replace(/!cancelled\(\)/g, 'true')
        .replace(/startsWith\(([\w.]+), '([^']*)'\)/g, (_, term: string, prefix: string) => String(String(read(term)).startsWith(prefix)));
    while (/\([^()]*\)/.test(condition)) {
        condition = condition.replace(/\(([^()]*)\)/g, (_, group: string) => String(evaluateGroup(group)));
    }
    return evaluateGroup(condition);
}

const render = (text: string, context: Context) => text.replace(/\$\{\{\s*(.*?)\s*\}\}/g, (_, expression: string) => String(evaluate(expression, context)));

function jobRuns(id: string, context: Context): boolean {
    const condition = field(job(id), 4, 'if').replace(/^\$\{\{\s*|\s*\}\}$/g, '');
    return Boolean(evaluate(condition, context));
}

const stepEnv = (id: string, key: string, context: Context) => render(field(job(id), 10, key), context);

describe('test.yml on master pushes', () => {
    it('push-routing', () => {
        expect(push_trigger).toBe('branches: [master]');
        const hotfix_push = { ...push, 'github.ref': 'refs/heads/hotfix/1.0.0' };
        const tag_push = { ...push, 'github.ref': 'refs/tags/master' };
        for (const context of [push, release, manual, pr, hotfix_push, tag_push]) {
            const runs_generation = context === push || context === release || context === manual || context === pr;
            expect(jobRuns('changes', context)).toBe(runs_generation);
            expect(jobRuns('generation', context)).toBe(runs_generation);
            expect(stepEnv('changes', 'MASTER_PUSH', context)).toBe(String(context === push));
        }
        const unrequested_release = { ...release, 'inputs.generation': false };
        expect(jobRuns('changes', unrequested_release)).toBe(false);
        expect(jobRuns('generation', unrequested_release)).toBe(false);

        const before_diff = job('changes').split(/git (?:rev-parse|diff)/)[0];
        expect(before_diff).toMatch(/if \[ "\$MASTER_PUSH" = "true" \]; then\s+echo "generation=true" >> "\$GITHUB_OUTPUT"\s+echo .+ >> "\$GITHUB_STEP_SUMMARY"\s+exit 0/);

        const generation_due = { 'needs.core.result': 'success', 'needs.changes.outputs.generation': 'true' };
        for (const context of [push, release, manual, pr]) {
            expect(jobRuns('generation-shards', { ...context, ...generation_due })).toBe(true);
        }
        const draft = { ...pr, 'github.event.pull_request.draft': true, ...generation_due };
        expect(jobRuns('generation-shards', draft)).toBe(false);
        expect(jobRuns('generation', draft)).toBe(true);
        expect(jobRuns('record-shards', draft)).toBe(false);
        expect(jobRuns('record', draft)).toBe(true);
        expect(jobRuns('record-shards', { ...push, ...generation_due })).toBe(false);
        expect(jobRuns('record-shards', { ...pr, ...generation_due })).toBe(true);
    });

    it('push-check-names', () => {
        const required_checks = {
            unit: 'Unit tests',
            generation: 'Gen summary',
            ui: 'UI build',
            browser: 'UI browser',
            'ui-samples': 'UI samples',
            record: 'Rec summary',
        };
        // Include the Rec summary name even when the job is skipped.
        for (const [id, name] of Object.entries(required_checks)) {
            const display_name = field(job(id), 4, 'name');
            expect.soft(render(display_name, push), id).toBe(`Master push / ${name}`);
            for (const context of [pr, manual, release]) {
                expect.soft(render(display_name, context), id).toBe(name);
            }
        }
        expect(jobRuns('record', push)).toBe(false);
    });

    it('push-independent', () => {
        const concurrency = section(workflow, 0, 'concurrency');
        const group = (context: Context) => render(field(concurrency, 2, 'group'), context);
        const next_push = { ...push, 'github.run_id': '102' };
        expect(push_trigger).toBe('branches: [master]');
        expect([push, next_push].map(group)).toEqual(['test-101', 'test-102']);
        expect(group(release)).toBe('test-103');
        expect(group(manual)).toBe('test-104');
        expect(group(pr)).toBe('test-refs/pull/42/merge');
        expect(group({ ...pr, 'github.run_id': '105' })).toBe(group(pr));
        expect(field(concurrency, 2, 'cancel-in-progress')).toBe('true');
    });

    it('push-gen-summary', () => {
        const step = job('generation').split('      - name: Result of the generation tests\n')[1] ?? '';
        const script = step.split('        run: |\n')[1]?.split('\n').filter(line => line.startsWith('          ')).join('\n') ?? '';
        expect(script).toBeTruthy();

        const run = (context: Context, changes: string, generation: string, shards: string) => {
            const values = {
                ...context,
                'needs.changes.result': changes,
                'needs.changes.outputs.generation': generation,
                'needs.generation-shards.result': shards,
            };
            const env = Object.fromEntries(['CHANGES', 'GENERATION', 'SHARDS']
                .map(key => [key, render(field(step, 10, key), values)]));
            return spawnSync('bash', ['-c', script], {
                encoding: 'utf8',
                env: {
                    ...env,
                    PATH: process.env.PATH,
                    GITHUB_EVENT_NAME: String(context['github.event_name']),
                    GITHUB_STEP_SUMMARY: '/dev/null',
                },
            });
        };

        for (const [changes, generation, shards] of [
            ['failure', 'true', 'success'],
            ['success', '', 'skipped'],
            ['success', 'false', 'skipped'],
            ['success', 'unknown', 'success'],
            ['success', 'true', 'failure'],
            ['success', 'true', 'skipped'],
        ]) {
            const result = run(push, changes, generation, shards);
            const scenario = `changes=${changes}, generation=${generation}, shards=${shards}`;
            expect.soft(result.status, scenario).toBe(1);
            expect.soft(result.stdout, scenario).toContain('::error::');
        }
        expect(run(push, 'success', 'true', 'success').status).toBe(0);
        expect(run(pr, 'success', 'false', 'skipped').status).toBe(0);
    });
});
