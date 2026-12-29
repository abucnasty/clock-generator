import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const program = path.join(path.dirname(require.resolve('vitest/package.json')), 'vitest.mjs');

/**
 * Runs the installed Vitest as a command. Its process gets none of the variables of the Vitest that runs the test, and `--no-cache`
 * keeps the durations of the last run (test.yml caches them) as they are.
 */
export function runVitest(cwd: string, args: string[], env: Record<string, string> = {}) {
    const { status, stdout, stderr } = spawnSync(process.execPath, [program, ...args, '--no-cache'], {
        cwd, encoding: 'utf8', timeout: 50_000, env: { PATH: process.env.PATH, HOME: os.homedir(), NO_COLOR: '1', ...env },
    });
    return { status, output: stdout + stderr };
}
