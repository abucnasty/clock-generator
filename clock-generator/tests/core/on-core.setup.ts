// Setup file: every test of the file runs with the Rust core behind the run seam (core-backend.ts). Used by the `core-replay`
// project of vitest.config.ts (the replays of the kept game recordings in `npm test`) and, with CLOCK_GAME_ON_CORE=1, by
// vitest.game.config.ts (the game tests).
//
//   CLOCK_CORE_ADDON=<file>          the add-on (default: clock-generator-core/target/engine-node.node)
//   CLOCK_CORE_REQUIRED=1            fail if the add-on is missing (set by the CI unit test step)
//   CLOCK_CORE_WATCH=strict|observe  strict (default): a test fails where TypeScript ticked or a run went to TypeScript;
//                                    observe: nothing fails for that, the record says it
//   CLOCK_CORE_TESTS_OUT=<file>      a line a test (file, name, state, verdict and counts), appended
//
// A test replays.json names under `on_core.<file>.skip` goes to TypeScript today: it is skipped, with the reason as its note.
// With no add-on in optional mode, every test is skipped with the reason as its note.
import fs from 'fs';
import path from 'path';
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest';
import { coreMissing, openCoreForTests, verdictOf, type TestOnCore } from './core-backend';

const ROOT = path.resolve(__dirname, '../..');
const missing = coreMissing();
const watch = process.env.CLOCK_CORE_WATCH ?? 'strict';
if (watch !== 'strict' && watch !== 'observe') throw new Error(`CLOCK_CORE_WATCH=${watch}: strict or observe`);
const out = process.env.CLOCK_CORE_TESTS_OUT;
const replays = JSON.parse(fs.readFileSync(path.join(__dirname, 'replays.json'), 'utf8')) as { on_core: Record<string, { skip: Record<string, string> }> };
let core: ReturnType<typeof openCoreForTests> | undefined;
/** Set by beforeEach: reads the test's counts (afterEach) and keeps them for its line */
let afterEachRead: (() => TestOnCore | undefined) | undefined;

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
        context.skip(missing ?? 'the core is not open');
        return;
    }
    const { task } = context;
    const file = path.relative(ROOT, task.file.filepath);
    const name = [...namesOf(task.suite), task.name].join(' > ');
    const skipped = replays.on_core[file]?.skip[name];
    if (skipped !== undefined) {
        context.skip(`not on the core yet: ${skipped}`);
        return;
    }
    open.watch();
    let on: TestOnCore | undefined;
    context.onTestFinished(({ task: finished }) => {
        if (out === undefined || on === undefined) return;
        fs.appendFileSync(out, JSON.stringify({ file, name, state: finished.result?.state ?? null, verdict: verdictOf(on), ...on,
            error: finished.result?.errors?.[0]?.message?.slice(0, 400) ?? null }) + '\n');
    });
    // read after the test (afterEach), before the next one starts the counts again
    afterEachRead = () => { on = open.read(); return on; };
});

afterEach(() => {
    const on = afterEachRead?.();
    afterEachRead = undefined;
    if (on === undefined || watch !== 'strict') return;
    if (verdictOf(on) === 'typescript') {
        throw new Error(`not on the core: TypeScript made ${on.ts_ticks} ticks; runs to TypeScript ${JSON.stringify(on.fallback)}; live reads ${JSON.stringify(on.live_reads)}`);
    }
});

function namesOf(suite: { name: string; suite?: unknown } | undefined): string[] {
    const names: string[] = [];
    for (let at: any = suite; at !== undefined && at.name !== ''; at = at.suite) names.unshift(at.name);
    return names;
}
