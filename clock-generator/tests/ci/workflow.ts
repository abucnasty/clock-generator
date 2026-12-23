import { isMap, parseDocument } from 'yaml';

interface Step {
    id?: string;
    name?: string;
    uses?: string;
    'working-directory'?: string;
    if?: string;
    run?: string;
    env?: Record<string, string>;
    with?: Record<string, string | boolean>;
}

interface Job {
    name?: string;
    needs?: string | string[];
    if?: string;
    environment?: string | { name: string };
    env?: Record<string, string>;
    outputs?: Record<string, string>;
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
