import { readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { expect } from 'vitest';

/**
 * The part of a long test file that the running file has. `App.edits.test.tsx` only imports `App.test.tsx`, which runs its
 * 'edits' tests there and all others, 'main', in its own file: `if (part === 'edits') describe(…)`. So the parts share their
 * helpers and mocks, and run beside each other. Fails where a part has no file, as its tests would not run, and where a test
 * has no part, as it would run once in each file.
 */
export function partOf<Part extends string>(file: string, ...parts: Part[]): Part | 'main' {
    const running = expect.getState().testPath!;
    const isFileOf = (name: string) => (path: string) => basename(path).startsWith(`${name}.test.`);
    const files = readdirSync(dirname(running));
    const missing = parts.filter(part => !files.some(isFileOf(`${file}.${part}`)));
    const part = isFileOf(file)(running) ? 'main' : parts.find(name => isFileOf(`${file}.${name}`)(running));
    if (part === undefined || missing.length > 0) throw new Error(`${file} needs one test file for each part. ${part ? `Missing: ${missing.join(', ')}` : `Unknown: ${running}`}`);
    const without = testsWithoutPart(readFileSync(join(dirname(running), files.find(isFileOf(file))!), 'utf8'));
    if (without.length > 0) throw new Error(`${file}: start each of these with \`if (part === '…')\`, or it runs once in each part:\n${without.join('\n')}`);
    return part;
}

/** The outermost tests and groups that have no part. A group without one is right when each test and group in it has its own. */
export function testsWithoutPart(source: string): string[] {
    let in_open_group = false;
    return source.split('\n').filter(line => {
        if (/^(if \(part|it\b|test\b|describe\b)/.test(line)) in_open_group = line.startsWith('describe');
        return /^(it|test)\b/.test(line) || (in_open_group && /^ {4}(it|test|describe)\b/.test(line));
    }).map(line => line.trim());
}
