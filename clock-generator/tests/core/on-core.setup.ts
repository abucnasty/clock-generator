// Record successful native calls beside each replay. CI requires the add-on; optional local runs may skip when absent.
import fs from 'fs';
import path from 'path';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import { coreMissing, openCoreForTests, verdictOf } from './core-backend';

const ROOT = path.resolve(__dirname, '../..');
const missing = coreMissing();
const out = process.env.CLOCK_CORE_TESTS_OUT;
declare module 'vitest' {
    interface TaskMeta {
        /** Why the test was skipped: the JSON reporter writes a test's meta, and not the note of its skip */
        skip_reason?: string;
    }
}

let core: ReturnType<typeof openCoreForTests> | undefined;
beforeAll(() => {
    if (missing === undefined) core = openCoreForTests();
});

afterAll(() => {
    core?.close();
    core = undefined;
});

beforeEach(context => {
    const open = core;
    if (open === undefined) {
        const reason = missing ?? 'the core is not open';
        context.task.meta.skip_reason = reason;
        context.skip(reason);
        return;
    }
    const { task } = context;
    const file = path.relative(ROOT, task.file.filepath);
    const name = [...namesOf(task.suite), task.name].join(' > ');
    open.watch();
    context.onTestFinished(({ task: finished }) => {
        if (out === undefined) return;
        const on = open.read();
        fs.appendFileSync(out, JSON.stringify({ file, name, state: finished.result?.state ?? null, verdict: verdictOf(on), ...on,
            error: finished.result?.errors?.[0]?.message?.slice(0, 400) ?? null }) + '\n');
    });
});

function namesOf(suite: { name: string; suite?: unknown } | undefined): string[] {
    const names: string[] = [];
    for (let at: any = suite; at !== undefined && at.name !== ''; at = at.suite) names.unshift(at.name);
    return names;
}
