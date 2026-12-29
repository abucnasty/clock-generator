import path from 'node:path';
import { parseArgs } from 'node:util';
import { isMap, parseDocument } from 'yaml';

export interface Step {
    id?: string;
    name?: string;
    uses?: string;
    'working-directory'?: string;
    if?: string;
    'continue-on-error'?: boolean | string;
    run?: string;
    env?: Record<string, string>;
    with?: Record<string, string | boolean>;
}

export interface Job {
    name?: string;
    needs?: string | string[];
    if?: string;
    'continue-on-error'?: boolean | string;
    environment?: string | { name: string };
    env?: Record<string, string>;
    outputs?: Record<string, string>;
    defaults?: { run?: { 'working-directory'?: string } };
    strategy?: { matrix?: Record<string, unknown[]> };
    steps?: Step[];
}

export function readWorkflow(text: string) {
    const doc = parseDocument(text);
    if (doc.errors.length) throw doc.errors[0];
    const data: {
        name: string;
        on: { push: unknown };
        env: Record<string, string>;
        concurrency: { group: string; 'cancel-in-progress': boolean };
        jobs: Record<string, Job>;
    } = doc.toJS();

    const steps = (job: string) => data.jobs[job].steps ?? [];
    const step = (job: string, name: string) => {
        const matches = steps(job).filter(item => item.name === name);
        if (matches.length !== 1) throw new Error(`Expected one step ${job} / ${name}, found ${matches.length}`);
        return matches[0];
    };

    // Keep comments and shell commands in the exclusion checks. Remove only this occurrence.
    const source = (job: string, name?: string) => {
        const path: (string | number)[] = ['jobs', job];
        if (name) path.push('steps', steps(job).indexOf(step(job, name)));
        const node = doc.getIn(path);
        if (!isMap(node) || !node.range) throw new Error(`Missing mapping at ${path.join('.')}`);
        const [start, end] = node.range;
        return { body: text.slice(start, end), outside: text.slice(0, start) + text.slice(end) };
    };
    return { ...data, steps, step, source };
}

/** The folder, from the root of the repository, in which GitHub runs the command of a step */
export const folderOf = (job: Job, step: Step) => path.posix.join(step['working-directory'] ?? job.defaults?.run?.['working-directory'] ?? '.');

/**
 * The options of a step that runs Vitest, an expression of GitHub as `<expression>`. Throws on anything else in the command: a file
 * filter, a second command and an option such as `--passWithNoTests` could each leave out tests or hide their failure.
 */
export function vitestOptions(command: string) {
    const start = 'npx --no-install vitest run ';
    if (!command.startsWith(start)) throw new Error(`Expected a run of Vitest, found ${command}`);
    const args = command.slice(start.length).replace(/\$\{\{\s*(.*?)\s*\}\}/g, '<$1>').trim().split(/\s+/);
    const { values } = parseArgs({
        args,
        options: {
            project: { type: 'string', multiple: true },
            shard: { type: 'string' },
            reporter: { type: 'string', multiple: true },
            'outputFile.json': { type: 'string' },
            'outputFile.junit': { type: 'string' },
        },
    });
    return { ...values };
}
