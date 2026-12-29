// Without the native add-on the tests of the Rust core skip, each with the reason. CI sets CLOCK_CORE_REQUIRED (test.yml), so that they
// fail there: a run that skipped them all would look like one that passed.
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runVitest } from './run-vitest';

const addon = path.join(os.tmpdir(), 'no-such-folder/engine-node.node');

describe('the tests of the Rust core without its add-on', () => {
    const run = (env: Record<string, string>) => runVitest(path.resolve(__dirname, '../..'),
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
