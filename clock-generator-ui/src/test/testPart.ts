import { readdirSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { expect } from 'vitest';

/**
 * The part of a long test file that the running file has. `App.edits.test.tsx` only imports `App.test.tsx`, which runs its
 * 'edits' tests there and all others, 'main', in its own file: `if (part === 'edits') describe(…)`. So the parts share their
 * helpers and mocks, and run beside each other. Fails where a part has no file, as its tests would not run.
 */
export function partOf<Part extends string>(file: string, ...parts: Part[]): Part | 'main' {
    const running = expect.getState().testPath!;
    const isFileOf = (name: string) => (path: string) => basename(path).startsWith(`${name}.test.`);
    const missing = parts.filter(part => !readdirSync(dirname(running)).some(isFileOf(`${file}.${part}`)));
    const part = isFileOf(file)(running) ? 'main' : parts.find(name => isFileOf(`${file}.${name}`)(running));
    if (part === undefined || missing.length > 0) throw new Error(`${file} needs one test file for each part. ${part ? `Missing: ${missing.join(', ')}` : `Unknown: ${running}`}`);
    return part;
}
