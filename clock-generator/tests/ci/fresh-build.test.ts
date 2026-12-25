import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { staleBuilds } from '../../ci/fresh-build';

describe('the check that dist/ is the build of src/', () => {
    let dir: string;
    const write = (name: string, seconds: number) => {
        const file = path.join(dir, name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, '');
        fs.utimesSync(file, seconds, seconds);
    };
    const stale = () => staleBuilds(path.join(dir, 'src'), path.join(dir, 'dist'), path.join(dir, 'tsconfig.build.json'));

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fresh-build-'));
        write('tsconfig.build.json', 50);
        for (const name of ['index', 'deep/part']) {
            write(`src/${name}.ts`, 100);
            write(`dist/${name}.js`, 200);
        }
        // not built
        write('src/index.test.ts', 900);
        write('src/types.d.ts', 900);
        write('src/deep/data.json', 900);
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('accepts a build that is newer than its sources', () => {
        expect(stale()).toEqual([]);
    });

    it('names a source that changed after the build, or that has none', () => {
        write('src/deep/part.ts', 300);
        write('src/added.ts', 100);
        expect(stale().sort()).toEqual(['src/added.ts', 'src/deep/part.ts']);
    });

    it('refuses a build from before a change of the compiler settings', () => {
        write('tsconfig.build.json', 300);
        expect(stale()).toEqual(['tsconfig.build.json']);
    });

    it('refuses a missing build', () => {
        fs.rmSync(path.join(dir, 'dist'), { recursive: true });
        expect(stale()).toHaveLength(2);
    });

    it('needs a build that writes every file or none', () => {
        // an incremental build leaves a file whose content stays the same older than its source, and does not miss a deleted one
        const config = fs.readFileSync(path.resolve(__dirname, '../../tsconfig.build.json'), 'utf8');
        expect(config).toContain('"outDir": "dist"');
        expect(config).not.toMatch(/"(incremental|composite)"/);
    });
});
