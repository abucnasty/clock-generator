import { spawnSync } from 'child_process';

/**
 * The full path of the interpreter that `python3` starts. A version manager puts a launcher of that name first in PATH,
 * and the launcher needs variables such as HOME. A test that gives a script an environment of its own starts this path
 * instead, so the environment holds only what the test names.
 */
const found = spawnSync('python3', ['-I', '-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' });
if (found.status !== 0 || !found.stdout.trim()) throw new Error(`python3 does not start: ${found.error?.message ?? found.stderr}`);

export const python = found.stdout.trim();
