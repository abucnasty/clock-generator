// TypeScript 7 (`@typescript/native`) is installed beside version 5 (`typescript`), whose API ESLint and our scripts use. Both
// packages bring a `tsc`: npm links that of the package whose folder sorts first.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '../../..');

describe('the two TypeScript versions', () => {
    it('gives scripts version 5 and the command tsc version 7', () => {
        expect(ts.versionMajorMinor).toMatch(/^5\./);
        const tsc = path.join(root, 'clock-generator/node_modules/.bin/tsc');
        expect(spawnSync(tsc, ['--version'], { encoding: 'utf8', shell: process.platform === 'win32' }).stdout.trim()).toBe('Version 7.1.2');
    });

    it.each(['clock-generator', 'clock-generator-ui'])('locks the program of version 7 for each system in %s', name => {
        const { packages } = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8')) as {
            packages: Record<string, { version: string; os?: string[]; cpu?: string[]; optional?: boolean }>;
        };
        // npm puts a package in the root's node_modules, or in that of the folder when both folders need another version. Version 7
        // has to stand beside version 5: the `tsc` of the folder's own node_modules comes before the root's
        const installed = [`${name}/node_modules`, 'node_modules'].find(folder => packages[`${folder}/typescript`]);
        expect(packages[`${installed}/typescript`].version).toMatch(/^5\./);
        expect(packages[`${installed}/@typescript/native`]?.version, `the command tsc in ${name}`).toBe('7.1.2');
        for (const os of ['linux', 'darwin', 'win32']) for (const cpu of ['x64', 'arm64']) {
            expect.soft(packages[`node_modules/@typescript/typescript-${os}-${cpu}`], `${os} ${cpu}`)
                .toMatchObject({ version: '7.1.2', os: [os], cpu: [cpu], optional: true });
        }
    });
});
