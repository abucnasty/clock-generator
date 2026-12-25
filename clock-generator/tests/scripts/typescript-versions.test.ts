// TypeScript 7 (`@typescript/native`) is installed beside version 6 (`typescript`), whose API ESLint and our scripts use. The
// command of `typescript` is `tsc6`, but the package it loads version 6 from (`@typescript/old`) brings a `tsc` as well: npm links
// that of the package whose folder sorts first.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '../../..');

describe('the two TypeScript versions', () => {
    it('gives scripts version 6 and the command tsc version 7', () => {
        expect(ts.versionMajorMinor).toBe('6.0');
        const tsc = path.join(root, 'clock-generator/node_modules/.bin/tsc');
        expect(spawnSync(tsc, ['--version'], { encoding: 'utf8', shell: process.platform === 'win32' }).stdout.trim()).toBe('Version 7.1.2');
    });

    it.each(['clock-generator', 'clock-generator-ui'])('locks the program of version 7 for each system in %s', name => {
        const { packages } = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8')) as {
            packages: Record<string, { name?: string; version: string; bin?: Record<string, string>; os?: string[]; cpu?: string[]; optional?: boolean }>;
        };
        // npm puts a package in the root's node_modules, or in that of the folder. The `tsc` of the folder's own comes before the root's
        const folders = [`${name}/node_modules`, 'node_modules'];
        const api = folders.map(folder => packages[`${folder}/typescript`]).find(Boolean);
        expect(api).toMatchObject({ name: '@typescript/typescript6', version: expect.stringMatching(/^6\./), bin: { tsc6: 'bin/tsc6' } });
        const [first] = folders.flatMap(folder => Object.keys(packages)
            .filter(key => key.startsWith(`${folder}/`) && !key.slice(folder.length + 1).includes('node_modules/') && packages[key].bin?.tsc)
            .sort((a, b) => a.localeCompare(b, 'en')));
        expect(first, `the command tsc in ${name}`).toMatch(/\/@typescript\/native$/);
        expect(packages[first].version).toBe('7.1.2');
        for (const os of ['linux', 'darwin', 'win32']) for (const cpu of ['x64', 'arm64']) {
            expect.soft(packages[`node_modules/@typescript/typescript-${os}-${cpu}`], `${os} ${cpu}`)
                .toMatchObject({ version: '7.1.2', os: [os], cpu: [cpu], optional: true });
        }
    });
});
