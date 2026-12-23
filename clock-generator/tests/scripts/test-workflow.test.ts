import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readWorkflow } from '../ci/workflow';

const workflow = readWorkflow(readFileSync(path.resolve(__dirname, '../../../.github/workflows/test.yml'), 'utf8'));
const changes = workflow.step('changes', 'Files the pull request changes');

type Context = Record<string, string | boolean>;
const push = {
    'github.event_name': 'push',
    'github.ref': 'refs/heads/master',
    'github.workflow': workflow.name,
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
    const condition = (workflow.jobs[id].if ?? 'true').replace(/^\$\{\{\s*|\s*\}\}$/g, '');
    return Boolean(evaluate(condition, context));
}

const required_checks = {
    unit: 'Unit tests',
    generation: 'Gen summary',
    ui: 'UI build',
    browser: 'UI browser',
    'ui-samples': 'UI samples',
    record: 'Rec summary',
};

describe('test.yml on master pushes', () => {
    it('push-routing', () => {
        expect(workflow.on.push).toEqual({ branches: ['master'] });
        const hotfix_push = { ...push, 'github.ref': 'refs/heads/hotfix/1.0.0' };
        const tag_push = { ...push, 'github.ref': 'refs/tags/master' };
        for (const context of [push, release, manual, pr, hotfix_push, tag_push]) {
            const runs_generation = context === push || context === release || context === manual || context === pr;
            expect(jobRuns('changes', context)).toBe(runs_generation);
            expect(jobRuns('generation', context)).toBe(runs_generation);
            expect(render(changes.env!.MASTER_PUSH, context)).toBe(String(context === push));
        }
        const unrequested_release = { ...release, 'inputs.generation': false };
        expect(jobRuns('changes', unrequested_release)).toBe(false);
        expect(jobRuns('generation', unrequested_release)).toBe(false);

        const before_diff = workflow.steps('changes').map(step => step.run).join('\n').split(/git (?:rev-parse|diff)/)[0];
        expect(before_diff).toMatch(/if \[ "\$MASTER_PUSH" = "true" \]; then\s+echo "generation=true" >> "\$GITHUB_OUTPUT"\s+echo .+ >> "\$GITHUB_STEP_SUMMARY"\s+exit 0/);

        const generation_due = { 'needs.core.result': 'success', 'needs.changes.outputs.generation': 'true' };
        for (const context of [push, release, manual, pr]) {
            expect(jobRuns('generation-shards', { ...context, ...generation_due })).toBe(true);
        }
        expect(jobRuns('record-shards', { ...push, ...generation_due })).toBe(false);
        expect(jobRuns('record-shards', { ...pr, ...generation_due })).toBe(true);
    });

    it('draft-no-jobs', () => {
        // Marking a draft ready starts the run that counts.
        expect(workflow.on).toMatchObject({ pull_request: { types: ['opened', 'synchronize', 'reopened', 'ready_for_review'] } });

        // With every needed job passed, only the draft state can stop a job.
        const due = {
            'needs.changes.result': 'success',
            'needs.changes.outputs.generation': 'true',
            'needs.core.result': 'success',
        };
        const draft = { ...pr, 'github.event.pull_request.draft': true };
        for (const id of Object.keys(workflow.jobs)) {
            expect.soft(jobRuns(id, { ...pr, ...due }), `${id} on an open pull request`).toBe(true);
            expect.soft(jobRuns(id, { ...draft, ...due }), `${id} on a draft`).toBe(false);
        }
        // A skipped required check counts as passed, so a draft reports none of the required names.
        for (const [id, name] of Object.entries(required_checks)) {
            expect.soft(render(workflow.jobs[id].name ?? '', draft), id).toBe(`Draft / ${name}`);
        }
    });

    it('push-check-names', () => {
        // Include the Rec summary name even when the job is skipped.
        for (const [id, name] of Object.entries(required_checks)) {
            const display_name = workflow.jobs[id].name ?? '';
            expect.soft(render(display_name, push), id).toBe(`Master push / ${name}`);
            for (const context of [pr, manual, release]) {
                expect.soft(render(display_name, context), id).toBe(name);
            }
        }
        expect(jobRuns('record', push)).toBe(false);
    });

    it('push-independent', () => {
        const { concurrency } = workflow;
        const group = (context: Context) => render(concurrency.group, context);
        const next_push = { ...push, 'github.run_id': '102' };
        expect(workflow.on.push).toEqual({ branches: ['master'] });
        expect([push, next_push].map(group)).toEqual(['test-101', 'test-102']);
        expect(group(release)).toBe('test-103');
        expect(group(manual)).toBe('test-104');
        expect(group(pr)).toBe('test-refs/pull/42/merge');
        expect(group({ ...pr, 'github.run_id': '105' })).toBe(group(pr));
        expect(concurrency['cancel-in-progress']).toBe(true);
    });

    it('push-gen-summary', () => {
        const step = workflow.step('generation', 'Result of the generation tests');
        const script = step.run!;
        expect(script).toBeTruthy();

        const run = (context: Context, changes: string, generation: string, shards: string) => {
            const values = {
                ...context,
                'needs.changes.result': changes,
                'needs.changes.outputs.generation': generation,
                'needs.generation-shards.result': shards,
            };
            const env = Object.fromEntries(['CHANGES', 'GENERATION', 'SHARDS']
                .map(key => [key, render(step.env![key], values)]));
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
