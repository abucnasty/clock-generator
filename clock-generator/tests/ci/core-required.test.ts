// Without the native add-on the tests of the Rust core skip, each with the reason. CI sets CLOCK_CORE_REQUIRED (test.yml), so that they
// fail there: a run that skipped them all would look like one that passed. With the add-on they have to ask it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { coreAddonFile, coreMissing, verdictOf, type TestOnCore } from '../core/core-backend';
import { runVitest } from './run-vitest';

const addon = path.join(os.tmpdir(), 'no-such-folder/engine-node.node');

const root = path.resolve(__dirname, '../..');

describe('the tests of the Rust core without its add-on', () => {
    const run = (env: Record<string, string>) => runVitest(root,
        ['run', '--project', 'core-replay', '--reporter=verbose', 'tests/core/compact-answers.test.ts'], { CLOCK_CORE_ADDON: addon, ...env });

    it('fail where the add-on is required, as in CI', () => {
        const { status, output } = run({ CLOCK_CORE_REQUIRED: '1' });
        expect(output).toContain(`Error: no core add-on at ${addon}`);
        expect(status).toBe(1);
    });

    it('skip with the reason where it is optional', () => {
        const { status, output } = run({});
        expect(output).toMatch(/^ *Tests +\d+ skipped \(\d+\)$/m);
        expect(output).toContain(`[no core add-on at ${addon}`);
        expect(status).toBe(0);
    });
});

// `--shard` alone asks for nothing: a run by hand may use it too
describe('a shard of the tests of the Rust core on the source without the add-on', () => {
    const run = (env: Record<string, string>) => runVitest(root,
        ['run', '--project', 'core-replay-source', '--shard=1/1', '--reporter=verbose'], { CLOCK_CORE_ADDON: addon, ...env });
    const no_test_ran = 'executed no test of the project core-replay-source';

    it('skips with the reason where nothing is required', () => {
        const { status, output } = run({});
        expect(output).toMatch(/^ *Tests +\d+ skipped \(\d+\)$/m);
        expect(output).toContain(`[no core add-on at ${addon}`);
        expect(output).not.toContain(no_test_ran);
        expect(status).toBe(0);
    });

    it('fails as executed no test where only tests are required', () => {
        const { status, output } = run({ TESTS_REQUIRED: '1' });
        expect(output).toContain(`[no core add-on at ${addon}`);
        expect(output).not.toContain('Error: no core add-on');
        expect(output).toContain(no_test_ran);
        expect(status).toBe(1);
    });

    it('fails for the missing add-on where only that is required', () => {
        const { status, output } = run({ CLOCK_CORE_REQUIRED: '1' });
        expect(output).toContain(`Error: no core add-on at ${addon}`);
        expect(output).not.toContain(no_test_ran);
        expect(status).toBe(1);
    });
});

it('the tests of the Rust core get their answers from the add-on', context => {
    // throws where the add-on is required
    const missing = coreMissing();
    if (missing !== undefined) return context.skip(missing);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'core-tests-'));
    try {
        const out = path.join(dir, 'tests.jsonl');
        // each test of this file asks the simulator
        const { status, output } = runVitest(root, ['run', '--project', 'core-replay', 'tests/core/replays/container-hand-pickup.test.ts'],
            { CLOCK_CORE_ADDON: coreAddonFile(), CLOCK_CORE_REQUIRED: '1', CLOCK_CORE_TESTS_OUT: out });
        expect(status, output).toBe(0);
        const tests = fs.readFileSync(out, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line) as TestOnCore & { name: string; state: string });
        expect(tests.length).toBeGreaterThan(0);
        // counted from the answers, and not read from the verdict that the setup file writes
        expect(tests.filter(test => test.state !== 'pass' || verdictOf(test) !== 'core')).toEqual([]);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
